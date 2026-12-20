import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from 'react';
import { SPEEDS, bufferedEnd, controlsRect, formatTime, fractionAt, rememberSpeed, rememberedSpeed, speedLabel, stepSpeed } from './videoControls';

const IDLE_MS = 2500;
const MIN_WIDTH = 320;
const STEP_S = 1;
const PAGE_S = 5;

// The accent ring would vanish against dark footage in the light theme, so the controls on the picture ring in frameInk,
// inset so the frame's edge doesn't clip it.
const ring = 'focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-frameInk';

// An iPhone can't put a page element full screen, only the video itself, in its own player, and only once it has loaded.
type IosVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void; webkitSupportsFullscreen?: boolean };

/** Whether a video's duration is a length there is somewhere to seek in. */
const isLength = (d: number) => d > 0 && Number.isFinite(d);

/** What a page may do to the player from its own keys. */
export type VideoHandle = { toggle: () => void };

/**
 * A video with its controls drawn over the bottom of the picture: play, a seek bar, speed and full screen. They show
 * while paused, while the mouse moves over it, while a key has focus on them, and for a while after a tap.
 * Arrow, Page, Home and End keys on the seek bar, Space there, and Space and Enter on its buttons stay with the player;
 * other keys go on to the page.
 */
export function VideoPlayer({ src, poster, label, filter, onError, handle }: {
  src: string;
  poster?: string;
  label: string;
  filter?: string;
  onError?: () => void;
  handle?: Ref<VideoHandle>;
}) {
  const root = useRef<HTMLDivElement>(null);
  const video = useRef<IosVideo>(null);
  const bar = useRef<HTMLDivElement>(null);
  const playButton = useRef<HTMLButtonElement>(null);
  const [paused, setPaused] = useState(true);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [loadedTo, setLoadedTo] = useState(0);
  const [rate, setRate] = useState(rememberedSpeed);
  const [full, setFull] = useState(false);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [awake, setAwake] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const idle = useRef<ReturnType<typeof setTimeout>>();
  const overControls = useRef(false);
  const pointerType = useRef('mouse');

  // A link signed again reloads the video, which starts it over, paused, without a pause event. Until it has loaded,
  // what the controls show and change is this: where it picks up, and whether it plays then.
  const pending = useRef<{ time: number; playing: boolean } | null>(null);
  const shownSrc = useRef(src);
  if (shownSrc.current !== src && video.current) {
    pending.current ??= { time: video.current.currentTime, playing: !video.current.paused };
    shownSrc.current = src;
  }

  useLayoutEffect(() => {
    const el = root.current!;
    const v = video.current!;
    v.defaultPlaybackRate = v.playbackRate = rememberedSpeed();
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const onFullscreen = () => setFull(document.fullscreenElement === el);
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => {
      observer.disconnect();
      document.removeEventListener('fullscreenchange', onFullscreen);
      clearTimeout(idle.current);
    };
  }, []);

  // timeupdate comes about four times a second, which makes the bar jump; while playing it follows every frame.
  useEffect(() => {
    if (paused) return;
    let frame = requestAnimationFrame(function tick() {
      if (!pending.current) setTime(video.current!.currentTime);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [paused]);

  const wake = () => {
    setAwake(true);
    clearTimeout(idle.current);
    idle.current = setTimeout(() => !overControls.current && setAwake(false), IDLE_MS);
  };
  const toggle = () => {
    const v = video.current!;
    if (pending.current) {
      pending.current.playing = !pending.current.playing;
      setPaused(!pending.current.playing);
    } else if (v.paused || v.ended) void v.play().catch(() => {});
    else v.pause();
  };
  // Playing the element directly would miss a reload under way, which only `toggle` knows of.
  useImperativeHandle(handle, () => ({ toggle }));
  const seek = (to: number) => {
    const v = video.current!;
    if (!Number.isFinite(v.duration)) return;
    v.currentTime = Math.min(v.duration, Math.max(0, to));
    setTime(v.currentTime);
  };
  const changeSpeed = (dir: -1 | 1) => {
    const v = video.current!;
    const next = stepSpeed(v.playbackRate, dir);
    v.defaultPlaybackRate = v.playbackRate = next;
    rememberSpeed(next);
    setRate(next);
  };
  // The page may be full screen already: the video then goes on top, and leaving it goes back to the page.
  // A refusal leaves the page as it was, with nothing more to say about it.
  const toggleFull = () => {
    if (full) document.exitFullscreen().catch(() => {});
    else if (document.fullscreenEnabled) root.current!.requestFullscreen().catch(() => {});
    else
      try {
        video.current!.webkitEnterFullscreen!();
      } catch {}
  };
  const canFull = document.fullscreenEnabled || !!video.current?.webkitSupportsFullscreen;
  const known = isLength(duration);
  const onDuration = (to: number) => {
    // A seek bar that turns off under the keyboard would leave focus on nothing a key can use. Chromium drops its focus
    // as soon as it leaves the Tab order, so focus moves before it does.
    if (!isLength(to) && document.activeElement === bar.current) playButton.current?.focus();
    setDuration(to);
  };

  const seekAt = (e: PointerEvent<HTMLDivElement>) => seek(fractionAt(e.clientX, e.currentTarget.getBoundingClientRect()) * video.current!.duration);
  const onBarDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setScrubbing(true);
    seekAt(e);
  };
  const onBarMove = (e: PointerEvent<HTMLDivElement>) => e.currentTarget.hasPointerCapture(e.pointerId) && seekAt(e);
  const onBarUp = () => {
    setScrubbing(false);
    wake();
  };
  const onBarKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!known || e.ctrlKey || e.metaKey || e.altKey) return;
    const v = video.current!;
    const by = { ArrowLeft: -STEP_S, ArrowDown: -STEP_S, ArrowRight: STEP_S, ArrowUp: STEP_S, PageDown: -PAGE_S, PageUp: PAGE_S }[e.key];
    if (by !== undefined) seek(v.currentTime + by);
    else if (e.key === 'Home') seek(0);
    else if (e.key === 'End') seek(v.duration);
    else if (e.key === ' ') toggle();
    else return;
    // The Tagger and the Explorer move between photos on the arrows, and the Tagger plays on Space by itself.
    e.preventDefault();
    e.stopPropagation();
  };

  const shown = paused || awake || keyboard || scrubbing;
  const rect = controlsRect(natural, box, MIN_WIDTH);
  const at = (t: number) => `${known ? (Math.min(t, duration) / duration) * 100 : 0}%`;
  return (
    <div
      ref={root}
      role="group"
      aria-label={label}
      onPointerMove={(e) => e.pointerType === 'mouse' && wake()}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'mouse') return;
        clearTimeout(idle.current);
        setAwake(false);
      }}
      className={`absolute inset-0 overflow-hidden ${full ? 'bg-frame' : ''} ${shown ? '' : 'cursor-none'}`}
    >
      <video
        ref={video}
        src={src}
        poster={poster}
        playsInline
        preload="metadata"
        style={filter ? { filter } : undefined}
        onPointerDown={(e) => (pointerType.current = e.pointerType)}
        // A click plays or pauses; a tap shows or hides the controls, as a finger has nothing to hover with.
        onClick={() => (pointerType.current === 'mouse' ? toggle() : awake && !paused ? setAwake(false) : wake())}
        onPlay={() => !pending.current && setPaused(false)}
        onPause={() => !pending.current && setPaused(true)}
        onTimeUpdate={(e) => !pending.current && setTime(e.currentTarget.currentTime)}
        onDurationChange={(e) => onDuration(e.currentTarget.duration)}
        onProgress={(e) => setLoadedTo(bufferedEnd(e.currentTarget.buffered, e.currentTarget.currentTime))}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          setNatural({ w: v.videoWidth, h: v.videoHeight });
          const p = pending.current;
          pending.current = null;
          if (p?.time) v.currentTime = p.time;
          if (p?.playing) void v.play().catch(() => {});
          setPaused(v.paused);
          setTime(v.currentTime);
        }}
        onError={onError}
        className="absolute inset-0 w-full h-full object-contain"
      />
      <div className="absolute pointer-events-none" style={rect}>
        <div
          onPointerDown={wake}
          onPointerEnter={() => (overControls.current = true)}
          onPointerLeave={() => {
            overControls.current = false;
            if (awake) wake();
          }}
          onFocus={(e) => setKeyboard(e.target.matches(':focus-visible'))}
          onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setKeyboard(false)}
          className={`absolute inset-x-0 bottom-0 px-2 pt-2 pb-1 bg-gradient-to-t from-frame/85 via-frame/65 via-70% to-frame/0 text-frameInk transition-opacity duration-150 ease-out motion-reduce:transition-none ${shown ? 'pointer-events-auto' : 'opacity-0'}`}
        >
          {/* Until the length is known there is nowhere to seek to. */}
          <div
            ref={bar}
            role="slider"
            tabIndex={known ? 0 : undefined}
            aria-label="Seek"
            aria-disabled={!known || undefined}
            aria-valuemin={0}
            aria-valuemax={known ? Math.floor(duration) : 0}
            aria-valuenow={known ? Math.floor(time) : 0}
            aria-valuetext={known ? `${formatTime(time)} of ${formatTime(duration)}` : undefined}
            onPointerDown={known ? onBarDown : undefined}
            onPointerMove={onBarMove}
            onPointerUp={onBarUp}
            onPointerCancel={onBarUp}
            onKeyDown={onBarKey}
            className={`relative flex items-center h-8 touch-none ${known ? 'cursor-pointer' : 'opacity-40'} ${ring}`}
          >
            <div className="relative w-full h-1 bg-frameInk/30">
              <div className="absolute inset-y-0 left-0 bg-frameInk/40" style={{ width: at(loadedTo) }} />
              <div className="absolute inset-y-0 left-0 bg-frameInk" style={{ width: at(time) }} />
              <div className="absolute top-1/2 w-3 h-3 -translate-x-1/2 -translate-y-1/2 bg-frameInk" style={{ left: at(time) }} />
            </div>
          </div>
          <div className="flex items-center gap-1">
            <Control label={paused ? 'Play' : 'Pause'} onClick={toggle} focusRef={playButton}>
              {paused ? <path d="M6 3.5 16.5 10 6 16.5z" /> : <path d="M5 4h3.5v12H5zM11.5 4H15v12h-3.5z" />}
            </Control>
            <span className="px-1 font-mono text-small whitespace-nowrap">
              {formatTime(time)} / {formatTime(duration)}
            </span>
            <span className="flex-1" />
            <Control label="Slower" off={rate <= SPEEDS[0]} onClick={() => changeSpeed(-1)}>
              <path d="M4 9.25h12v1.5H4z" />
            </Control>
            <span aria-hidden="true" className="w-11 text-center font-mono text-small">
              {speedLabel(rate)}
            </span>
            <span role="status" className="sr-only">
              Speed {rate}×
            </span>
            <Control label="Faster" off={rate >= SPEEDS[SPEEDS.length - 1]} onClick={() => changeSpeed(1)}>
              <path d="M9.25 4h1.5v5.25H16v1.5h-5.25V16h-1.5v-5.25H4v-1.5h5.25z" />
            </Control>
            {canFull && (
              <Control label={full ? 'Exit full screen' : 'Full screen'} onClick={toggleFull}>
                <path
                  d={full ? 'M7.5 3v4.5H3M12.5 3v4.5H17M12.5 17v-4.5H17M7.5 17v-4.5H3' : 'M3 7.5V3h4.5M17 7.5V3h-4.5M17 12.5V17h-4.5M3 12.5V17h4.5'}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                />
              </Control>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** `off` keeps the button in the Tab order, so focus stays put when the speed reaches an end. */
function Control({ label, off, onClick, focusRef, children }: { label: string; off?: boolean; onClick: () => void; focusRef?: Ref<HTMLButtonElement>; children: ReactNode }) {
  return (
    <button
      ref={focusRef}
      type="button"
      aria-label={label}
      title={label}
      aria-disabled={off || undefined}
      onClick={off ? undefined : onClick}
      // The button presses itself; the Tagger would otherwise take Space to play and Enter to do nothing.
      onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && e.stopPropagation()}
      className={`grid place-items-center shrink-0 w-10 h-9 hover:bg-frameInk/15 aria-disabled:opacity-40 aria-disabled:cursor-default aria-disabled:hover:bg-transparent ${ring}`}
    >
      <svg aria-hidden="true" viewBox="0 0 20 20" width="20" height="20" fill="currentColor">
        {children}
      </svg>
    </button>
  );
}

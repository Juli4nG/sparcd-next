import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { SPEEDS, bufferedEnd, controlsRect, formatTime, fractionAt, rememberSpeed, rememberedSpeed, speedLabel, stepSpeed } from './videoControls';

const IDLE_MS = 2500;
const MIN_WIDTH = 320;
const STEP_S = 1;
const PAGE_S = 5;

// The accent ring would vanish against dark footage in the light theme, so the controls on the picture ring in frameInk,
// inset so the frame's edge doesn't clip it.
const ring = 'focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-frameInk';

// An iPhone can't put a page element full screen, only the video itself, in its own player.
type IosVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

/**
 * A video with its controls drawn over the bottom of the picture: play, a seek bar, speed and full screen. They show
 * while paused, while the mouse moves over it, while a key has focus on them, and for a while after a tap.
 * Arrow, Page, Home and End keys on the seek bar, and Space there, stay with the player; other keys go on to the page.
 */
export function VideoPlayer({ src, poster, label, filter, onError }: { src: string; poster?: string; label: string; filter?: string; onError?: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const video = useRef<IosVideo>(null);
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

  // A link signed again reloads the video, which starts it over; it picks up where it was.
  const resume = useRef({ time: 0, playing: false });
  const shownSrc = useRef(src);
  if (shownSrc.current !== src && video.current) {
    resume.current = { time: video.current.currentTime, playing: !video.current.paused };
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
      setTime(video.current!.currentTime);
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
    if (v.paused || v.ended) void v.play().catch(() => {});
    else v.pause();
  };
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
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (document.fullscreenEnabled) void root.current!.requestFullscreen();
    else video.current!.webkitEnterFullscreen?.();
  };
  const canFull = document.fullscreenEnabled || 'webkitEnterFullscreen' in HTMLVideoElement.prototype;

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
    if (e.ctrlKey || e.metaKey || e.altKey) return;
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
  const at = (t: number) => `${duration > 0 ? (Math.min(t, duration) / duration) * 100 : 0}%`;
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
        onPlay={() => setPaused(false)}
        onPause={() => setPaused(true)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onDurationChange={(e) => setDuration(e.currentTarget.duration)}
        onProgress={(e) => setLoadedTo(bufferedEnd(e.currentTarget.buffered, e.currentTarget.currentTime))}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          setNatural({ w: v.videoWidth, h: v.videoHeight });
          const { time, playing } = resume.current;
          resume.current = { time: 0, playing: false };
          if (time > 0) v.currentTime = time;
          if (playing) void v.play().catch(() => {});
          setPaused(v.paused);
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
          <div
            role="slider"
            tabIndex={0}
            aria-label="Seek"
            aria-valuemin={0}
            aria-valuemax={Math.floor(duration || 0)}
            aria-valuenow={Math.floor(time)}
            aria-valuetext={`${formatTime(time)} of ${formatTime(duration)}`}
            onPointerDown={onBarDown}
            onPointerMove={onBarMove}
            onPointerUp={onBarUp}
            onPointerCancel={onBarUp}
            onKeyDown={onBarKey}
            className={`relative flex items-center h-8 cursor-pointer touch-none ${ring}`}
          >
            <div className="relative w-full h-1 bg-frameInk/30">
              <div className="absolute inset-y-0 left-0 bg-frameInk/40" style={{ width: at(loadedTo) }} />
              <div className="absolute inset-y-0 left-0 bg-frameInk" style={{ width: at(time) }} />
              <div className="absolute top-1/2 w-3 h-3 -translate-x-1/2 -translate-y-1/2 bg-frameInk" style={{ left: at(time) }} />
            </div>
          </div>
          <div className="flex items-center gap-1">
            <Control label={paused ? 'Play' : 'Pause'} onClick={toggle}>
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
function Control({ label, off, onClick, children }: { label: string; off?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-disabled={off || undefined}
      onClick={off ? undefined : onClick}
      className={`grid place-items-center shrink-0 w-10 h-9 hover:bg-frameInk/15 aria-disabled:opacity-40 aria-disabled:cursor-default aria-disabled:hover:bg-transparent ${ring}`}
    >
      <svg aria-hidden="true" viewBox="0 0 20 20" width="20" height="20" fill="currentColor">
        {children}
      </svg>
    </button>
  );
}

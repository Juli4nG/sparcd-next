import { useEffect, useRef, useState } from 'react';
import { PawPads } from '@sparcd/auth-ui';
import type { Card, ImageSize } from '../data/card';
import { thumbSlots, warmSlots } from './slots';
import { BRIGHTEN } from './view';

/** `load` counts the tries: an image keyed by it loads again even when its address is the same, as a shared one's is. */
type ImageState = { url?: string; load: number; failed: boolean; retry: () => void };

/**
 * A photo's signed image URL; undefined until it's signed. `failed` when
 * signing or loading failed. A load error signs a fresh URL by itself, twice,
 * since a long session can outlive a signature; after that `retry` does.
 */
export function useImageUrl(card: Card, mediaID: string, size: ImageSize): ImageState & { onError: () => void } {
  const [state, setState] = useState<{ key: string; url?: string; load: number; failed: boolean }>({ key: '', load: 0, failed: false });
  const [attempt, setAttempt] = useState({ key: '', n: 0 });
  const key = `${mediaID}/${size}`;
  const n = attempt.key === key ? attempt.n : 0;
  useEffect(() => {
    let live = true;
    card.imageUrl(mediaID, size, n > 0).then(
      (url) => live && setState({ key, url, load: n, failed: false }),
      () => live && setState({ key, load: n, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [card, mediaID, size, key, n]);
  const retry = () => setAttempt({ key, n: n + 1 });
  // Each retry waits longer, for a random part of it, so images the server turned away together (HTTP 429) come back spread out.
  const onError = () => (n < 2 ? setTimeout(retry, 1000 * 2 ** n * (1 + Math.random())) : setState({ key, url: state.url, load: n, failed: true }));
  return { ...(state.key === key ? state : { load: 0, failed: false }), retry, onError };
}

/**
 * Loads the view.jpg of each photo in `mediaIDs`, nearest first, before it's shown, so moving on shows it at once from
 * the browser's cache. A photo the list no longer names is dropped if it hasn't started.
 */
export function useWarm(card: Card, mediaIDs: string[]): void {
  const tried = useRef(new Set<string>());
  const list = mediaIDs.join(',');
  useEffect(() => {
    const leave = (list ? list.split(',') : []).map((id) => {
      let started = false;
      let expired = false;
      let loading: { img: HTMLImageElement; url: string } | undefined;
      // A free slot starts the job before `warmSlots` returns, so `done` is only read once a load has settled.
      const done: () => void = warmSlots(
        () => {
          started = true;
          card.imageUrl(id, 'view').then(
            (url) => {
              if (expired || tried.current.has(url)) return done();
              tried.current.add(url);
              const img = new Image();
              img.onload = img.onerror = () => done();
              img.src = url;
              loading = { img, url };
            },
            () => done(),
          );
        },
        // A load past the deadline stops before its slot goes to the next, so no more than two are ever loading.
        () => {
          expired = true;
          if (!loading) return;
          loading.img.onload = loading.img.onerror = null;
          loading.img.src = '';
          tried.current.delete(loading.url);
        },
      );
      return () => started || done();
    });
    return () => leave.forEach((go) => go());
  }, [card, list]);
}

function TryAgain({ onClick }: { onClick: () => void }) {
  return (
    <span
      role="button"
      tabIndex={-1}
      data-testid="photo-retry"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      className="min-h-9 px-2 inline-flex items-center border border-rule bg-paper text-small text-ink underline"
    >
      Try again
    </span>
  );
}

/** The grid's 4:3 thumbnail; the photo fades in over a quiet placeholder. A big tile shows view.jpg, since thumb.jpg is 320 px wide. */
export function Thumb({ card, mediaID, alt, size = 'thumb', filter }: { card: Card; mediaID: string; alt: string; size?: 'thumb' | 'view'; filter?: string }) {
  const { url, load, failed, retry, onError } = useImageUrl(card, mediaID, size);
  const [loaded, setLoaded] = useState<string>();
  // Only tiles that stay on screen for a moment ask for their photo, so flicking through 5,000 photos doesn't flood the server.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSettled(true), 150);
    return () => clearTimeout(t);
  }, []);
  const [turn, setTurn] = useState<string>();
  const thisLoad = `${load} ${url}`;
  const done = useRef(() => {});
  useEffect(() => {
    if (!url || !settled) return;
    done.current = thumbSlots(
      () => setTurn(thisLoad),
      () => {
        setTurn(undefined);
        onError();
      },
    );
    return () => {
      done.current();
      // Back at this image before its next turn, it waits for that one.
      setTurn(undefined);
    };
  }, [url, thisLoad, settled]);
  if (failed) {
    return (
      <div className="aspect-[4/3] bg-paperHover border border-rule flex flex-col items-center justify-center gap-1 text-small text-warn">
        Photo didn't load
        <TryAgain onClick={retry} />
      </div>
    );
  }
  return (
    <div className="relative aspect-[4/3] bg-paperHover border border-rule overflow-hidden">
      {loaded !== url && (
        <svg aria-hidden viewBox="25 28 58 59" className="absolute inset-0 m-auto w-[44%] h-[44%] max-w-8 max-h-8 fill-ink fn-breathe">
          <PawPads />
        </svg>
      )}
      {url && turn === thisLoad && (
        <img
          key={load}
          src={url}
          alt={alt}
          decoding="async"
          style={{ filter }}
          onLoad={() => {
            done.current();
            setLoaded(url);
          }}
          onError={() => {
            done.current();
            onError();
          }}
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-150 ${loaded === url ? 'opacity-100' : 'opacity-0'}`}
        />
      )}
    </div>
  );
}

/** Brighten's gamma curves, which `photoFilter` names as url(#brighten-1) and url(#brighten-2). */
export function BrightenFilters() {
  return (
    <svg aria-hidden width="0" height="0" className="absolute">
      {BRIGHTEN.slice(1).map((b, i) => (
        <filter key={b.state} id={`brighten-${i + 1}`} colorInterpolationFilters="sRGB">
          <feComponentTransfer>
            <feFuncR type="gamma" exponent={b.gamma} />
            <feFuncG type="gamma" exponent={b.gamma} />
            <feFuncB type="gamma" exponent={b.gamma} />
          </feComponentTransfer>
        </filter>
      ))}
    </svg>
  );
}

/** Marks a video's tile, in the corner across from the check mark. */
export function PlayBadge({ className = '' }: { className?: string }) {
  return (
    <span aria-hidden data-testid="play-badge" className={`pointer-events-none inline-flex ${className}`}>
      <svg viewBox="0 0 32 32" className="w-full h-full">
        <circle cx="16" cy="16" r="14.5" className="fill-frame" fillOpacity="0.75" stroke="white" strokeWidth="2" />
        <path d="M12.5 9.5v13l10.5-6.5z" fill="white" />
      </svg>
    </span>
  );
}

/** The old Tagger's "has species" check mark, drawn over a tile's corner. */
export function TaggedMark({ className = '' }: { className?: string }) {
  return (
    <span aria-hidden className={`pointer-events-none inline-flex text-ok ${className}`}>
      <svg viewBox="0 0 32 32" fill="none" className="w-full h-full" strokeLinecap="round" strokeLinejoin="round">
        <path d="m6 16 7 7L26 8" className="stroke-frame" strokeWidth="9" />
        <path d="m6 16 7 7L26 8" stroke="white" strokeWidth="7" />
        <path d="m6 16 7 7L26 8" stroke="currentColor" strokeWidth="4" />
      </svg>
    </span>
  );
}

import { useSyncExternalStore } from 'react';

// The whole page, not the tagging screen alone: dialogs open on the body, outside it. The header hides itself then (Shell).
const isFull = () => document.fullscreenElement === document.documentElement;

const subscribe = (l: () => void) => {
  document.addEventListener('fullscreenchange', l);
  return () => document.removeEventListener('fullscreenchange', l);
};

/** True while the page is full screen, which lasts until Esc, the button or `leaveFullScreen`. */
export const useFullScreen = () => useSyncExternalStore(subscribe, isFull);

// A refusal leaves the page as it was, with nothing more to say about it.
export const leaveFullScreen = () => {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
};

export const toggleFullScreen = () => {
  if (isFull()) leaveFullScreen();
  else document.documentElement.requestFullscreen().catch(() => {});
};

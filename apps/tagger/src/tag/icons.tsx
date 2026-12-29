export const GridIcon = () => (
  <svg aria-hidden viewBox="0 0 20 20" className="w-4 h-4" fill="currentColor">
    <rect x="2" y="2" width="7" height="7" />
    <rect x="11" y="2" width="7" height="7" />
    <rect x="2" y="11" width="7" height="7" />
    <rect x="11" y="11" width="7" height="7" />
  </svg>
);

export const PhotoIcon = () => (
  <svg aria-hidden viewBox="0 0 20 20" className="w-4 h-4" fill="currentColor">
    <rect x="1" y="4" width="18" height="13" />
  </svg>
);

export const SlidersIcon = () => (
  <svg aria-hidden viewBox="0 0 20 20" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <path d="M2 6h9M15 6h3M2 14h3M9 14h9" />
    <circle cx="13" cy="6" r="2" />
    <circle cx="7" cy="14" r="2" />
  </svg>
);

/** Corners pointing out, or in to leave full screen; the same as on the video player. */
export const FullScreenIcon = ({ exit }: { exit: boolean }) => (
  <svg aria-hidden viewBox="0 0 20 20" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2">
    <path d={exit ? 'M7.5 3v4.5H3M12.5 3v4.5H17M12.5 17v-4.5H17M7.5 17v-4.5H3' : 'M3 7.5V3h4.5M17 7.5V3h-4.5M17 12.5V17h-4.5M3 12.5V17h4.5'} />
  </svg>
);

export const SunIcon = () => (
  <svg aria-hidden viewBox="0 0 20 20" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <circle cx="10" cy="10" r="3.5" fill="currentColor" />
    <path d="M10 1.5v2M10 16.5v2M1.5 10h2M16.5 10h2M4 4l1.4 1.4M14.6 14.6 16 16M4 16l1.4-1.4M14.6 5.4 16 4" />
  </svg>
);

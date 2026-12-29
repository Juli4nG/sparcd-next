import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** What sits above the table's rows, or holds something that does. */
const ABOVE = '#sticky-top, #main, #table .tbl-head, #table thead';

/**
 * How far down the page an element starts, for a window virtualizer. Measured
 * before paint when `rows` or `cols` change, then whenever something above it
 * changes size: never on a scroll's own renders, where it would force a layout.
 */
export function usePageTop(ref: RefObject<HTMLElement>, initial: number | (() => number), rows: unknown, cols?: unknown): number {
  const [top, setTop] = useState(initial);
  const measure = useRef(() => {
    const at = ref.current!.getBoundingClientRect().top + scrollY;
    setTop((was) => (Math.abs(at - was) > 1 ? at : was));
  }).current;
  useLayoutEffect(measure, [measure, rows, cols]);
  useEffect(() => {
    const observer = new ResizeObserver(measure);
    for (const el of document.querySelectorAll(ABOVE)) observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);
  return top;
}

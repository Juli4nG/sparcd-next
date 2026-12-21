/** How much of something is done, 0 to 1, or that it is under way while that isn't known. */
export function Progress({ done, label }: { done: number | null; label: string }) {
  const percent = done === null ? undefined : Math.round(done * 100);
  return (
    <div className={done === null ? 'progress going' : 'progress'} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <i style={done === null ? undefined : { transform: `scaleX(${done})` }} />
    </div>
  );
}

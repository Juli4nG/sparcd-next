import { useMemo } from 'react';
import { clearFilter } from '@/data';
import { fmtN } from '@/lib/format';
import { MONTHS, datesOffered, datesWords, enterDate, toggleYear, yearOf } from '@/lib/months';
import { useView } from '@/lib/useView';
import { useStore } from '@/store';
import { ClearRow } from './shared';

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * One end of the range: a month and its year, each picked from a list. An
 * end left open shows Earliest or Latest for its year, which leaves it open
 * again, and no month. Both lists are always there, so picking a year moves nothing.
 */
export function MonthYear({ end, month, years, onPick }: { end: 'from' | 'to'; month: number | null; years: number[]; onPick: (month: number | null) => void }) {
  const label = end === 'from' ? 'From' : 'To';
  return (
    <fieldset className="monthyear">
      <legend>{label}</legend>
      <select
        className="field"
        aria-label={`${label} month`}
        disabled={month === null}
        value={month === null ? '' : month % 12}
        onChange={(e) => onPick(yearOf(month!) * 12 + Number(e.target.value))}
      >
        {month === null ? (
          <option value="">—</option>
        ) : (
          MONTHS.map((name, i) => (
            <option key={name} value={i}>
              {name}
            </option>
          ))
        )}
      </select>
      <select
        className="field"
        aria-label={`${label} year`}
        value={month === null ? '' : yearOf(month)}
        onChange={(e) => {
          if (!e.target.value) return onPick(null);
          // A year picked for an open end takes in that whole year.
          onPick(Number(e.target.value) * 12 + (month !== null ? month % 12 : end === 'from' ? 0 : 11));
        }}
      >
        <option value="">{end === 'from' ? 'Earliest' : 'Latest'}</option>
        {years.map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </select>
    </fieldset>
  );
}

export function DatesPicker() {
  const { model, filters } = useView();
  const setFilters = useStore((s) => s.setFilters);
  const offer = useMemo(() => model.dateSpan && datesOffered(model, filters), [model, filters]);
  if (!model.dateSpan || !offer) return <p className="fine">No photo here has a readable date.</p>;
  const years: number[] = [];
  for (let y = Number(model.dateSpan.first.slice(0, 4)); y <= Number(model.dateSpan.last.slice(0, 4)); y++) years.push(y);
  // A range carried over from data no longer open can reach past it.
  const ends = [offer.from, offer.to].flatMap((m) => (m === null ? [] : [yearOf(m)]));
  const rangeYears: number[] = [];
  for (let y = Math.min(years[0], ...ends); y <= Math.max(years[years.length - 1], ...ends); y++) rangeYears.push(y);
  return (
    <>
      <div className="sect">
        <h2 className="pk-title">Dates</h2>
        <p className="text-small text-inkSoft" aria-live="polite">
          {datesWords(filters, offer)}
        </p>
      </div>
      <div className="sect">
        <h3>Years</h3>
        {/* Every year keeps its place; one with no photos under the other filters can't be picked. */}
        <div className="yearchips" role="group" aria-label="Years">
          {years.map((y) => {
            const [photos, untagged] = offer.perYear.get(y) ?? [0, 0];
            return (
              <button
                key={y}
                type="button"
                aria-pressed={filters.years.includes(y)}
                disabled={!offer.years.includes(y)}
                onClick={() => setFilters((f) => toggleYear(f, y))}
              >
                <b>{y}</b>
                <span>
                  {fmtN(photos)} photos{untagged ? ` · ${fmtN(untagged)} untagged` : ''}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="sect">
        <h3>Range</h3>
        <div className="two">
          <MonthYear end="from" month={offer.from} years={rangeYears} onPick={(m) => setFilters((f) => enterDate(f, 'from', m))} />
          <MonthYear end="to" month={offer.to} years={rangeYears} onPick={(m) => setFilters((f) => enterDate(f, 'to', m))} />
        </div>
      </div>
      {filters.hours && (
        <div className="sect">
          <div className="row fine">
            Hour: {pad(filters.hours[0])}:00 to {pad(filters.hours[1])}:59
            <button type="button" className="linkbtn" onClick={() => setFilters((f) => ({ ...f, hours: null }))}>
              Clear hour
            </button>
          </div>
        </div>
      )}
      <ClearRow label="Clear dates" onClear={() => setFilters((f) => clearFilter(f, 'dates'))} />
    </>
  );
}

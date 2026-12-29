import { useMemo } from 'react';
import { totalsOf, unfilteredTotals, type Totals } from '@/data';
import { fmtN, monthName } from '@/lib/format';
import { useView } from '@/lib/useView';

const span = (a: string | null, b: string | null) => (a && b ? (monthName(a) === monthName(b) ? monthName(a) : `${monthName(a)} – ${monthName(b)}`) : '—');

/** What the filters leave, in four large figures, each "of" the unfiltered total while a filter is on. */
export function Figures() {
  const { model, result, grouping, active } = useView();
  const { separate } = grouping;
  const sum = useMemo(() => totalsOf(model, result, separate), [model, result, separate]);
  const total = useMemo(() => (active ? unfilteredTotals(model, separate) : null), [model, separate, active]);
  const of = (v: (t: Totals) => string) => (total ? `of ${v(total)}` : '');
  const pct = sum.photos ? Math.round((sum.tagged / sum.photos) * 100) : 0;
  const figs: [string, string, string, string][] = [
    ['ph', 'Photos', fmtN(sum.photos), [`${pct}% tagged`, of(() => fmtN(result.total))].filter(Boolean).join(' · ')],
    ['sp', 'Species', fmtN(sum.species), of((t) => fmtN(t.species))],
    ['lo', 'Locations', fmtN(sum.locations), of((t) => fmtN(t.locations))],
    ['da', 'Dates', span(sum.firstDate, sum.lastDate), of((t) => span(t.firstDate, t.lastDate))],
  ];
  return (
    <section id="figures" aria-label="What the filters leave">
      <div className="summary">
        {figs.map(([k, label, v, o]) => (
          <div key={k} className={`fig ${k}`}>
            <span className="v">{v}</span>
            <span className="k">{label}</span>
            <span className="of">{o}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

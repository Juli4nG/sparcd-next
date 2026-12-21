import { Suspense } from 'react';
import { activeFilters } from '@/data';
import { filtersName } from '@/lib/filterLabels';
import { PHONE, useMedia } from '@/lib/useMedia';
import { useStore } from '@/store';
import { ReportSheet } from './later';
import { ResetSlot } from './ResetSlot';
import { TitleMenu } from './TitleMenu';
import { Update, UpdateProgress } from './Update';

/** In the top bar, or on a phone in `PhoneActions`: one at a time, so the id is the one shown. */
function ReportButton() {
  const setReport = useStore((s) => s.setReport);
  return (
    <button type="button" id="reportbtn" className="btn primary" aria-haspopup="dialog" onClick={() => setReport(true)}>
      Report &amp; export
    </button>
  );
}

function Report() {
  const open = useStore((s) => s.report);
  const setReport = useStore((s) => s.setReport);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <ReportSheet
        onClose={() => {
          setReport(false);
          document.getElementById('reportbtn')?.focus({ preventScroll: true });
        }}
      />
    </Suspense>
  );
}

/** Pressed while the sidebar shows; on a phone it opens the Filters sheet. Its count is never hidden. */
function FiltersButton() {
  const filters = useStore((s) => s.filters);
  const side = useStore((s) => s.side);
  const sheet = useStore((s) => s.sheet);
  const setSide = useStore((s) => s.setSide);
  const setSheet = useStore((s) => s.setSheet);
  const phone = useMedia(PHONE);
  const n = activeFilters(filters).length;
  return (
    <button
      type="button"
      id="filtersbtn"
      className="btn quiet filtersbtn"
      aria-controls="side"
      aria-label={filtersName(filters)}
      aria-pressed={phone ? undefined : side}
      aria-haspopup={phone ? 'dialog' : undefined}
      aria-expanded={phone ? sheet : undefined}
      onClick={() => (phone ? setSheet(!sheet) : setSide(!side))}
    >
      <svg className="sideicon" viewBox="0 0 18 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <rect className="pane" x="1.5" y="2" width="5" height="12" stroke="none" />
        <rect x="1.5" y="2" width="15" height="12" rx="1.5" />
        <path d="M6.5 2v12" />
      </svg>
      <span className="lbl">Filters</span>
      <span className="n" aria-hidden="true">
        {n || ''}
      </span>
    </button>
  );
}

/**
 * The bar over the workspace: on the left Filters, the Reset slot and the
 * title with its menu; on the right Update and Report & export. On a phone
 * those two move to `PhoneActions`, a row above the figures.
 */
export function Header() {
  const phone = useMedia(PHONE);
  return (
    <div className="top" id="sticky-top">
      <FiltersButton />
      <ResetSlot slot="top" />
      <TitleMenu />
      <div className="grow" />
      {!phone && <Update />}
      {!phone && <ReportButton />}
      <Report />
      <UpdateProgress />
    </div>
  );
}

export function PhoneActions() {
  const phone = useMedia(PHONE);
  if (!phone) return null;
  return (
    <div className="phoneacts">
      <Update />
      <ReportButton />
    </div>
  );
}

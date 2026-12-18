import { downloadAll, letGo, useDownloadAll } from '@/lib/downloadAll';
import { fmtN, plural } from '@/lib/format';
import type { ZipItem } from '@/lib/zipPhotos';
import { DOWNLOAD_ICON } from './icons';
import { Popover, usePopover } from './Popover';

/** More photos than this ask first: it's easy to press with no filter on. */
const ASK_FROM = 1000;

/** Saves every photo the table lists, in its order, as a .zip. */
export function DownloadAll({ count, items, base }: { count: number; items: () => ZipItem[]; base: () => string }) {
  const running = useDownloadAll((s) => s.run?.state === 'running');
  const pop = usePopover();
  const off = !count || running;
  const start = () => void downloadAll(items(), base());
  return (
    <>
      <button
        ref={pop.anchor}
        type="button"
        className="btn quiet"
        disabled={off}
        aria-haspopup={count > ASK_FROM ? 'dialog' : undefined}
        aria-expanded={count > ASK_FROM ? pop.open : undefined}
        onClick={() => (count > ASK_FROM ? pop.toggle() : start())}
      >
        {DOWNLOAD_ICON}
        Download all
      </button>
      {pop.open && (
        <Popover anchor={pop.anchor} label="Download all" align="right" className="dlpop" onClose={pop.close}>
          <p>
            Download {plural(count, 'photo')}? This can take a long time, and they may come as several .zip files. If your browser asks to allow more than one
            download, choose Allow.
          </p>
          <div className="row">
            <button
              type="button"
              className="btn primary"
              disabled={off}
              onClick={() => {
                pop.close(true);
                start();
              }}
            >
              Download
            </button>
            <button type="button" className="btn" onClick={() => pop.close(true)}>
              Cancel
            </button>
          </div>
        </Popover>
      )}
    </>
  );
}

/** "Download all" at work, or how it ended, in the toast's place: in view from every table and however far it's scrolled. */
export function DownloadRun() {
  const run = useDownloadAll((s) => s.run);
  if (!run) return null;
  if (run.state === 'running')
    return (
      <div className="toast dlrun">
        <span role="progressbar" aria-label="Downloading photos" aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.done}>
          Downloading {fmtN(run.done)} of {plural(run.total, 'photo')}
        </span>
        <button type="button" onClick={run.cancel}>
          Cancel
        </button>
      </div>
    );
  return (
    <div className="toast dlrun">
      {run.state === 'several' ? (
        <span role="status">
          {plural(run.total, 'photo')} downloaded as {fmtN(run.zips)} .zip files
        </span>
      ) : (
        <>
          <span role="alert">
            {fmtN(run.items.length)} of {plural(run.total, 'photo')} couldn’t be downloaded
          </span>
          <button type="button" onClick={() => void downloadAll(run.items, `${run.base}-rest`)}>
            Try again
          </button>
        </>
      )}
      <button type="button" onClick={letGo}>
        Close
      </button>
    </div>
  );
}

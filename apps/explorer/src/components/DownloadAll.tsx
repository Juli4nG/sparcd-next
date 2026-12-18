import { useRef } from 'react';
import { downloadAll, letGo, useDownloadAll } from '@/lib/downloadAll';
import { fmtN, plural } from '@/lib/format';
import type { ZipItem } from '@/lib/zipPhotos';
import { DOWNLOAD_ICON } from './icons';
import { Popover, usePopover } from './Popover';

/** More photos than this ask first: it's easy to press with no filter on. */
const ASK_FROM = 1000;

/** Saves every photo the table lists, in its order, as a .zip. */
export function DownloadAll({ count, items, base }: { count: number; items: () => ZipItem[]; base: () => string }) {
  const run = useDownloadAll((s) => s.run);
  const pop = usePopover();
  // Pressed, the button gives way to Cancel, which takes its focus.
  const pressed = useRef(false);
  const start = () => {
    pressed.current = true;
    void downloadAll(items(), base());
  };
  const onCancel = (el: HTMLButtonElement | null) => {
    if (!el || !pressed.current) return;
    pressed.current = false;
    el.focus({ preventScroll: true });
  };
  if (run?.state === 'running')
    return (
      <span className="dlall">
        <span role="progressbar" aria-label="Downloading photos" aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.done}>
          Downloading {fmtN(run.done)} of {fmtN(run.total)}
        </span>
        <button ref={onCancel} type="button" className="btn quiet" onClick={run.cancel}>
          Cancel
        </button>
      </span>
    );
  if (run?.state === 'several')
    return (
      <span className="dlall">
        <span role="status">
          {plural(run.total, 'photo')} downloaded as {fmtN(run.zips)} .zip files
        </span>
        <button type="button" className="btn quiet" onClick={letGo}>
          Close
        </button>
      </span>
    );
  if (run?.state === 'short')
    return (
      <span className="dlall">
        <span role="alert" className="short">
          {fmtN(run.items.length)} of {plural(run.total, 'photo')} couldn’t be downloaded
        </span>
        <button
          type="button"
          className="btn quiet"
          onClick={() => {
            pressed.current = true;
            void downloadAll(run.items, `${run.base}-rest`);
          }}
        >
          Try again
        </button>
        <button type="button" className="btn quiet" onClick={letGo}>
          Close
        </button>
      </span>
    );
  return (
    <>
      <button
        ref={pop.anchor}
        type="button"
        className="btn quiet"
        disabled={!count}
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
              disabled={!count}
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

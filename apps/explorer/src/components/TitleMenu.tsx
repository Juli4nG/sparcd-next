import { useState } from 'react';
import { togglePerson } from '@/data';
import { pageTitle, plural, whoLabel } from '@/lib/format';
import { useView } from '@/lib/useView';
import { useStore } from '@/store';
import { DataChecksPanel, useDataChecks } from './DataChecks';
import { Popover, usePopover } from './Popover';
import { SelClear } from './SelClear';
import { usePersonCounts } from './pickers/PeoplePicker';

/** Each open person's name filters to it, with its counts. */
function ByPerson() {
  const { model, filters } = useView();
  const setFilters = useStore((s) => s.setFilters);
  const clear = useStore((s) => s.clearFilter);
  const counts = usePersonCounts();
  const { hidden } = filters.people;
  const isOn = (key: string) => hidden.length > 0 && !hidden.includes(key);
  return (
    <>
      <div className="tp-head">
        <h3>By {whoLabel(model.people).toLowerCase()}</h3>
        <SelClear
          style={{ visibility: hidden.length ? 'visible' : 'hidden' }}
          tabIndex={hidden.length ? 0 : -1}
          label="Clear person selection"
          onClick={() => {
            document.querySelector<HTMLElement>('.bclist button')?.focus({ preventScroll: true });
            clear('people');
          }}
        />
      </div>
      <ul className="bclist">
        {model.people.map((c, i) => (
          <li key={c.key} className={isOn(c.key) ? 'on' : undefined}>
            <button type="button" className="linkbtn" aria-pressed={isOn(c.key)} onClick={() => setFilters((f) => togglePerson(model, f, c.key))}>
              {c.name}
            </button>
            <span className="bc-n">
              {plural(counts[i].photos, 'photo')} · {plural(counts[i].locations.size, 'location')}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * Whose uploads these are, as a button whose menu holds what belongs to the
 * data: each person as a filter link, and the data checks, which open from
 * here too, in their own panel under it.
 */
export function TitleMenu() {
  const people = useStore((s) => s.model!.people);
  const lab = useStore((s) => s.settings!.lab.title);
  const viewer = useStore((s) => s.session!.code);
  const { title, more, old } = pageTitle(people, lab, viewer);
  const menu = usePopover();
  const [checksOpen, setChecksOpen] = useState(false);
  const checks = useDataChecks();
  const n = checks.length;
  const closeChecks = (refocus: boolean) => {
    setChecksOpen(false);
    if (refocus) menu.anchor.current?.focus({ preventScroll: true });
  };
  return (
    <h1 className="collname">
      <button
        ref={menu.anchor}
        type="button"
        id="collname"
        aria-label={[title, more, old].filter(Boolean).join(', ')}
        aria-haspopup="dialog"
        aria-expanded={menu.open || checksOpen}
        onClick={() => (checksOpen ? closeChecks(true) : menu.toggle())}
      >
        <span className="cn-text">
          <span className="cn-first">{title}</span>
          {more && <span className="cn-more"> {more}</span>}
          {old && <span className="cn-old">{old}</span>}
        </span>
        <span className="caret" aria-hidden="true" />
      </button>
      {menu.open && (
        <Popover anchor={menu.anchor} label="People" className="titlepop" onClose={menu.close}>
          {people.length > 1 && <ByPerson />}
          <div className="menu">
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => {
                menu.close();
                setChecksOpen(true);
              }}
            >
              {n > 0 && <i className="dot" aria-hidden="true" />}
              {n ? `${n} data check${n === 1 ? '' : 's'}` : 'No data problems'}
            </button>
          </div>
        </Popover>
      )}
      {checksOpen && <DataChecksPanel anchor={menu.anchor} onClose={closeChecks} />}
    </h1>
  );
}

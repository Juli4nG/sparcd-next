import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { NO_FILTERS, type FilterState, type Model } from '../../src/data';
import { DatesPicker, MonthYear } from '../../src/components/pickers/DatesPicker';
import { deployment, media, modelOf, person } from '../support/fixtures';

// The picker reads the view and the store; here they are plain values, and the
// Clear dates row hands its action over.
const view = vi.hoisted(() => ({ model: null as unknown, filters: null as unknown }));
const setFilters = vi.hoisted(() => vi.fn());
const clearRow = vi.hoisted(() => ({ onClear: () => {} }));
vi.mock('../../src/lib/useView', () => ({ useView: () => view }));
vi.mock('../../src/store', () => ({ useStore: (pick: (s: unknown) => unknown) => pick({ setFilters }) }));
vi.mock('../../src/components/pickers/shared', () => ({
  ClearRow: ({ onClear }: { onClear: () => void }) => {
    clearRow.onClear = onClear;
    return null;
  },
}));

const MAR_2024 = 2024 * 12 + 2;
// Photos from Mar 2023 to Jun 2024.
const model = modelOf(
  person().upload('u1', {
    deployments: [deployment('AA01', 'Alpha', 12.5, -100.25)],
    media: [media('u1', 'a.jpg', 'AA01', '2023-03-03T10:00:00'), media('u1', 'b.jpg', 'AA01', '2024-06-20T22:00:00')],
  }),
);

const render = (model: Model, f: Partial<FilterState>) => {
  Object.assign(view, { model, filters: { ...NO_FILTERS, ...f } });
  return renderToStaticMarkup(<DatesPicker />);
};
/** The text of the options picked, in order. */
const picked = (html: string) => [...html.matchAll(/<option value="[^"]*" selected="">([^<]*)<\/option>/g)].map((m) => m[1]);

beforeEach(() => setFilters.mockReset());

it('shows a set end as its month and year, picked from a month list and a year list', () => {
  const html = renderToStaticMarkup(<MonthYear end="from" month={MAR_2024} years={[2023, 2024, 2025]} onPick={() => {}} />);
  expect(html).toContain('<legend>From</legend>');
  expect(html).toContain('aria-label="From month"');
  expect(picked(html)).toEqual(['Mar', '2024']);
  expect(html.match(/<option/g)).toHaveLength(12 + 1 + 3);
});

it('shows an open end as Earliest or Latest, with its month list in place and off', () => {
  const from = renderToStaticMarkup(<MonthYear end="from" month={null} years={[2024]} onPick={() => {}} />);
  expect(from).toMatch(/<select[^>]*aria-label="From month"[^>]*disabled=""/);
  expect(picked(from)).toEqual(['—', 'Earliest']);
  expect(picked(renderToStaticMarkup(<MonthYear end="to" month={null} years={[2024]} onPick={() => {}} />))).toEqual(['—', 'Latest']);
});

type Select = ReactElement<{ onChange: (e: { target: { value: string } }) => void }>;
const selectsOf = (field: unknown) => ((field as ReactElement<{ children: unknown[] }>).props.children.filter(Boolean).slice(1) as Select[]);

it('a month picked keeps the year, a year picked keeps the month, and Earliest or Latest opens the end', () => {
  const picks: (number | null)[] = [];
  const [month, year] = selectsOf(MonthYear({ end: 'to', month: MAR_2024, years: [2023, 2024], onPick: (m) => picks.push(m) }));
  month.props.onChange({ target: { value: '10' } });
  year.props.onChange({ target: { value: '2023' } });
  year.props.onChange({ target: { value: '' } });
  expect(picks).toEqual([2024 * 12 + 10, 2023 * 12 + 2, null]);
});

it('a year picked for an open end takes in that whole year', () => {
  const picks: (number | null)[] = [];
  const [, from] = selectsOf(MonthYear({ end: 'from', month: null, years: [2023], onPick: (m) => picks.push(m) }));
  const [, to] = selectsOf(MonthYear({ end: 'to', month: null, years: [2023], onPick: (m) => picks.push(m) }));
  from.props.onChange({ target: { value: '2023' } });
  to.props.onChange({ target: { value: '2023' } });
  expect(picks).toEqual([2023 * 12, 2023 * 12 + 11]);
});

it('opens on Earliest and Latest, saying the span of the photos', () => {
  const html = render(model, {});
  expect(picked(html)).toEqual(['—', 'Earliest', '—', 'Latest']);
  expect(html).toContain('Showing all dates, Mar 2023 to Jun 2024');
});

it('keeps an end it passes on the right side: From past the photos leaves To open and says nothing matches', () => {
  const html = render(model, { dateFrom: '2024-07-01' });
  expect(picked(html)).toEqual(['Jul', '2024', '—', 'Latest']);
  expect(html).toContain('Showing Jul 2024 and later. No photos in view are from these dates.');
});

it('lists the year of a range carried over from data no longer open', () => {
  const html = render(model, { dateFrom: '2025-03-01' });
  expect(picked(html)).toEqual(['Mar', '2025', '—', 'Latest']);
  expect(html).toContain('<option value="2025" selected="">2025</option>');
});

it('says no dated photo is in view, and nothing else, when other filters leave none', () => {
  const html = render(model, { species: { hidden: [], hideUntagged: true } });
  expect(html).toContain('No dated photos in view.');
  expect(html).not.toContain('Showing');
});

it('Clear dates lets the hour go too, as it is shown in the panel', () => {
  render(model, { dateFrom: '2024-01-01', years: [], hours: [5, 5] });
  clearRow.onClear();
  const change = setFilters.mock.calls[0][0] as (f: FilterState) => FilterState;
  expect(change({ ...NO_FILTERS, dateFrom: '2024-01-01', dateTo: '2024-03-31', hours: [5, 5] })).toEqual(NO_FILTERS);
});

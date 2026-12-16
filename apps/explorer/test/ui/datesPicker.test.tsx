import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MonthYear } from '../../src/components/pickers/DatesPicker';

const MAR_2024 = 2024 * 12 + 2;

it('shows its month and year as picked items of a month list and a year list', () => {
  const html = renderToStaticMarkup(<MonthYear label="From" month={MAR_2024} years={[2023, 2024, 2025]} onPick={() => {}} />);
  expect(html).toContain('<legend>From</legend>');
  expect(html).toContain('aria-label="From month"');
  expect(html).toContain('aria-label="From year"');
  expect(html).toContain('<option value="2" selected="">Mar</option>');
  expect(html).toContain('<option value="2024" selected="">2024</option>');
  expect(html.match(/<option/g)).toHaveLength(12 + 3);
});

it('a month picked keeps the year, and a year picked keeps the month', () => {
  const picks: number[] = [];
  type Select = ReactElement<{ onChange: (e: { target: { value: string } }) => void }>;
  const field = MonthYear({ label: 'To', month: MAR_2024, years: [2023, 2024], onPick: (m) => picks.push(m) }) as ReactElement<{ children: [unknown, Select, Select] }>;
  const [, month, year] = field.props.children;
  month.props.onChange({ target: { value: '10' } });
  year.props.onChange({ target: { value: '2023' } });
  expect(picks).toEqual([2024 * 12 + 10, 2023 * 12 + 2]);
});

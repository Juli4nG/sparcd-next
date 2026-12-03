import { SettingChoice, focusRing } from '@sparcd/auth-ui';
import { useStore } from '@/store';

const COORDS = [
  ['latlon', 'Lat/Long'],
  ['utm', 'UTM'],
] as const;

const METHODS = [
  ['round', 'Round'],
  ['truncate', 'Truncate'],
] as const;

const DIGITS: [string, string][] = [
  ['exact', 'As recorded'],
  ['0', '0 decimals (about 100 km)'],
  ['1', '1 decimal (about 10 km)'],
  ['2', '2 decimals (about 1 km)'],
  ['3', '3 decimals (about 100 m)'],
  ['4', '4 decimals (about 10 m)'],
  ['5', '5 decimals (about 1 m)'],
];

/** The header Settings' own choices here: how positions are shown everywhere, downloads included. */
export function DisplaySettings() {
  const { coords, precision } = useStore((s) => s.display);
  const setDisplay = useStore((s) => s.setDisplay);
  return (
    <>
      <SettingChoice label="Coordinates" value={coords} options={COORDS} onChange={(c) => setDisplay({ coords: c })} />
      <SettingChoice label="Precision" value={precision.method} options={METHODS} onChange={(method) => setDisplay({ precision: { ...precision, method } })} />
      <label className="flex flex-col gap-1.5">
        <span className="text-kicker uppercase tracking-[0.16em] font-[600] text-inkSoft">Decimals</span>
        <select
          className={`h-10 px-2 border border-rule bg-paper text-small text-ink ${focusRing}`}
          value={precision.digits === null ? 'exact' : String(precision.digits)}
          onChange={(e) => setDisplay({ precision: { ...precision, digits: e.target.value === 'exact' ? null : Number(e.target.value) } })}
        >
          {DIGITS.map(([v, text]) => (
            <option key={v} value={v}>
              {text}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}

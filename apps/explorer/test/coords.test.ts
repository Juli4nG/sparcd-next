import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRECISION,
  formatDegrees,
  reduceDegrees,
  shownPosition,
  digitsWithin,
  sitePosition,
  toUtm,
  type Precision,
} from '../src/data';
import { deployment, media, modelOf, person } from './support/fixtures';

const round = (digits: number | null): Precision => ({ method: 'round', digits });
const truncate = (digits: number | null): Precision => ({ method: 'truncate', digits });

describe('sitePosition', () => {
  it('keeps valid coordinates', () => {
    expect(sitePosition('12.5', '-100.25')).toEqual({ lat: 12.5, lon: -100.25 });
  });

  it('has no position for blank or out-of-range coordinates', () => {
    expect(sitePosition('', '-100')).toBeNull();
    expect(sitePosition('12', '')).toBeNull();
    expect(sitePosition('95', '190')).toBeNull();
  });
});

describe('positions the lab rounds', () => {
  it('read their decimals from coordinateUncertainty, as FORMAT.md lists them', () => {
    expect(['80000', '8000', '800', '80', '8', '1', ''].map((m) => digitsWithin(m))).toEqual([0, 1, 2, 3, 4, 5, null]);
  });

  it('never allow a step finer than an uncertainty between two of them', () => {
    expect(['200000', '10000', '801', '200', '50', '5', '0.5'].map((m) => digitsWithin(m))).toEqual([0, 0, 1, 2, 3, 4, 5]);
  });

  it('keep the coarsest when deployments share a site', () => {
    const at = (uncertainty: string) => ({ ...deployment('LL01', 'Lab', 31.8, -110.6), coordinateUncertainty: uncertainty });
    for (const order of [['8', '800'], ['800', '8'], ['', '800']]) {
      const c = person();
      order.forEach((u, i) => c.upload(`u${i}`, { deployments: [at(u)], media: [media(`u${i}`, 'a.jpg', 'LL01')] }));
      expect(modelOf(c).sites.map((x) => x.position)).toEqual([{ lat: 31.8, lon: -110.6, digits: 2 }]);
    }
  });

  it('are never shown finer than that, and coarser when the display is', () => {
    const rounded = { lat: 31.8, lon: -110.6, digits: 1 };
    const shown = (precision: Precision) => shownPosition(rounded, { precision });
    expect(shown(round(4))).toMatchObject({ lat: 31.8, lon: -110.6, precision: round(1) });
    expect(shown(round(null)).precision).toEqual(round(1));
    expect(shown(round(0))).toMatchObject({ lat: 32, lon: -111, precision: round(0) });
    const u = toUtm(31.8, -110.6);
    expect(shownPosition({ lat: 31.84321, lon: -110.61234, digits: 1 }, { precision: round(4) })).toMatchObject({ easting: Math.round(u.easting), northing: Math.round(u.northing) });
  });
});

describe('toUtm (WGS84)', () => {
  it('puts a point on the equator at a central meridian at 500000 E, 0 N', () => {
    expect(toUtm(0, 3)).toEqual({ zone: 31, hemisphere: 'N', easting: 500000, northing: 0 });
  });

  it('matches the meridian arc at 45°N on a central meridian', () => {
    const u = toUtm(45, 3);
    expect(u.easting).toBeCloseTo(500000, 3);
    expect(u.northing).toBeCloseTo(4982950.4, 1);
  });

  // Reference values from the old explorer's Python formula for synthetic points.
  it.each([
    [10.5, -105.25, 13, 'N', 472643.964, 1160705.970],
    [-20.25, 47.5, 38, 'S', 761161.180, 7758880.369],
    [60.125, 10.75, 32, 'N', 597234.869, 6666620.047],
  ])('converts (%f, %f) like the old explorer', (lat, lon, zone, hemisphere, easting, northing) => {
    const u = toUtm(lat, lon);
    expect(u.zone).toBe(zone);
    expect(u.hemisphere).toBe(hemisphere);
    expect(u.easting).toBeCloseTo(easting, 2);
    expect(u.northing).toBeCloseTo(northing, 2);
  });
});

describe('display precision', () => {
  it('defaults to rounding at 3 decimals', () => {
    expect(DEFAULT_PRECISION).toEqual({ method: 'round', digits: 3 });
  });

  it('rounds or truncates degrees to 0-5 digits, or leaves them exact', () => {
    expect(reduceDegrees(12.34567, round(3))).toBe(12.346);
    expect(reduceDegrees(12.34567, truncate(3))).toBe(12.345);
    expect(reduceDegrees(-100.98765, round(2))).toBe(-100.99);
    expect(reduceDegrees(-100.98765, truncate(2))).toBe(-100.98);
    expect(reduceDegrees(12.34567, round(0))).toBe(12);
    expect(reduceDegrees(12.34567, round(5))).toBe(12.34567);
    expect(reduceDegrees(12.34567, round(null))).toBe(12.34567);
  });

  it('truncates without float slips', () => {
    expect(reduceDegrees(32.123, truncate(3))).toBe(32.123);
    expect(reduceDegrees(0.3, truncate(1))).toBe(0.3);
  });

  it('formats degrees with the chosen number of digits', () => {
    expect(formatDegrees(12.5, round(3))).toBe('12.500');
    expect(formatDegrees(12.5, round(null))).toBe('12.5');
  });

  it('shows UTM as whole metres of the reduced position', () => {
    const u = shownPosition({ lat: 10.5, lon: -105.25 }, { precision: round(null) });
    expect([u.zone, u.easting, u.northing]).toEqual(['13N', 472644, 1160706]);
  });
});

describe('shownPosition: the one position every view and export uses', () => {
  it('reduces the degrees once and works UTM out from them', () => {
    const s = shownPosition({ lat: 12.34567, lon: -100.98765 }, { precision: round(2) });
    expect([s.lat, s.lon]).toEqual([12.35, -100.99]);
    const u = toUtm(12.35, -100.99);
    expect([s.zone, s.easting, s.northing]).toEqual([`${u.zone}${u.hemisphere}`, Math.round(u.easting), Math.round(u.northing)]);
    const t = shownPosition({ lat: 12.34567, lon: -100.98765 }, { precision: truncate(1) });
    expect([t.lat, t.lon]).toEqual([12.3, -100.9]);
  });

  it('gives two cameras that reduce alike one position, zone included', () => {
    // Either side of the line between zones 12 and 13.
    const a = shownPosition({ lat: 31.8, lon: -108.004 }, { precision: round(2) });
    const b = shownPosition({ lat: 31.8, lon: -107.996 }, { precision: round(2) });
    expect(a).toEqual(b);
    expect(a.zone).toBe('13N');
  });

  it('works south of the equator', () => {
    expect(shownPosition({ lat: -20.25, lon: 47.5 }, { precision: round(2) })).toMatchObject({ zone: '38S', easting: 761161, northing: 7758880 });
  });
});

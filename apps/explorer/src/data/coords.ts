// Coordinates: positions, UTM, display precision and elevation units.
// Camera positions are sensitive, so anything shown or exported goes through
// `shownPosition` at the current display settings first.

/** `digits`: the decimals the lab rounds it to, when it does. Nothing shows it finer. */
export type Position = { lat: number; lon: number; digits?: number };

/** What the Display menu sets. */
export type Display = { coords: 'latlon' | 'utm'; precision: Precision };

/** A deployment's coordinates as a usable position, or null. */
export function sitePosition(latitude: string, longitude: string): Position | null {
  const [lat, lon] = [latitude, longitude].map((v) => (v.trim() ? Number(v) : NaN));
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

/**
 * The decimals of a degree a `coordinateUncertainty` in meters allows: the
 * lab's rounding in FORMAT.md, 80000 for whole degrees down to 1 for five
 * decimals. Null when the position is exact.
 */
export function digitsWithin(coordinateUncertainty = ''): number | null {
  if (!coordinateUncertainty.trim()) return null;
  const digits = Math.round(5 - Math.log10(Number(coordinateUncertainty) / 0.8));
  return Math.min(5, Math.max(0, digits));
}

// --- UTM (WGS84), ported from the old explorer -------------------------------

export type Utm = { zone: number; hemisphere: 'N' | 'S'; easting: number; northing: number };

export function toUtm(lat: number, lon: number): Utm {
  const zone = Math.floor((lon + 180) / 6) + 1;
  const a = 6378137.0;
  const eccSq = 0.00669438;
  const k0 = 0.9996;
  const rad = Math.PI / 180;
  const latRad = lat * rad;
  const lonOriginRad = ((zone - 1) * 6 - 180 + 3) * rad;
  const eccPrimeSq = eccSq / (1 - eccSq);
  const n = a / Math.sqrt(1 - eccSq * Math.sin(latRad) ** 2);
  const t = Math.tan(latRad) ** 2;
  const c = eccPrimeSq * Math.cos(latRad) ** 2;
  const aa = Math.cos(latRad) * (lon * rad - lonOriginRad);
  const m =
    a *
    ((1 - eccSq / 4 - (3 * eccSq ** 2) / 64 - (5 * eccSq ** 3) / 256) * latRad -
      ((3 * eccSq) / 8 + (3 * eccSq ** 2) / 32 + (45 * eccSq ** 3) / 1024) * Math.sin(2 * latRad) +
      ((15 * eccSq ** 2) / 256 + (45 * eccSq ** 3) / 1024) * Math.sin(4 * latRad) -
      ((35 * eccSq ** 3) / 3072) * Math.sin(6 * latRad));
  const easting =
    k0 * n * (aa + ((1 - t + c) * aa ** 3) / 6 + ((5 - 18 * t + t ** 2 + 72 * c - 58 * eccPrimeSq) * aa ** 5) / 120) +
    500000;
  let northing =
    k0 *
    (m +
      n *
        Math.tan(latRad) *
        (aa ** 2 / 2 +
          ((5 - t + 9 * c + 4 * c ** 2) * aa ** 4) / 24 +
          ((61 - 58 * t + t ** 2 + 600 * c - 330 * eccPrimeSq) * aa ** 6) / 720));
  if (lat < 0) northing += 10000000;
  return { zone, hemisphere: lat >= 0 ? 'N' : 'S', easting, northing };
}

/** The inverse of `toUtm` (Snyder's series), on the same ellipsoid. */
export function fromUtm(u: Utm): Position {
  const a = 6378137.0;
  const eccSq = 0.00669438;
  const k0 = 0.9996;
  const rad = Math.PI / 180;
  const eccPrimeSq = eccSq / (1 - eccSq);
  const e1 = (1 - Math.sqrt(1 - eccSq)) / (1 + Math.sqrt(1 - eccSq));
  const x = u.easting - 500000;
  const y = u.hemisphere === 'S' ? u.northing - 10000000 : u.northing;
  const mu = y / k0 / (a * (1 - eccSq / 4 - (3 * eccSq ** 2) / 64 - (5 * eccSq ** 3) / 256));
  const phi =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const n = a / Math.sqrt(1 - eccSq * Math.sin(phi) ** 2);
  const t = Math.tan(phi) ** 2;
  const c = eccPrimeSq * Math.cos(phi) ** 2;
  const r = (a * (1 - eccSq)) / (1 - eccSq * Math.sin(phi) ** 2) ** 1.5;
  const d = x / (n * k0);
  const lat =
    phi -
    ((n * Math.tan(phi)) / r) *
      (d ** 2 / 2 -
        ((5 + 3 * t + 10 * c - 4 * c ** 2 - 9 * eccPrimeSq) * d ** 4) / 24 +
        ((61 + 90 * t + 298 * c + 45 * t ** 2 - 252 * eccPrimeSq - 3 * c ** 2) * d ** 6) / 720);
  const lon =
    (d - ((1 + 2 * t + c) * d ** 3) / 6 + ((5 - 2 * c + 28 * t - 3 * c ** 2 + 8 * eccPrimeSq + 24 * t ** 2) * d ** 5) / 120) /
    Math.cos(phi);
  return { lat: lat / rad, lon: (u.zone - 1) * 6 - 180 + 3 + lon / rad };
}

// --- Display precision -------------------------------------------------------

/** Round or truncate to `digits` decimals of a degree; `null` digits is exact. */
export type Precision = { method: 'round' | 'truncate'; digits: number | null };

export const DEFAULT_PRECISION: Precision = { method: 'round', digits: 3 };

function reduce(value: number, step: number, method: Precision['method']): number {
  // Snap away float noise first, so 32.123 truncates to 32.123, not 32.122.
  const units = Math.round((value / step) * 1e6) / 1e6;
  return (method === 'round' ? Math.sign(units) * Math.round(Math.abs(units)) : Math.trunc(units)) * step;
}

/** A latitude or longitude at the display precision. */
export function reduceDegrees(value: number, p: Precision): number {
  if (p.digits === null) return value;
  return Number(reduce(value, 10 ** -p.digits, p.method).toFixed(p.digits));
}

/** UTM metres at the same precision: d decimals of a degree is about 10^(5-d) m. */
export function reduceMetres(value: number, p: Precision): number {
  if (p.digits === null) return Math.round(value);
  return Math.round(reduce(value, 10 ** (5 - p.digits), p.method));
}

export function formatDegrees(value: number, p: Precision): string {
  const v = reduceDegrees(value, p);
  return p.digits === null ? String(v) : v.toFixed(p.digits);
}

/** The display precision, or the position's own when that is coarser. */
export function precisionFor(pos: Position, p: Precision): Precision {
  return pos.digits === undefined || (p.digits !== null && p.digits <= pos.digits) ? p : { ...p, digits: pos.digits };
}

/** A position as the page shows it: degrees, and UTM as whole metres (`14N`, `366000`, `1389000`). */
export type Shown = { lat: number; lon: number; zone: string; easting: number; northing: number; precision: Precision };

/**
 * A camera position exactly as the page shows it at these display settings:
 * the one place every view, map, export and report gets a position from.
 * Lat/long reduces the degrees and works UTM out from them; UTM reduces
 * easting and northing and converts them back to degrees. Either way every
 * coordinate comes from the one reduced position, so two cameras the table
 * shows alike come out alike everywhere.
 */
export function shownPosition(pos: Position, { coords, precision: asked }: Display): Shown {
  const precision = precisionFor(pos, asked);
  const metres = (u: Utm) => ({
    zone: `${u.zone}${u.hemisphere}`,
    easting: reduceMetres(u.easting, precision),
    northing: reduceMetres(u.northing, precision),
  });
  if (coords === 'latlon') {
    const lat = reduceDegrees(pos.lat, precision);
    const lon = reduceDegrees(pos.lon, precision);
    return { lat, lon, ...metres(toUtm(lat, lon)), precision };
  }
  const u = toUtm(pos.lat, pos.lon);
  const shown = metres(u);
  const back = fromUtm({ ...u, easting: shown.easting, northing: shown.northing });
  // Six decimals (about 0.1 m) is finer than any UTM step, and keeps files tidy.
  return { lat: Number(back.lat.toFixed(6)), lon: Number(back.lon.toFixed(6)), ...shown, precision };
}

/**
 * The precision in words, for a report or an export: "Coordinates rounded to
 * 2 decimal places", "UTM, rounded to 1,000 m".
 */
export function precisionWords(coords: 'latlon' | 'utm', p: Precision): string {
  const how = p.method === 'round' ? 'rounded' : 'truncated';
  if (coords === 'utm') {
    return p.digits === null ? 'UTM to the metre' : `UTM, ${how} to ${(10 ** (5 - p.digits)).toLocaleString('en-US')} m`;
  }
  if (p.digits === null) return 'Coordinates as recorded';
  if (p.digits === 0) return `Coordinates ${how} to whole degrees`;
  return `Coordinates ${how} to ${p.digits} decimal place${p.digits === 1 ? '' : 's'}`;
}

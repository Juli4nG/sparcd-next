// Coordinates: positions, UTM and display precision.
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

/** The uncertainty in meters of a position rounded to 0, 1, 2 … 5 decimals of a degree: the table in FORMAT.md. */
export const UNCERTAINTY = [80000, 8000, 800, 80, 8, 1];

/**
 * The most decimals of a degree that don't show a position finer than its
 * `coordinateUncertainty` in meters. Null when it has none.
 */
export function digitsWithin(coordinateUncertainty = ''): number | null {
  if (!coordinateUncertainty.trim()) return null;
  return Math.max(0, UNCERTAINTY.filter((m) => m >= Number(coordinateUncertainty)).length - 1);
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
 * the one place every view, map, export and report gets a position from. The
 * degrees are reduced once, and UTM, its zone included, is worked out from
 * the reduced degrees, so switching units never narrows a position down.
 */
export function shownPosition(pos: Position, { precision: asked }: Pick<Display, 'precision'>): Shown {
  const precision = precisionFor(pos, asked);
  const lat = reduceDegrees(pos.lat, precision);
  const lon = reduceDegrees(pos.lon, precision);
  const u = toUtm(lat, lon);
  return { lat, lon, zone: `${u.zone}${u.hemisphere}`, easting: Math.round(u.easting), northing: Math.round(u.northing), precision };
}

/** The precision in words, for a report or an export: "Coordinates rounded to 2 decimal places". */
export function precisionWords(coords: Display['coords'], p: Precision): string {
  const what = coords === 'utm' ? 'UTM from coordinates' : 'Coordinates';
  if (p.digits === null) return `${what} as recorded`;
  const how = p.method === 'round' ? 'rounded' : 'truncated';
  if (p.digits === 0) return `${what} ${how} to whole degrees`;
  return `${what} ${how} to ${p.digits} decimal place${p.digits === 1 ? '' : 's'}`;
}

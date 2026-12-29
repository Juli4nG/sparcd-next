import { instant } from './times';

export const COLUMNS = {
  deployments: [
    'deploymentID', 'locationID', 'locationName', 'latitude', 'longitude', 'coordinateUncertainty',
    'deploymentStart', 'deploymentEnd', 'setupBy', 'cameraID', 'cameraModel', 'cameraDelay',
    'cameraHeight', 'cameraDepth', 'cameraTilt', 'cameraHeading', 'detectionDistance',
    'timestampIssues', 'baitUse', 'featureType', 'habitat', 'deploymentGroups', 'deploymentTags',
    'deploymentComments',
  ],
  media: [
    'mediaID', 'deploymentID', 'captureMethod', 'timestamp', 'filePath', 'filePublic', 'fileName',
    'fileMediatype', 'exifData', 'favorite', 'mediaComments',
  ],
  observations: [
    'observationID', 'deploymentID', 'mediaID', 'eventID', 'eventStart', 'eventEnd',
    'observationLevel', 'observationType', 'cameraSetupType', 'scientificName', 'count',
    'lifeStage', 'sex', 'behavior', 'individualID', 'individualPositionRadius',
    'individualPositionAngle', 'individualSpeed', 'bboxX', 'bboxY', 'bboxWidth', 'bboxHeight',
    'classificationMethod', 'classifiedBy', 'classificationTimestamp', 'classificationProbability',
    'observationTags', 'observationComments',
  ],
} as const;

export type Table = keyof typeof COLUMNS;

type RowOf<C extends string, Required extends C> = Record<Required, string> & Partial<Record<C, string>>;

export type Deployment = RowOf<
  (typeof COLUMNS.deployments)[number],
  'deploymentID' | 'latitude' | 'longitude' | 'deploymentStart' | 'deploymentEnd'
>;
export type Media = RowOf<
  (typeof COLUMNS.media)[number],
  'mediaID' | 'deploymentID' | 'timestamp' | 'filePath' | 'filePublic' | 'fileMediatype'
>;
export type Observation = RowOf<
  (typeof COLUMNS.observations)[number],
  'observationID' | 'deploymentID' | 'mediaID' | 'eventStart' | 'eventEnd' | 'observationLevel' | 'observationType'
>;
export type PackageRows = { deployments: Deployment[]; media: Media[]; observations: Observation[] };

/** One row that has a quote or a carriage return in it, from `from`, and where the next one starts. */
function parseRow(text: string, from: number): { row: string[]; next: number } {
  const row: string[] = [];
  let field = '';
  let quoted = false;
  let i = from;
  for (; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') field += text[i++];
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') break;
    else if (c === '\r') {
      if (text[i + 1] === '\n') i++;
      break;
    } else field += c;
  }
  if (quoted) throw new Error('CSV has an unclosed quote');
  row.push(field);
  return { row, next: i + 1 };
}

/** Most rows have no quote and are only cut at their commas: going through a 20 MB list letter by letter freezes the page. */
function parseRows(text: string): string[][] {
  const rows: string[][] = [];
  const find = (what: string, from: number) => {
    const i = text.indexOf(what, from);
    return i === -1 ? text.length : i;
  };
  let quote = -1;
  let cr = -1;
  let end = -1;
  for (let at = 0; at < text.length; ) {
    if (quote < at) quote = find('"', at);
    if (cr < at) cr = find('\r', at);
    if (end < at) end = find('\n', at);
    const { row, next } = quote < end || cr < end ? parseRow(text, at) : { row: text.slice(at, end).split(','), next: end + 1 };
    if (row.length > 1 || row[0] !== '') rows.push(row);
    at = next;
  }
  return rows;
}

/** The rows under their header, with only `columns` when given: a missing one is empty. Accepts a leading BOM and CRLF. */
function keyed(text: string, columns?: readonly string[]): Record<string, string>[] {
  const [header, ...body] = parseRows(text.replace(/^\uFEFF/, ''));
  if (!header) return [];
  if (new Set(header).size !== header.length) throw new Error('CSV repeats a column name');
  const names = columns ?? header;
  const from = names.map((name) => header.indexOf(name));
  return body.map((cells) => {
    const row: Record<string, string> = {};
    for (let i = 0; i < names.length; i++) row[names[i]] = cells[from[i]] ?? '';
    return row;
  });
}

/** Rows keyed by header name. Accepts a leading BOM and CRLF. */
export const parseCsv = (text: string): Record<string, string>[] => keyed(text);

const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export function toCsv(columns: readonly string[], rows: Partial<Record<string, string>>[]): string {
  return [columns, ...rows.map((r) => columns.map((c) => r[c] ?? ''))]
    .map((cells) => cells.map(cell).join(',') + '\n')
    .join('');
}

/** Rows with every standard column (missing ones empty) and nothing else. */
export const parseTable = <T extends Table>(table: T, text: string): PackageRows[T] => keyed(text, COLUMNS[table]) as PackageRows[T];

const byText = (a = '', b = '') => (a < b ? -1 : a > b ? 1 : 0);

/** The time each table is sorted by, if any. */
const TIME: { [T in Table]: (row: PackageRows[T][number]) => number } = {
  deployments: () => 0,
  media: (r) => instant(r.timestamp),
  observations: (r) => instant(r.eventStart),
};

/** `time` is the difference between the two rows' `TIME`. */
const ORDER: { [T in Table]: (a: PackageRows[T][number], b: PackageRows[T][number], time: number) => number } = {
  deployments: (a, b) => byText(a.deploymentID, b.deploymentID),
  media: (a, b, time) =>
    byText(a.deploymentID, b.deploymentID) || time || byText(a.mediaID, b.mediaID),
  observations: (a, b, time) =>
    byText(a.deploymentID, b.deploymentID) ||
    time ||
    byText(a.mediaID, b.mediaID) ||
    byText(a.observationID, b.observationID),
};

/** The rows in FORMAT.md row order, as a new array. Each time is parsed once: parsing in the comparison made a save of 60,000 rows sort for most of a second. */
export function sortTable<T extends Table>(table: T, rows: PackageRows[T]): PackageRows[T] {
  const all: PackageRows[T][number][] = rows;
  const order = ORDER[table];
  const times = Float64Array.from(all, TIME[table]);
  return all
    .map((_, i) => i)
    .sort((i, j) => order(all[i], all[j], times[i] - times[j]))
    .map((i) => all[i]) as PackageRows[T];
}

/** The whole file: standard columns, FORMAT.md row order. */
export function serializeTable<T extends Table>(table: T, rows: PackageRows[T]): string {
  return toCsv(COLUMNS[table], sortTable(table, rows) as Partial<Record<string, string>>[]);
}

/** The same rows, column by column, in the same order. */
export function sameRows<T extends Table>(table: T, a: PackageRows[T], b: PackageRows[T]): boolean {
  const columns: readonly string[] = COLUMNS[table];
  const field = (r: unknown, c: string) => (r as Record<string, string | undefined>)[c] ?? '';
  return a.length === b.length && a.every((r, i) => r === b[i] || columns.every((c) => field(r, c) === field(b[i], c)));
}

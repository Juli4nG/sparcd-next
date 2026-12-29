const RESERVED_CODES = new Set(['settings', 'gate', 'admin', 'backups']);

export const isPersonCode = (code: string): boolean => /^[a-z][a-z0-9]{1,19}$/.test(code) && !RESERVED_CODES.has(code);

export const isLocationId = (id: string): boolean => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id);

export const isMediaId = (id: string): boolean => /^[0-9a-f]{64}$/.test(id);

/** `<locationID>_<YYYY-MM-DD>`, the day the card came out of the camera. */
export const deploymentId = (locationID: string, date: string): string => `${locationID}_${date}`;

/** `n` counts from 1 within one photo. */
export const observationId = (mediaID: string, code: string, n: number): string => `${mediaID}-${code}-${n}`;

/** The `n` of an observationID. Rows sort as text in a file, so `-10` comes before `-2` there. */
export const observationNumber = (observationID: string): number => Number(observationID.slice(observationID.lastIndexOf('-') + 1));

/** Shared by every row of a burst tagged at once. */
export const burstEventId = (deploymentID: string, firstMediaID: string): string =>
  `${deploymentID}-${firstMediaID.slice(0, 12)}`;

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

/** 26 lowercase base32 chars, 130 random bits. */
export const newShareId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(26)), (b) => BASE32[b & 31]).join('');

/**
 * The key name for an original: runs of dots collapse to one (Camtrap DP
 * forbids `..` in a filePath), a backslash becomes `_` (the gate takes no key
 * with one), and a name like a derived image gets `original-`.
 */
export const storedName = (fileName: string): string => {
  const safe = fileName.replace(/\.{2,}/g, '.').replaceAll('\\', '_');
  return /^(thumb|view)\.jpg$/i.test(safe) ? `original-${safe}` : safe;
};

export const originalKey = (mediaID: string, fileName: string): string => `Media/${mediaID}/${storedName(fileName)}`;
/** One lab member's tags on an upload, in the owner's bucket. */
export const labTagsKey = (deploymentID: string, code: string): string => `tags/${deploymentID}/${code}.csv`;
export const thumbKey = (mediaID: string): string => `Media/${mediaID}/thumb.jpg`;
export const viewKey = (mediaID: string): string => `Media/${mediaID}/view.jpg`;
/** What the camera wrote in the file, taken out of it at upload. */
export const cameraDataKey = (mediaID: string): string => `Media/${mediaID}/camera-data.exif`;

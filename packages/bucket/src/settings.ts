import { parseCsv } from './csv';

export type ObservationType = 'animal' | 'human' | 'unknown' | 'blank';

export type Site = {
  locationID: string;
  locationName: string;
  latitude: number;
  longitude: number;
  /** Meters, when the lab rounds the positions people see (FORMAT.md). */
  coordinateUncertainty?: string;
  deploymentGroups: string;
};

export type Species = {
  name: string;
  scientificName: string;
  speciesIconURL: string;
  keyBinding: string | null;
  observationType: ObservationType;
  /** No longer tagged, but still names the tags it has (FORMAT.md). */
  expired?: true;
};

export type License = { name?: string; path?: string; title?: string; scope: 'data' | 'media' };

export type Lab = {
  title: string;
  timeZone: string;
  shareLicenses: License[];
  sitePositionDecimals?: number;
  volunteerSites?: boolean;
  labTagging?: boolean;
  /** Who may make share links; absent means everyone. */
  shareLinks?: 'everyone' | 'admins';
  /** An old SPARC'd storage server whose data the Explorer offers to add (FORMAT.md). */
  oldSparcdStorage?: string;
};

export const parseSites = (csv: string): Site[] =>
  parseCsv(csv).map((r) => ({
    locationID: r.locationID.trim(),
    locationName: r.locationName.trim(),
    latitude: Number(r.latitude),
    longitude: Number(r.longitude),
    coordinateUncertainty: (r.coordinateUncertainty ?? '').trim(),
    deploymentGroups: (r.deploymentGroups ?? '').trim(),
  }));

type RawSpecies = Partial<Record<Exclude<keyof Species, 'expired'>, string | null>> & { expired?: boolean };

export const parseSpecies = (json: string): Species[] =>
  (JSON.parse(json) as RawSpecies[]).map((s) => ({
    name: (s.name ?? '').trim(),
    scientificName: (s.scientificName ?? '').trim(),
    speciesIconURL: (s.speciesIconURL ?? '').trim(),
    keyBinding: s.keyBinding?.trim() || null,
    observationType: ((s.observationType ?? '').trim() || 'animal') as ObservationType,
    ...(s.expired === true && { expired: true as const }),
  }));

/** The species people tag from: the list without the expired ones. */
export const taggable = (list: Species[]): Species[] => list.filter((s) => !s.expired);

export const parseLab = (json: string): Lab => JSON.parse(json) as Lab;

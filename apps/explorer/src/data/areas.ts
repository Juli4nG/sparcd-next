import { parseSites } from '@sparcd/bucket';
import { areaOf } from './model';

/** Each site's area, by locationID, in the lab's site list. */
export const labAreas = (sites: string) => new Map(parseSites(sites).map((s) => [s.locationID, areaOf(s.deploymentGroups)]));

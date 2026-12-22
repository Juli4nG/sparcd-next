import { parseSpecies, readLab, type Bucket, type Session, type Species } from '@sparcd/bucket';
import { listPeople, type Person } from './gate';

/** Everyone, with each person's bucket and the species list their tags are counted against. */
export type LabPeople = { people: Person[]; buckets: Map<string, Bucket>; species: Species[] };

export async function readPeople(session: Session): Promise<LabPeople> {
  const [people, lab, species] = await Promise.all([listPeople(session), readLab(session), session.settings.getText('species.json')]);
  return {
    people,
    buckets: new Map([[session.code, session.bucket], ...lab.people.map((p): [string, Bucket] => [p.code, p.bucket])]),
    species: species === null ? [] : parseSpecies(species),
  };
}

const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** "19 Nov 2026" for `2026-11-19`, a dash for none. */
export const dayOf = (iso: string) => (iso ? day.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`)) : '–');

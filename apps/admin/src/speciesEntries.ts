import { parseSpecies, type Species } from '@sparcd/bucket';

/** One entry of species.json as stored, so fields this app doesn't know stay in the file. */
export type Entry = Record<string, unknown>;

export const readSpecies = (text: string | null): Entry[] => (text === null ? [] : (JSON.parse(text) as Entry[]));
export const writeSpecies = (entries: Entry[]): string => `${JSON.stringify(entries, null, 2)}\n`;
export const speciesOf = (entry: Entry): Species => parseSpecies(JSON.stringify([entry]))[0];

export const TYPES: [Species['observationType'], string][] = [
  ['animal', 'Animal'],
  ['human', 'Person'],
  ['unknown', 'Unknown'],
  ['blank', 'Nothing in the photo'],
];

/** The one key with a name: either Shift key, spelled as FORMAT.md has it. */
export const SHIFT = 'Shift';
/** How a key shows. */
export const keyName = (key: string) => (key === SHIFT ? SHIFT : key.toUpperCase());

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Tags name a species by its scientific name, so changing it would leave them under the old one. */
export const SCIENTIFIC_STAYS = 'Tags are stored under the scientific name, so it can’t change. To use another, archive this species and add a new one.';

/**
 * Archived in Admin, `expired` in the file: not tagged any more, but still naming the tags it has. Its key goes, so another species can have it.
 * Brought back, it is tagged again, with no key until one is given.
 */
export function setExpired(entries: Entry[], index: number, expired: boolean): Entry[] {
  return entries.map((entry, i) => {
    if (i !== index) return entry;
    const { expired: _, ...rest } = entry;
    // A key given while it was expired was never checked against the others.
    return { ...rest, keyBinding: null, ...(expired && { expired: true }) };
  });
}

/** What stops this species being saved, or null. `index` is the entry being edited; it isn't compared with itself. */
export function speciesProblem(entries: Entry[], next: Species, index?: number): string | null {
  const before = index === undefined ? undefined : speciesOf(entries[index]);
  const others = entries.filter((_, i) => i !== index).map(speciesOf);
  if (!next.name) return 'Give the species a name.';
  if (!next.scientificName) return 'Give the species a scientific name. Tags are stored under it.';
  if (before && next.scientificName !== before.scientificName) return SCIENTIFIC_STAYS;
  const namesake = next.name !== before?.name && others.find((s) => same(s.name, next.name));
  if (namesake) return namesake.expired ? `${namesake.name} is the name of an archived species. Rename that one first.` : `${next.name} is already on the list.`;
  const twin = next.scientificName !== before?.scientificName && others.find((s) => same(s.scientificName, next.scientificName));
  if (twin) return `${next.scientificName} is already on the list, as ${twin.name}.`;
  // Tags of these two types carry no name, so a second entry's would read as the first's.
  if (next.observationType !== before?.observationType && (next.observationType === 'unknown' || next.observationType === 'blank')) {
    const holder = others.find((s) => s.observationType === next.observationType);
    const label = TYPES.find(([type]) => type === next.observationType)![1];
    if (holder) return `Only one species can have the type ${label}, and ${holder.name}${holder.expired ? ', archived,' : ''} has it. Rename that one, or choose another type.`;
  }
  if (next.keyBinding && next.keyBinding !== before?.keyBinding) {
    if (next.keyBinding !== SHIFT && !/^\p{L}$/u.test(next.keyBinding)) return 'The key is one letter or Shift.';
    // An expired species is on no key in the Tagger, whatever its entry says.
    const owner = others.find((s) => !s.expired && s.keyBinding && same(s.keyBinding, next.keyBinding!));
    if (owner) return `The key ${keyName(next.keyBinding)} already belongs to ${owner.name}.`;
  }
  if (next.speciesIconURL && next.speciesIconURL !== before?.speciesIconURL && !/^https:\/\/\S+$/.test(next.speciesIconURL))
    return 'The picture is a web address that starts with https://.';
  return null;
}

/** Writes only the fields that changed. */
export function putSpecies(entries: Entry[], next: Species, index?: number): Entry[] {
  const before = index === undefined ? undefined : speciesOf(entries[index]);
  const changed = Object.entries(next).filter(([field, value]) => !before || before[field as keyof Species] !== value);
  if (index === undefined) return [...entries, Object.fromEntries(changed)];
  return entries.map((entry, i) => (i === index ? { ...entry, ...Object.fromEntries(changed) } : entry));
}

/** Where the entry with this scientific name is now; -1 when someone removed it. */
export const indexOfSpecies = (entries: Entry[], scientificName: string): number =>
  entries.findIndex((e) => speciesOf(e).scientificName === scientificName);

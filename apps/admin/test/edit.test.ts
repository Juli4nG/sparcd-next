import { describe, expect, it } from 'vitest';
import type { Species } from '@sparcd/bucket';
import { formOfLab, labProblem, mergeLab } from '../src/lab';
import { formOf, putSite, readSites, removeSite, siteId, siteProblem, splitPosition, withRange, writeSites } from '../src/siteList';
import { indexOfSpecies, putSpecies, readSpecies, SCIENTIFIC_STAYS, setExpired, speciesOf, speciesProblem, writeSpecies } from '../src/speciesEntries';

describe('species', () => {
  const entries = readSpecies(
    JSON.stringify([
      { name: 'Bobcat', scientificName: 'Lynx rufus ', keyBinding: 'L', note: 'kept' },
      { name: 'Ghost', scientificName: 'Casper', speciesIconURL: 'http://old/x.png', keyBinding: '1', observationType: 'blank' },
    ]),
  );
  const bobcat = speciesOf(entries[0]);
  const puma: Species = { name: 'Puma', scientificName: 'Puma concolor', speciesIconURL: '', keyBinding: 'P', observationType: 'animal' };

  it('changes only what was edited and keeps unknown fields', () => {
    expect(putSpecies(entries, { ...bobcat, name: 'Wildcat' }, 0)[0]).toEqual({ name: 'Wildcat', scientificName: 'Lynx rufus ', keyBinding: 'L', note: 'kept' });
    expect(putSpecies(entries, bobcat, 0)).toEqual(entries);
    expect(putSpecies(entries, puma)[2]).toEqual(puma);
    expect(writeSpecies([]).endsWith('\n')).toBe(true);
    expect(indexOfSpecies(entries, 'Lynx rufus')).toBe(0);
    expect(indexOfSpecies(entries, 'Gone')).toBe(-1);
  });

  it('refuses duplicates, taken keys and bad values', () => {
    expect(speciesProblem(entries, puma)).toBeNull();
    expect(speciesProblem(entries, bobcat, 0)).toBeNull();
    expect(speciesProblem(entries, { ...puma, name: 'bobcat' })).toMatch('already on the list');
    expect(speciesProblem(entries, { ...puma, scientificName: 'lynx RUFUS' })).toMatch('as Bobcat');
    expect(speciesProblem(entries, { ...puma, keyBinding: 'l' })).toMatch('belongs to Bobcat');
    expect(speciesProblem(entries, { ...puma, keyBinding: '7' })).toMatch('one letter or Shift');
    expect(speciesProblem(entries, { ...puma, keyBinding: 'Shift' })).toBeNull();
    const taken = putSpecies(entries, { ...bobcat, keyBinding: 'Shift' }, 0);
    expect(speciesProblem(taken, { ...puma, keyBinding: 'Shift' })).toBe('The key Shift already belongs to Bobcat.');
    expect(speciesProblem(entries, { ...puma, speciesIconURL: 'javascript:x' })).toMatch('https://');
    expect(speciesProblem(entries, { ...puma, scientificName: '' })).toMatch('scientific name');
  });

  it('takes one species of type Unknown and one of Nothing in the photo, whose tags carry no name', () => {
    const unknown = { name: 'Unknown', scientificName: 'Incognita', keyBinding: null, observationType: 'unknown' };
    const list = [...entries, unknown];
    const bat: Species = { ...puma, name: 'Unidentified bat', scientificName: 'Chiroptera sp.', observationType: 'unknown' };
    expect(speciesProblem(entries, bat)).toBeNull();
    expect(speciesProblem(list, bat)).toBe('Only one species can have the type Unknown, and Unknown has it. Rename that one, or choose another type.');
    expect(speciesProblem([...entries, { ...unknown, expired: true }], bat)).toMatch('and Unknown, archived, has it');
    expect(speciesProblem(list, { ...bobcat, observationType: 'blank' }, 0)).toMatch('and Ghost has it');
    // Tags of people keep the scientific name, and a list that has two already can still be edited.
    expect(speciesProblem([...list, { ...unknown, name: 'Human', scientificName: 'Homo sapiens', observationType: 'human' }], { ...bat, observationType: 'human' })).toBeNull();
    expect(speciesProblem([...list, { ...unknown, ...bat }], { ...bat, keyBinding: 'B' }, 3)).toBeNull();
  });

  it('lets an old value that breaks a rule stay while something else is edited', () => {
    expect(speciesProblem(entries, { ...speciesOf(entries[1]), name: 'False trigger' }, 1)).toBeNull();
  });

  it('keeps the scientific name of a species already on the list', () => {
    expect(speciesProblem(entries, { ...bobcat, scientificName: 'Lynx lynx' }, 0)).toBe(SCIENTIFIC_STAYS);
  });

  it('says when it is an archived species that has the name', () => {
    expect(speciesProblem(setExpired(entries, 0, true), { ...puma, name: 'bobcat' })).toBe('Bobcat is the name of an archived species. Rename that one first.');
  });

  it('expires a species and frees its key, and brings it back keyless with the rest kept', () => {
    const expired = setExpired(entries, 0, true);
    expect(expired[0]).toEqual({ name: 'Bobcat', scientificName: 'Lynx rufus ', keyBinding: null, note: 'kept', expired: true });
    expect(speciesOf(expired[0]).expired).toBe(true);
    expect(expired[1]).toBe(entries[1]);
    expect(setExpired(expired, 0, false)[0]).toEqual({ name: 'Bobcat', scientificName: 'Lynx rufus ', keyBinding: null, note: 'kept' });
    // A key given while expired was never checked against the others' keys, so it doesn't come back with it.
    expect(setExpired([{ ...expired[0], keyBinding: 'G' }], 0, false)[0].keyBinding).toBeNull();
    // An expired entry still holding a key, as one written by hand may, doesn't keep it from another species.
    const handWritten = readSpecies(JSON.stringify([{ ...entries[0], expired: true }]));
    expect(speciesProblem(handWritten, { ...puma, keyBinding: 'L' })).toBeNull();
  });
});

describe('sites', () => {
  const text = 'locationID,locationName,latitude,longitude,elevation,deploymentGroups\na,"Draw, East",31.84210,-110.6,1200,area:East | team:2\n';
  const list = readSites(text);
  const form = formOf(list.rows[0]);

  it('round-trips with extra columns and positions as typed', () => {
    expect(writeSites(list)).toBe(text);
    expect(writeSites(putSite(list, form, 'a'))).toBe(text);
    expect(writeSites(putSite(list, { ...form, latitude: '31.9', range: 'West' }, 'a'))).toBe(text.replace('31.84210', '31.9').replace('area:East', 'area:West'));
  });

  it('adds, removes, and keeps the columns of an emptied list', () => {
    const added = putSite(list, { locationID: 'b', locationName: 'B', latitude: '1', longitude: '2', range: '' });
    expect(writeSites(added)).toBe(`${text}b,B,1,2,,\n`);
    const none = writeSites(removeSite(list, 'a'));
    expect(readSites(none)).toEqual({ columns: list.columns, rows: [] });
    expect(readSites(null).columns).toContain('deploymentGroups');
  });

  it('adds the groups column only when a range needs it', () => {
    const bare = readSites('locationID,locationName,latitude,longitude\na,A,1,2\n');
    expect(putSite(bare, formOf(bare.rows[0]), 'a').columns).toEqual(bare.columns);
    expect(writeSites(putSite(bare, { ...formOf(bare.rows[0]), range: 'East' }, 'a'))).toMatch('area:East');
  });

  it('checks names, IDs and positions', () => {
    const next = { locationID: 'creek-bend', locationName: 'Creek Bend', latitude: '31.8', longitude: '-110.6', range: '' };
    expect(siteProblem(list, next)).toBeNull();
    expect(siteProblem(list, { ...next, locationID: 'a' })).toMatch('already');
    expect(siteProblem(list, { ...next, locationID: 'Creek Bend' })).toMatch('lowercase');
    expect(siteProblem(list, { ...next, locationName: 'draw, east' })).toMatch('already');
    expect(siteProblem(list, { ...next, latitude: '91' })).toMatch('Latitude');
    expect(siteProblem(list, { ...next, longitude: '110,6' })).toMatch('Longitude');
    expect(siteProblem(list, { ...next, range: 'a|b' })).toMatch('range');
    expect(siteProblem(list, { ...form, latitude: '0' }, 'a')).toBeNull();
  });

  it('reads what people type', () => {
    expect(siteId(' Cañón  Bend #2 ')).toBe('canon-bend-2');
    expect(splitPosition('31.8, -110.6')).toEqual({ latitude: '31.8', longitude: '-110.6' });
    expect(withRange('team:2', 'East')).toBe('area:East | team:2');
    expect(withRange('area: East | team:2', '')).toBe('team:2');
  });
});

describe('lab.json', () => {
  const text = '{"title":"Lab","timeZone":"America/Phoenix","shareLicenses":[{"scope":"data"}],"sitePositionDecimals":2,"other":1}';
  const form = formOfLab(JSON.parse(text));

  it('keeps every other field, and the same bytes when nothing changed', () => {
    expect(mergeLab(text, form)).toBe(text);
    expect(JSON.parse(mergeLab(text, { ...form, labTagging: true }))).toEqual({ ...JSON.parse(text), labTagging: true });
  });

  it('keeps share links for everyone unless told, and a stored choice exactly as stored', () => {
    expect(form.shareLinks).toBe('everyone');
    const admins = mergeLab(text, { ...form, shareLinks: 'admins' });
    expect(JSON.parse(admins)).toEqual({ ...JSON.parse(text), shareLinks: 'admins' });
    const stored = formOfLab(JSON.parse(admins));
    expect(stored.shareLinks).toBe('admins');
    expect(mergeLab(admins, stored)).toBe(admins);
    expect(JSON.parse(mergeLab(admins, { ...stored, labTagging: true })).shareLinks).toBe('admins');
    expect(JSON.parse(mergeLab(admins, { ...stored, shareLinks: 'everyone' })).shareLinks).toBe('everyone');
    const everyone = text.replace('"other":1', '"other":1,"shareLinks":"everyone"');
    expect(mergeLab(everyone, formOfLab(JSON.parse(everyone)))).toBe(everyone);
  });

  it('adds, changes and drops rounding', () => {
    expect(JSON.parse(mergeLab(text, { ...form, decimals: 0 })).sitePositionDecimals).toBe(0);
    const exact = mergeLab(text, { ...form, decimals: null });
    expect(JSON.parse(exact)).not.toHaveProperty('sitePositionDecimals');
    expect(JSON.parse(mergeLab(exact, { ...form, decimals: 1 })).sitePositionDecimals).toBe(1);
  });

  it('needs a name and a real time zone', () => {
    expect(labProblem(form)).toBeNull();
    expect(labProblem({ ...form, title: ' ' })).toMatch('name');
    expect(labProblem({ ...form, timeZone: 'Mars/Base' })).toMatch('time zone');
  });
});

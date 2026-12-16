import { describe, expect, it } from 'vitest';
import { accessSummary, areaState, dayText, goneFrom, kindOf, labSites, recordOf, toggleArea, toggleSite, type Given, type SiteGroup } from '../src/access';
import type { Person } from '../src/gate';

const SITES =
  'locationID,locationName,latitude,longitude,deploymentGroups\n' +
  'north-wash,North Wash,31.5,-110.5,area:Area 1\n' +
  'south-mesa,South Mesa,31.2,-110.2,trail | Area: Area 2\n' +
  'east-tank,East Tank,31.3,-110.3,area:Area 1\n' +
  'plain-flat,Plain Flat,31.4,-110.4,\n';

const groups = labSites(SITES);
const [one, two, none] = groups as [SiteGroup & { area: string }, SiteGroup & { area: string }, SiteGroup];

describe('the lab’s sites', () => {
  it('come by area, A to Z, each with its sites by name, and the sites with no area last', () => {
    expect(groups).toEqual([
      { area: 'Area 1', sites: [{ id: 'east-tank', name: 'East Tank' }, { id: 'north-wash', name: 'North Wash' }] },
      { area: 'Area 2', sites: [{ id: 'south-mesa', name: 'South Mesa' }] },
      { area: null, sites: [{ id: 'plain-flat', name: 'Plain Flat' }] },
    ]);
  });

  it('are none without a site list', () => {
    expect(labSites(null)).toEqual([]);
  });
});

describe('the three kinds', () => {
  it('are what a record lets a person do, and back', () => {
    expect(kindOf({ canUpload: true, areaAccess: 'tag' })).toBe('volunteer');
    // From before Taggers: a volunteer who only viewed their areas is still a volunteer.
    expect(kindOf({ canUpload: true, areaAccess: 'view' })).toBe('volunteer');
    expect(kindOf({ canUpload: false, areaAccess: 'tag' })).toBe('tagger');
    expect(kindOf({ canUpload: false, areaAccess: 'view' })).toBe('partner');
    expect(recordOf('volunteer')).toEqual({ canUpload: true, areaAccess: 'tag' });
    expect(recordOf('tagger')).toEqual({ canUpload: false, areaAccess: 'tag' });
    expect(recordOf('partner')).toEqual({ canUpload: false, areaAccess: 'view' });
  });
});

describe('picking areas and sites', () => {
  const nothing: Given = { areas: [], sites: [] };

  it('an area’s box is on for the whole area, mixed for any of its sites one by one', () => {
    expect(areaState({ areas: ['Area 1'], sites: [] }, one)).toBe('on');
    expect(areaState({ areas: [], sites: ['north-wash'] }, one)).toBe('mixed');
    expect(areaState({ areas: [], sites: ['north-wash', 'east-tank'] }, one)).toBe('mixed');
    expect(areaState(nothing, one)).toBe('off');
    expect(areaState({ areas: [], sites: ['plain-flat'] }, none)).toBe('mixed');
  });

  it('ticking an area gives all of it in place of its sites, and unticking takes all of it away', () => {
    const some = { areas: [], sites: ['north-wash', 'plain-flat'] };
    expect(toggleArea(some, one)).toEqual({ areas: ['Area 1'], sites: ['plain-flat'] });
    expect(toggleArea({ areas: ['Area 1', 'Area 2'], sites: ['plain-flat'] }, one)).toEqual({ areas: ['Area 2'], sites: ['plain-flat'] });
  });

  it('unticking one site of a whole area leaves its other sites one by one', () => {
    expect(toggleSite({ areas: ['Area 1'], sites: [] }, one, 'north-wash')).toEqual({ areas: [], sites: ['east-tank'] });
  });

  it('ticking sites gives them one by one, the last of an area too, so a site added to it later isn’t given', () => {
    const first = toggleSite(nothing, one, 'north-wash');
    expect(first).toEqual({ areas: [], sites: ['north-wash'] });
    expect(toggleSite(first, one, 'east-tank')).toEqual({ areas: [], sites: ['north-wash', 'east-tank'] });
    expect(toggleSite(first, one, 'north-wash')).toEqual(nothing);
    expect(toggleSite(nothing, none, 'plain-flat')).toEqual({ areas: [], sites: ['plain-flat'] });
    expect(toggleSite(nothing, two, 'south-mesa')).toEqual({ areas: [], sites: ['south-mesa'] });
  });

  it('finds what was given that the site list no longer has', () => {
    expect(goneFrom({ areas: ['Area 1', 'Area 9'], sites: ['plain-flat', 'old-spring'] }, groups)).toEqual({ areas: ['Area 9'], sites: ['old-spring'] });
  });
});

describe('a person’s access in one line', () => {
  const names = new Map(groups.flatMap((g) => g.sites.map((s) => [s.id, s.name] as const)));
  const person = (access: Partial<Person>): Person => ({
    code: 'pia', name: 'Pia', status: 'active', admin: false, createdAt: '', canUpload: true, areas: [], sites: [], areaAccess: 'tag', dataFrom: null, dataTo: null, ...access,
  });
  const line = (access: Partial<Person>, labTagging = false) => accessSummary(person(access), labTagging, names);

  it('names the kind and what they were given', () => {
    expect(line({ admin: true, canUpload: false })).toBe('Sees and tags everything');
    expect(line({})).toBe('Volunteer · Uploads, and tags their own');
    expect(line({ areas: ['Area 2'] })).toBe('Volunteer · Also sees and tags Area 2');
    expect(line({ areas: ['Area 2'], areaAccess: 'view' })).toBe('Volunteer · Also sees Area 2');
    expect(line({ canUpload: false, sites: ['north-wash', 'plain-flat'] })).toBe('Tagger · Tags North Wash and Plain Flat');
    expect(line({ canUpload: false, areaAccess: 'view', areas: ['Area 1'], sites: ['south-mesa', 'gone-site'] })).toBe('Partner · Sees Area 1, South Mesa and gone-site');
    expect(line({ canUpload: false, areas: ['Area 1', 'Area 2'], sites: ['north-wash', 'plain-flat'] })).toBe('Tagger · Tags Area 1, Area 2 and 2 more');
    expect(line({ canUpload: false })).toBe('Tagger · No sites yet');
    expect(line({ canUpload: false, areaAccess: 'view' })).toBe('Partner · No sites yet');
  });

  it('says the days of photos they see', () => {
    expect(line({ canUpload: false, areas: ['Area 1'], dataFrom: '2026-11-02', dataTo: '2026-11-10' })).toBe(
      `Tagger · Tags Area 1 · Photos from ${dayText('2026-11-02')} to ${dayText('2026-11-10')}`,
    );
    expect(line({ areas: ['Area 1'], dataFrom: '2026-11-02' })).toBe(`Volunteer · Also sees and tags Area 1 · Photos from ${dayText('2026-11-02')} on`);
    expect(line({ canUpload: false, areaAccess: 'view', sites: ['plain-flat'], dataTo: '2026-11-10' })).toBe(`Partner · Sees Plain Flat · Photos up to ${dayText('2026-11-10')}`);
    expect(dayText('2026-11-02')).toMatch(/2026/);
  });

  it('says everyone who uploads sees everyone’s uploads with lab tagging on, and Taggers and partners still only what they were given', () => {
    expect(line({ admin: true }, true)).toBe('Sees and tags everything');
    expect(line({ areas: ['Area 2'], dataFrom: '2026-11-02' }, true)).toBe("Volunteer · Sees and tags everyone's");
    expect(line({ canUpload: false, areas: ['Area 1'] }, true)).toBe('Tagger · Tags Area 1');
    expect(line({ canUpload: false, areaAccess: 'view' }, true)).toBe('Partner · No sites yet');
  });
});

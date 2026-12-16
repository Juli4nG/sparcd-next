import { describe, expect, it } from 'vitest';
import { accessSummary, labAreas } from '../src/access';
import type { Person } from '../src/gate';

const SITES =
  'locationID,locationName,latitude,longitude,deploymentGroups\n' +
  'north-wash,North Wash,31.5,-110.5,area:Area 1\n' +
  'south-mesa,South Mesa,31.2,-110.2,trail | Area: Area 2\n' +
  'east-tank,East Tank,31.3,-110.3,area:Area 1\n' +
  'plain-flat,Plain Flat,31.4,-110.4,\n';

describe('the lab’s areas', () => {
  it('come from the site list’s area groups, with how many sites each has', () => {
    expect(labAreas(SITES)).toEqual([
      { name: 'Area 1', sites: 2 },
      { name: 'Area 2', sites: 1 },
    ]);
  });

  it('are none without a site list or areas in it', () => {
    expect(labAreas(null)).toEqual([]);
    expect(labAreas('locationID,locationName,latitude,longitude\nx,X,1,1\n')).toEqual([]);
  });
});

describe('a person’s access in one line', () => {
  const person = (access: Partial<Person>): Person => ({
    code: 'pia', name: 'Pia', status: 'active', admin: false, createdAt: '', canUpload: true, areas: [], areaAccess: 'view', ...access,
  });

  it('says what each kind of login may do with lab tagging off', () => {
    const line = (access: Partial<Person>) => accessSummary(person(access), false);
    expect(line({ admin: true, canUpload: false })).toBe('Sees and tags everything');
    expect(line({})).toBe('Uploads photos · Sees their own');
    expect(line({ areas: ['Area 2'], areaAccess: 'tag' })).toBe('Uploads photos · Sees and tags Area 2');
    expect(line({ canUpload: false, areas: ['Area 1', 'Area 2'] })).toBe('No uploading · Sees Area 1 and Area 2');
    expect(line({ canUpload: false, areas: ['A', 'B', 'C'] })).toBe('No uploading · Sees A, B and C');
    // The gate takes no tags from a login that can't upload, whatever its areaAccess says.
    expect(line({ canUpload: false, areas: ['Area 1'], areaAccess: 'tag' })).toBe('No uploading · Sees Area 1');
  });

  it('says everyone who uploads sees everyone’s uploads with lab tagging on, and a partner still only their areas', () => {
    const line = (access: Partial<Person>) => accessSummary(person(access), true);
    expect(line({ admin: true })).toBe('Sees and tags everything');
    expect(line({})).toBe("Uploads photos · Sees and tags everyone's");
    expect(line({ areas: ['Area 2'], areaAccess: 'view' })).toBe("Uploads photos · Sees and tags everyone's");
    expect(line({ canUpload: false, areas: ['Area 1'] })).toBe('No uploading · Sees Area 1');
    expect(line({ canUpload: false })).toBe('No uploading · Sees their own');
  });
});

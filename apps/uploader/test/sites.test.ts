import { describe, expect, it } from 'vitest';
import type { Deployment, Site } from '@sparcd/bucket';
import { deploymentRow } from '../src/send/photos';
import { newSiteId, ownSites, readSiteForm, splitPosition } from '../src/send/sites';

const lab: Site[] = [{ locationID: 'owl-canyon', locationName: 'Owl Canyon', latitude: 31.9, longitude: -110.7, coordinateUncertainty: '8000', deploymentGroups: 'area:North' }];
const row = (locationID: string, date: string, latitude = '31.84213', longitude = '-110.61942'): Deployment => ({
  deploymentID: `${locationID}_${date}`,
  locationID,
  locationName: locationID === 'ana-creek-bend' ? 'Creek Bend' : locationID,
  latitude,
  longitude,
  deploymentStart: `${date}T06:00:00-07:00`,
  deploymentEnd: `${date}T07:00:00-07:00`,
});

describe('ownSites', () => {
  it('lists each site the volunteer added once, with the position they typed', () => {
    const rows = [row('owl-canyon', '2026-11-01', '31.9', '-110.7'), row('ana-creek-bend', '2026-11-02'), row('ana-creek-bend', '2026-11-09'), row('', '2026-11-03')];
    expect(ownSites(rows, 'ana', lab)).toEqual([
      { locationID: 'ana-creek-bend', locationName: 'Creek Bend', latitude: 31.84213, longitude: -110.61942, coordinateUncertainty: '', deploymentGroups: '' },
    ]);
  });

  it('keeps the uncertainty a row was made with, so a rounded position never comes back as exact', () => {
    const rounded = { ...row('ana-ridge', '2026-11-01', '31.8', '-110.6'), coordinateUncertainty: '8000' };
    expect(ownSites([rounded], 'ana', lab)[0].coordinateUncertainty).toBe('8000');
  });

  it('leaves out lab sites, including ones the lab has since dropped, and other people\'s sites', () => {
    const rows = [row('owl-canyon', '2026-11-01'), row('old-tank', '2026-11-01'), row('ben-creek', '2026-11-01'), row('ana-creek', '2026-11-01')];
    expect(ownSites(rows, 'ana', [...lab, { ...lab[0], locationID: 'ana-creek' }])).toEqual([]);
  });
});

describe('newSiteId', () => {
  it('is the person code and a slug of the name', () => {
    expect(newSiteId('ana', 'Creek Bend')).toBe('ana-creek-bend');
    expect(newSiteId('ana', '  Ojo de Agua (upper)  ')).toBe('ana-ojo-de-agua-upper');
    expect(newSiteId('ana', 'Cañón #2')).toBe('ana-canon-2');
    expect(newSiteId('ana', '***')).toBe('');
  });
});

describe('splitPosition', () => {
  it('splits a position pasted as one', () => {
    expect(splitPosition('31.84213, -110.61942')).toEqual({ latitude: '31.84213', longitude: '-110.61942' });
    expect(splitPosition('31.84213')).toBeUndefined();
  });
});

describe('readSiteForm', () => {
  const taken = [...lab, { ...lab[0], locationID: 'ana-creek-bend' }];

  it('makes the site exactly as typed', () => {
    expect(readSiteForm({ name: ' Juniper Wash ', latitude: '31.84213', longitude: '-110.61942' }, 'ana', taken)).toEqual({
      site: { locationID: 'ana-juniper-wash', locationName: 'Juniper Wash', latitude: 31.84213, longitude: -110.61942, deploymentGroups: '' },
      problems: {},
    });
  });

  it('says what to fix in each field', () => {
    const { site, problems } = readSiteForm({ name: 'Creek Bend', latitude: '91', longitude: '31,5' }, 'ana', taken);
    expect(site).toBeUndefined();
    expect(Object.keys(problems)).toEqual(['name', 'latitude', 'longitude']);
    expect(readSiteForm({ name: '', latitude: 'north', longitude: '-181' }, 'ana', []).problems).toMatchObject({
      name: expect.stringMatching(/name/),
      latitude: expect.stringMatching(/-90 to 90/),
      longitude: expect.stringMatching(/-180 to 180/),
    });
  });

  it('refuses the name of a lab site or one of their own, whatever the case and spacing, and points to it', () => {
    const own = { locationID: 'ana-juniper-wash', locationName: 'Juniper Wash', latitude: 31.8, longitude: -110.6, deploymentGroups: '' };
    for (const [name, existing] of [['owl canyon', lab[0]], ['  OWL  Canyon ', lab[0]], ['OwlCanyon', lab[0]], ['juniper wash', own]] as const) {
      const read = readSiteForm({ name, latitude: '10', longitude: '10' }, 'ana', [...lab, own]);
      expect(read.site).toBeUndefined();
      expect(read.existing).toBe(existing);
      expect(read.problems.name).toBe(`There is already a site called ${existing.locationName}. Use it, or give this one another name.`);
    }
    expect(readSiteForm({ name: 'Owl Canyon Rim', latitude: '10', longitude: '10' }, 'ana', lab).existing).toBeUndefined();
  });
});

describe('deploymentRow', () => {
  it('copies the uncertainty of a rounded lab position, and leaves it empty for an exact one', () => {
    const media = [{ mediaID: 'a', deploymentID: 'd', timestamp: '2026-11-01T06:00:00-07:00', filePath: 'x', filePublic: 'true', fileMediatype: 'image/jpeg' }];
    expect(deploymentRow(lab[0], 'd', media).coordinateUncertainty).toBe('8000');
    expect(deploymentRow({ ...lab[0], coordinateUncertainty: '' }, 'd', media).coordinateUncertainty).toBe('');
  });
});

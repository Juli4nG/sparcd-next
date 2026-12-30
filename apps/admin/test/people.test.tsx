import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Session } from '@sparcd/bucket';
import type { SiteGroup } from '../src/access';
import { reason, type Person } from '../src/gate';
import { PeopleView, readLabTagging, readSiteGroups } from '../src/People';

const pia: Person = { code: 'pia', name: 'Pia', status: 'active', admin: false, createdAt: '', canUpload: true, areas: [], sites: [], areaAccess: 'view', dataFrom: null, dataTo: null };

const page = (loaded: { groups?: SiteGroup[] | null; labTagging?: boolean | null; failed?: string | null }) =>
  renderToStaticMarkup(
    <PeopleView
      session={{ code: 'eve' } as Session}
      signOut={() => {}}
      people={[pia]}
      groups={loaded.groups === undefined ? [{ area: 'Area 1', sites: [{ id: 'north-wash', name: 'North Wash' }] }] : loaded.groups}
      labTagging={loaded.labTagging === undefined ? false : loaded.labTagging}
      failed={loaded.failed ?? null}
      reload={async () => {}}
      onChange={() => {}}
    />,
  );
const button = (html: string, label: string) => new RegExp(`<button[^>]*>${label}</button>`).exec(html)?.[0] ?? '';

describe('People', () => {
  it('keeps Add a person shut, and Access out of reach, until the sites list and lab.json have loaded', () => {
    for (const waiting of [{ groups: null }, { labTagging: null }]) {
      const html = page(waiting);
      expect(button(html, 'Add a person')).toContain('disabled=""');
      expect(html).not.toContain('>Access<');
    }
    const html = page({});
    expect(button(html, 'Add a person')).not.toContain('disabled=""');
    expect(button(html, 'Access')).not.toContain('disabled=""');
  });

  it('shows a settings file that failed to load, with the way to reload', () => {
    const html = page({ groups: null, failed: 'The server answered with an error (500).' });
    expect(html).toContain('role="alert"');
    expect(html).toContain('The server answered with an error (500).');
    expect(html).toContain('Reload the page');
    expect(button(html, 'Add a person')).toContain('disabled=""');
  });

  it('fails as a failed load does when lab.json or the site list loads but does not parse, so the page offers a reload', async () => {
    const stored = (body: string) => ({ gate: async () => new Response(body) }) as unknown as Session;
    const reads = [
      () => readLabTagging(stored('{"labTagging":')),
      () => readLabTagging(stored('null')),
      () => readSiteGroups(stored('locationID,locationID\nx,y\n')),
    ];
    for (const read of reads) {
      const failed = reason(await read().then(() => null, (err: unknown) => err));
      expect(failed).toMatch(/^The (lab settings|site list) on the server can't be read\.$/);
      expect(page({ groups: null, failed })).toContain('Reload the page');
    }
    expect(await readLabTagging(stored('{"labTagging":true}'))).toBe(true);
    expect(await readSiteGroups(stored('locationID,locationName,deploymentGroups\nx,X,area:East\n'))).toEqual([{ area: 'East', sites: [{ id: 'x', name: 'X' }] }]);
  });
});

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@sparcd/bucket';
import { labSites } from '../src/access';
import type { Access, Person } from '../src/gate';
import { AccessDialog, People, PeopleView } from '../src/People';
import { Sites } from '../src/Sites';
import { SpeciesList } from '../src/SpeciesList';

const SITES =
  'locationID,locationName,latitude,longitude,deploymentGroups\n' +
  'north-wash,North Wash,31.5,-110.5,area:Area 1\n' +
  'east-tank,East Tank,31.3,-110.3,area:Area 1\n' +
  'south-mesa,South Mesa,31.2,-110.2,area:Area 2\n' +
  'plain-flat,Plain Flat,31.4,-110.4,\n';
const groups = labSites(SITES);

const person = (access: Partial<Person>): Person => ({
  code: 'pia', name: 'Pia', status: 'active', admin: false, createdAt: '', canUpload: true, areas: [], sites: [], areaAccess: 'tag', dataFrom: null, dataTo: null, ...access,
});

afterEach(cleanup);

/** A gate holding one settings file, and what each save put. */
function fileGate(text: string) {
  const put: string[] = [];
  const gate = async (_path: string, options?: { method?: string; body?: Uint8Array }) => {
    if (options?.method === 'PUT') {
      text = Buffer.from(options.body!).toString();
      put.push(text);
      return Response.json({});
    }
    return new Response(text, { headers: { etag: `"${put.length}"` } });
  };
  return { session: { code: 'eve', gate } as unknown as Session, put };
}

const box = (name: RegExp | string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
const kind = (name: string) => screen.getByRole('radio', { name: new RegExp(`^${name}`) }) as HTMLInputElement;
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

describe('the Access dialog', () => {
  const open = (p: Person) => {
    const onSave = vi.fn(async (_: Access) => {});
    render(<AccessDialog person={p} groups={groups} onSave={onSave} onClose={() => {}} />);
    return onSave;
  };

  it('shows the kind, and an area with some sites given as mixed and open', () => {
    open(person({ canUpload: false, sites: ['north-wash'] }));
    expect(kind('Tagger').checked).toBe(true);
    expect(screen.getByText('Tags these sites')).toBeTruthy();
    expect(box('Area 1').indeterminate).toBe(true);
    expect(box(/^North Wash/).checked).toBe(true);
    expect(box(/^East Tank/).checked).toBe(false);
    expect(screen.getByRole('button', { name: /^1 of 2 sites in Area 1/ }).getAttribute('aria-expanded')).toBe('true');
    // An area with nothing given stays shut.
    expect(screen.getByRole('button', { name: /^1 site in Area 2/ }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('checkbox', { name: /^South Mesa/ })).toBeNull();
    fireEvent.click(kind('Partner'));
    expect(screen.getByText('Sees these sites')).toBeTruthy();
    expect(screen.getByText(/^Read-only\./)).toBeTruthy();
  });

  it('gives a whole area, sites one by one, and sites with no area, then saves the kind’s record', async () => {
    const onSave = open(person({ canUpload: false, areaAccess: 'view', sites: ['north-wash'] }));
    fireEvent.click(kind('Tagger'));
    fireEvent.click(box('Area 1'));
    expect([box('Area 1').checked, box('Area 1').indeterminate]).toEqual([true, false]);
    expect(screen.getByRole('button', { name: /^Whole area, 2 sites in Area 1/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /in No area$/ }));
    fireEvent.click(box(/^Plain Flat/));
    // No area has no box of its own.
    expect(screen.queryByRole('checkbox', { name: 'No area' })).toBeNull();
    fireEvent.change(screen.getByLabelText('from'), { target: { value: '2026-11-02' } });
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0]).toEqual({ canUpload: false, areaAccess: 'tag', areas: ['Area 1'], sites: ['plain-flat'], dataFrom: '2026-11-02', dataTo: null });
  });

  it('ticking every site of an area gives them one by one, shown apart from the whole area', async () => {
    const onSave = open(person({ sites: ['north-wash'] }));
    fireEvent.click(box(/^East Tank/));
    expect([box('Area 1').checked, box('Area 1').indeterminate]).toEqual([false, true]);
    expect(screen.getByRole('button', { name: /^2 of 2 sites in Area 1/ })).toBeTruthy();
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0]).toMatchObject({ areas: [], sites: ['north-wash', 'east-tank'] });
  });

  it('unticking one site of a whole area leaves the others', async () => {
    const onSave = open(person({ areas: ['Area 1'] }));
    fireEvent.click(screen.getByRole('button', { name: /in Area 1$/ }));
    fireEvent.click(box(/^East Tank/));
    expect(box('Area 1').indeterminate).toBe(true);
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0]).toMatchObject({ canUpload: true, areaAccess: 'tag', areas: [], sites: ['north-wash'] });
  });

  it('refuses dates that run backwards', async () => {
    const onSave = open(person({}));
    fireEvent.change(screen.getByLabelText('from'), { target: { value: '2026-11-10' } });
    fireEvent.change(screen.getByLabelText('to'), { target: { value: '2026-11-02' } });
    save();
    expect(await screen.findByText('The first date is after the last one.')).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('refuses a year typed as two digits', async () => {
    const onSave = open(person({}));
    fireEvent.change(screen.getByLabelText('from'), { target: { value: '0026-11-17' } });
    save();
    expect(await screen.findByText(/^The first date isn't a full date\./)).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('shows what the site list no longer has, to clear before saving', async () => {
    const onSave = open(person({ areas: ['Area 9'], sites: ['old-spring'] }));
    const gone = screen.getByRole('list', { name: 'Not in the site list' });
    expect(within(gone).getAllByText('Not in the site list')).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('to'), { target: { value: '2026-11-02' } });
    save();
    expect(await screen.findByText("Area 9, old-spring aren't in the site list any more. Clear them to save.")).toBeTruthy();
    fireEvent.click(box(/^Area 9/));
    fireEvent.click(box(/^old-spring/));
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0]).toMatchObject({ areas: [], sites: [], dataTo: '2026-11-02' });
  });

  it('keeps a volunteer from before Taggers as a volunteer, and saving makes them tag', async () => {
    const onSave = open(person({ areas: ['Area 2'], areaAccess: 'view' }));
    expect(kind('Volunteer').checked).toBe(true);
    fireEvent.click(box('Area 1'));
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0]).toMatchObject({ canUpload: true, areaAccess: 'tag', areas: ['Area 2', 'Area 1'] });
  });
});

describe('access another admin changed since', () => {
  it('is not overwritten: the dialog says so, and saves once the latest is loaded', async () => {
    let stored = person({ sites: ['north-wash', 'south-mesa'], updatedAt: 'one' });
    const sent: (Partial<Access> & { updatedAt?: string })[] = [];
    const gate = async (path: string, options?: { body?: Uint8Array }) => {
      if (path.endsWith('sites.csv')) return new Response(SITES);
      if (path.endsWith('lab.json')) return new Response('{}');
      if (!options) return Response.json([stored]);
      const change = JSON.parse(Buffer.from(options.body!).toString());
      sent.push(change);
      if (change.updatedAt !== stored.updatedAt) return Response.json({ error: 'pia was changed by someone else' }, { status: 412 });
      stored = { ...stored, ...change, updatedAt: 'three' };
      return Response.json(stored);
    };
    render(<People session={{ code: 'eve', gate } as unknown as Session} signOut={() => {}} onChange={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Access' }));
    stored = { ...stored, sites: ['south-mesa'], updatedAt: 'two' };
    fireEvent.click(kind('Tagger'));
    save();
    expect(await screen.findByText(/^Someone else saved changes to Pia since you opened this page/)).toBeTruthy();
    expect(stored.sites).toEqual(['south-mesa']);

    fireEvent.click(screen.getByRole('button', { name: 'Load the latest' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Access' }));
    fireEvent.click(kind('Tagger'));
    save();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent.map((s) => s.updatedAt)).toEqual(['one', 'two']);
    expect(stored).toMatchObject({ canUpload: false, areaAccess: 'tag', sites: ['south-mesa'] });
  });
});

describe('Add a person', () => {
  it('shows the sites for every kind, and adds a Tagger with what was picked', async () => {
    const sent: unknown[] = [];
    const gate = vi.fn(async (_path: string, options?: { body?: Uint8Array }) => {
      sent.push(JSON.parse(Buffer.from(options!.body!).toString()));
      return Response.json({ password: 'maple-river-stone-cloud' });
    });
    render(
      <PeopleView session={{ code: 'eve', gate } as unknown as Session} signOut={() => {}} people={[]} groups={groups} labTagging={false} failed={null} reload={async () => {}} onChange={() => {}} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add a person' }));
    for (const [k, label] of [['Volunteer', 'Also sees and tags these sites'], ['Tagger', 'Tags these sites'], ['Partner', 'Sees these sites']]) {
      fireEvent.click(kind(k));
      expect(screen.getByText(label)).toBeTruthy();
    }
    fireEvent.click(kind('Tagger'));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Tia' } });
    fireEvent.change(screen.getByLabelText('Login name'), { target: { value: 'tia' } });
    fireEvent.click(screen.getByRole('button', { name: /in Area 2$/ }));
    fireEvent.click(box(/^South Mesa/));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByTestId('password')).toBeTruthy();
    expect(sent).toEqual([{ code: 'tia', name: 'Tia', canUpload: false, areaAccess: 'tag', areas: [], sites: ['south-mesa'], dataFrom: null, dataTo: null }]);
  });
});

describe('a site’s area', () => {
  const addSite = async (name: string) => {
    fireEvent.click(await screen.findByRole('button', { name: 'Add a site' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
    fireEvent.change(screen.getByLabelText('Latitude'), { target: { value: '31.1' } });
    fireEvent.change(screen.getByLabelText('Longitude'), { target: { value: '-110.1' } });
  };
  const area = () => screen.getByLabelText('Range or area') as HTMLSelectElement;

  it('is picked from the lab’s areas, or none', async () => {
    const { session, put } = fileGate(SITES);
    render(<Sites session={session} />);
    await addSite('Cave Creek');
    expect([...area().options].map((o) => o.text)).toEqual(['No area', 'Area 1', 'Area 2', 'New area…']);
    expect(area().value).toBe('');
    fireEvent.change(area(), { target: { value: 'Area 2' } });
    save();
    await waitFor(() => expect(put).toHaveLength(1));
    expect(put[0]).toContain('cave-creek,Cave Creek,31.1,-110.1,area:Area 2\n');
  });

  it('may be a new one, which is the area already on the list when it differs only in case or spaces', async () => {
    const { session, put } = fileGate(SITES);
    render(<Sites session={session} />);
    await addSite('Cave Creek');
    fireEvent.change(area(), { target: { value: '|' } });
    save();
    expect(await screen.findByText('Give the new area a name.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('New area'), { target: { value: ' area1 ' } });
    expect(screen.getByText('Saved as Area 1, the area already on the list.')).toBeTruthy();
    save();
    await waitFor(() => expect(put).toHaveLength(1));
    expect(put[0]).toContain('cave-creek,Cave Creek,31.1,-110.1,area:Area 1\n');
  });

  it('keeps a new name as typed, trimmed', async () => {
    const { session, put } = fileGate(SITES);
    render(<Sites session={session} />);
    await addSite('Cave Creek');
    fireEvent.change(area(), { target: { value: '|' } });
    fireEvent.change(screen.getByLabelText('New area'), { target: { value: ' West Range ' } });
    save();
    await waitFor(() => expect(put).toHaveLength(1));
    expect(put[0]).toContain('cave-creek,Cave Creek,31.1,-110.1,area:West Range\n');
  });

  it('starts as the site’s own when editing', async () => {
    const { session } = fileGate(SITES);
    render(<Sites session={session} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit South Mesa' }));
    expect(area().value).toBe('Area 2');
  });
});

describe('a species’ key', () => {
  it('is Shift with its button, or the letter typed, and one takes the other’s place', async () => {
    const { session, put } = fileGate(JSON.stringify([{ name: 'Ghost', scientificName: 'Casper', keyBinding: 'G', observationType: 'blank' }]));
    render(<SpeciesList session={session} />);
    const edit = async () => fireEvent.click(await screen.findByRole('button', { name: 'Edit Ghost' }));
    const letter = () => screen.getByLabelText('Key') as HTMLInputElement;
    const shift = () => screen.getByRole('button', { name: 'Shift' });
    await edit();
    expect([letter().value, shift().getAttribute('aria-pressed')]).toEqual(['G', 'false']);
    fireEvent.click(shift());
    expect([letter().value, shift().getAttribute('aria-pressed')]).toEqual(['', 'true']);
    save();
    await waitFor(() => expect(put).toHaveLength(1));
    expect(JSON.parse(put[0])[0].keyBinding).toBe('Shift');
    expect(await screen.findByTitle('Key Shift')).toBeTruthy();

    await edit();
    expect(shift().getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(letter(), { target: { value: 'h' } });
    expect([letter().value, shift().getAttribute('aria-pressed')]).toEqual(['h', 'false']);
    save();
    await waitFor(() => expect(put).toHaveLength(2));
    expect(JSON.parse(put[1])[0].keyBinding).toBe('h');
  });
});

describe('an archived species', () => {
  const LIST = JSON.stringify([
    { name: 'Bobcat', scientificName: 'Lynx rufus', keyBinding: 'L' },
    { name: 'Puma', scientificName: 'Puma concolor', keyBinding: null },
  ]);
  const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
  const archivedList = () => within(screen.getByRole('region', { name: 'Archived species' }));

  it('leaves the list people tag from, keeps its name, and can come back or be removed', async () => {
    const { session, put } = fileGate(LIST);
    render(<SpeciesList session={session} />);
    await click('Archive Bobcat');
    expect(screen.getByRole('dialog').textContent).toContain('Its key, L, becomes free.');
    await click('Archive');
    await waitFor(() => expect(put).toHaveLength(1));
    expect(JSON.parse(put[0])[0]).toEqual({ name: 'Bobcat', scientificName: 'Lynx rufus', keyBinding: null, expired: true });
    expect(await screen.findByText('1 on the list people tag from. 1 archived.')).toBeTruthy();
    expect(archivedList().getByText('Bobcat')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove Puma' })).toBeNull();

    await click('Bring back Bobcat');
    await click('Bring back');
    await waitFor(() => expect(put).toHaveLength(2));
    expect(JSON.parse(put[1])[0]).toEqual({ name: 'Bobcat', scientificName: 'Lynx rufus', keyBinding: null });

    await click('Archive Puma');
    await click('Archive');
    await click('Remove Puma');
    expect(screen.getByRole('dialog').textContent).toContain('show it only as Puma concolor');
    await click('Remove');
    await waitFor(() => expect(put).toHaveLength(4));
    expect(JSON.parse(put[3]).map((s: { name: string }) => s.name)).toEqual(['Bobcat']);
  });

  it('is never the blank entry', async () => {
    const { session } = fileGate(JSON.stringify([
      { name: 'Bobcat', scientificName: 'Lynx rufus', keyBinding: 'L' },
      { name: 'Nothing in the photo', scientificName: '', keyBinding: null, observationType: 'blank' },
    ]));
    render(<SpeciesList session={session} />);
    expect(await screen.findByRole('button', { name: 'Archive Bobcat' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Archive Nothing in the photo' })).toBeNull();
  });

  it('keeps its scientific name once it is on the list', async () => {
    const { session } = fileGate(LIST);
    render(<SpeciesList session={session} />);
    await click('Edit Bobcat');
    expect((screen.getByLabelText('Scientific name') as HTMLInputElement).readOnly).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await click('Add a species');
    expect((screen.getByLabelText('Scientific name') as HTMLInputElement).readOnly).toBe(false);
  });
});

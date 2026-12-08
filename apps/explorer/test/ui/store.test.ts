import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@sparcd/bucket';
import { applyFilters, onlyLocations, onlySpecies, type LoadedPerson } from '../../src/data';
import { nothingTicked } from '../../src/lib/filterLabels';
import { DEFAULT_SORTING, useStore } from '../../src/store';
import { deployment, fileNames, media, observation, person, species } from '../support/fixtures';

vi.hoisted(() => {
  const data = new Map<string, string>();
  Object.assign(globalThis, {
    localStorage: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, String(v)),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear(),
    },
  });
});

const session = (code: string) => ({ code, name: code }) as Session;
const lab = { title: 'Example Wildlife Lab', timeZone: 'America/Phoenix', shareLicenses: [] };
const NAMES = [species('Bobcat', 'Lynx rufus'), species('Coyote', 'Canis latrans'), species('Deer', 'Odocoileus hemionus')];

const loaded = (name: string, code: string, site: string): LoadedPerson =>
  person(name, code)
    .upload('u1', {
      deployments: [deployment(site, 'Ridge', 12.5, -100.25)],
      media: [media('u1', 'a.jpg', site, '2024-01-01T10:00:00')],
      observations: [observation('u1', 'a.jpg', site, '', { common: 'Bobcat', scientific: 'Lynx rufus' })],
    })
    .build();
const alpha = loaded('Alpha', 'aaa', 'AA01');
const bravo = loaded('Bravo', 'bbb', 'BB01');
const charlie = loaded('Charlie', 'ccc', 'CC01');

const read = (people: LoadedPerson[], failed: string[] = [], list = NAMES) => ({ settings: { lab, species: list }, people, failed });
const open = (...people: LoadedPerson[]) => useStore.getState().applyRead(read(people));

beforeEach(() => {
  localStorage.clear();
  useStore.getState().setSession(session('alice'));
});

describe('a read', () => {
  it('shows everyone who has uploads, and names who could not be read', () => {
    const empty = person('Empty', 'eee').build();
    useStore.getState().applyRead(read([alpha, empty, bravo], ['Cleo']));
    const s = useStore.getState();
    expect(s.model!.people.map((p) => p.name)).toEqual(['Alpha', 'Bravo']);
    expect([s.failed, s.checking]).toEqual([['Cleo'], false]);
  });

  it('drops someone who can no longer be read', () => {
    open(alpha, bravo);
    useStore.getState().applyRead(read([alpha], ['Bravo']));
    const s = useStore.getState();
    expect([s.loaded.map((p) => p.name), s.model!.people.map((p) => p.name), s.failed]).toEqual([['Alpha'], ['Alpha'], ['Bravo']]);
  });

  it('renames a species the lab renamed', () => {
    open(alpha);
    useStore.getState().applyRead(read([alpha], [], [species('Bobcat (renamed)', 'Lynx rufus')]));
    expect(useStore.getState().model!.species[0].name).toBe('Bobcat (renamed)');
  });

  it("keeps the model when a read brings nothing new, the same rows again or helpers' tags made again", () => {
    open(alpha, bravo);
    const before = useStore.getState().model;
    const again = (p: LoadedPerson): LoadedPerson => ({ ...p, rows: { ...p.rows, observations: p.rows.observations.map((o) => ({ ...o })) } });
    useStore.getState().applyRead(read([again(alpha), bravo], ['Cleo']));
    expect(useStore.getState().model).toBe(before);
    expect(useStore.getState().failed).toEqual(['Cleo']);
    const retagged = { ...alpha, rows: { ...alpha.rows, observations: alpha.rows.observations.map((o) => ({ ...o, count: '2' })) } };
    useStore.getState().applyRead(read([retagged, bravo]));
    expect(useStore.getState().model).not.toBe(before);
  });

  it('keeps the model and the map highlight when no old data is let go', () => {
    open(alpha, bravo);
    const before = useStore.getState().model;
    useStore.getState().setHighlight([0]);
    useStore.getState().setOld(null);
    expect(useStore.getState().model).toBe(before);
    expect(useStore.getState().highlight).toEqual([0]);
  });

  it('carries the filters, and keeps "only these" when a new person brings more', () => {
    open(alpha, bravo);
    const two = useStore.getState().model!;
    useStore.getState().setFilters((f) => ({ ...f, locations: onlyLocations(two, ['id:AA01']), area: [two.sites[0].key, 'gone|ZZ99||'] }));
    open(alpha, bravo, charlie);
    const { model, filters } = useStore.getState();
    expect(filters.locations.hidden.map((k) => model!.sites.find((s) => s.key === k)!.locationId).sort()).toEqual(['BB01', 'CC01']);
    expect(filters.area).toEqual([two.sites[0].key]);
  });

  it('leaves nothing for the next person to sign in', () => {
    open(alpha);
    useStore.getState().setFilters((f) => ({ ...f, years: [2024] }));
    const before = useStore.getState().generation;
    useStore.getState().setSession(session('bob'));
    const s = useStore.getState();
    expect([s.model, s.loaded, s.filters.years]).toEqual([null, [], []]);
    expect(s.generation).toBeGreaterThan(before);
  });

  it('never stores filters', () => {
    const written: string[] = [];
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => void written.push(`${k}=${v}`));
    open(alpha, bravo);
    useStore.getState().setFilters((f) => ({ ...f, years: [2024] }));
    useStore.getState().resetFilters();
    useStore.getState().undoReset();
    setItem.mockRestore();
    expect(written.join('\n')).not.toMatch(/"hidden"|"years"/);
  });
});

describe('Reset and the Photos tag switch', () => {
  it('clears the switch with nothing else on, and Undo puts it back', () => {
    open(alpha);
    useStore.getState().setPhotoTag('tagged');
    useStore.getState().resetFilters();
    expect(useStore.getState().filters.photoTag).toBe('all');
    expect(useStore.getState().resetUndo).not.toBeNull();
    useStore.getState().undoReset();
    expect(useStore.getState().filters.photoTag).toBe('tagged');
  });

  it('lets Undo go when the switch changes after a Reset, as any filter change does', () => {
    open(alpha);
    useStore.getState().setPhotoTag('tagged');
    useStore.getState().resetFilters();
    useStore.getState().setPhotoTag('untagged');
    expect(useStore.getState().resetUndo).toBeNull();
  });
});

describe('Undo', () => {
  const herd = (coyote: boolean): LoadedPerson => {
    const c = person('Herd', 'hhh').upload('u1', {
      deployments: [deployment('HH01', 'Ridge', 12.5, -100.25)],
      media: [media('u1', 'a.jpg', 'HH01', '2024-01-01T10:00:00'), media('u1', 'b.jpg', 'HH01', '2024-01-02T10:00:00')],
      observations: [
        observation('u1', 'a.jpg', 'HH01', '', { common: 'Bobcat', scientific: 'Lynx rufus' }),
        observation('u1', 'b.jpg', 'HH01', '', { common: 'Deer', scientific: 'Odocoileus hemionus' }),
      ],
    });
    if (coyote) {
      c.upload('u2', {
        deployments: [deployment('HH01', 'Ridge', 12.5, -100.25)],
        media: [media('u2', 'c.jpg', 'HH01', '2024-02-01T10:00:00')],
        observations: [observation('u2', 'c.jpg', 'HH01', '', { common: 'Coyote', scientific: 'Canis latrans' })],
      });
    }
    return c.build();
  };

  it('puts back "only Bobcat" after a refresh adds a species, which stays out', () => {
    const s = useStore.getState();
    open(herd(false));
    s.setFilters((f) => ({ ...f, species: onlySpecies(useStore.getState().model!, ['Lynx rufus']) }));
    s.resetFilters();
    open(herd(true));
    useStore.getState().undoReset();
    const { model, filters } = useStore.getState();
    expect(fileNames(model!, applyFilters(model!, filters).photos)).toEqual(['a.jpg']);
  });

  it('puts back a list left with nothing ticked, which closing it had filled again', () => {
    const s = useStore.getState();
    open(herd(false));
    s.setFilters((f) => ({ ...f, species: onlySpecies(useStore.getState().model!, []) }));
    const empty = useStore.getState().filters;
    s.clearFilter('species', 'No species were picked, so all are shown again');
    expect(useStore.getState().filters.species).toEqual({ hidden: [], hideUntagged: false });
    expect(useStore.getState().toast?.message).toBe('No species were picked, so all are shown again');
    useStore.getState().toast!.undo!();
    expect(useStore.getState().filters).toEqual(empty);
  });
});

describe('Undo after the Species list closes with only "Untagged photos" unticked', () => {
  it('shows everything again, then puts back exactly what was there', () => {
    const bare = person('Bare', 'bbb')
      .upload('u1', {
        deployments: [deployment('BB01', 'Wash', 13.5, -100.25)],
        media: [media('u1', 'a.jpg', 'BB01', '2024-01-01T10:00:00')],
      })
      .build();
    const s = useStore.getState();
    open(bare);
    s.setFilters((f) => ({ ...f, years: [2024], species: { hidden: [], hideUntagged: true } }));
    const before = useStore.getState().filters;
    const { model, filters } = useStore.getState();
    expect(nothingTicked(model!, filters, 'species')).toBe(true);

    useStore.getState().clearFilter('species', 'No species were picked, so all are shown again');
    expect(useStore.getState().filters).toEqual({ ...before, species: { hidden: [], hideUntagged: false } });
    useStore.getState().toast!.undo!();
    expect(useStore.getState().filters).toEqual(before);
  });
});

describe('Back, after a row or data-check action', () => {
  const showPhotosOf = (id: string, scroll: number) =>
    useStore.getState().drillDown(
      `Showing photos from ${id}`,
      (s) => ({
        ...s,
        filters: { ...s.filters, locations: onlyLocations(useStore.getState().model!, [`id:${id}`]), photoTag: 'all' },
        view: 'photos',
      }),
      scroll,
    );

  beforeEach(() => {
    open(alpha, bravo);
    useStore.getState().setView('locations');
    useStore.getState().setFilters((f) => ({ ...f, species: onlySpecies(useStore.getState().model!, ['Lynx rufus']) }));
  });

  it('goes back to the view, the exact filters and the scroll it came from', () => {
    const before = useStore.getState().filters;
    showPhotosOf('AA01', 420);
    expect(useStore.getState().view).toBe('photos');
    expect(useStore.getState().back).toMatchObject({ view: 'locations', filters: before, scroll: 420 });
    useStore.getState().goBack();
    const s = useStore.getState();
    expect([s.view, s.filters, s.back]).toEqual(['locations', before, null]);
  });

  it('is one level: a new drill-down replaces it', () => {
    showPhotosOf('AA01', 420);
    useStore.getState().setView('species');
    showPhotosOf('BB01', 90);
    expect(useStore.getState().back).toMatchObject({ view: 'species', scroll: 90 });
  });

  it('goes once the filter bar or Reset is used, and stays through the Tagged switch', () => {
    showPhotosOf('AA01', 0);
    useStore.getState().setPhotoTag('tagged');
    expect(useStore.getState().back).not.toBeNull();
    useStore.getState().setFilters((f) => ({ ...f, years: [2024] }));
    expect(useStore.getState().back).toBeNull();
    showPhotosOf('AA01', 0);
    useStore.getState().clearFilter('species');
    expect(useStore.getState().back).toBeNull();
    showPhotosOf('AA01', 0);
    useStore.getState().resetFilters();
    expect(useStore.getState().back).toBeNull();
  });

  it("goes with the drill-down's own Undo, which puts back the same place", () => {
    const before = useStore.getState().filters;
    showPhotosOf('AA01', 0);
    useStore.getState().toast!.undo!();
    const s = useStore.getState();
    expect([s.view, s.filters, s.back]).toEqual(['locations', before, null]);
  });

});

describe('table sorts', () => {
  it('are kept per table in the store, where the downloads and the report read them', () => {
    open(alpha);
    useStore.getState().setSorting('photos', [{ id: 'time', desc: false }]);
    useStore.getState().setSorting('locations', [{ id: 'photos', desc: true }]);
    expect(useStore.getState().sorting).toEqual({
      locations: [{ id: 'photos', desc: true }],
      species: DEFAULT_SORTING.species,
      photos: [{ id: 'time', desc: false }],
    });
  });

  it('go back to the defaults for another account', () => {
    useStore.getState().setSorting('photos', [{ id: 'time', desc: false }]);
    useStore.getState().setSession(session('bob'));
    expect(useStore.getState().sorting).toBe(DEFAULT_SORTING);
  });
});

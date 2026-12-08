import { create } from 'zustand';
import type { Session } from '@sparcd/bucket';
import {
  DEFAULT_INTERVAL,
  DEFAULT_PRECISION,
  NO_FILTERS,
  buildModel,
  canReset,
  carryFilters,
  clearFilter,
  resetFilters,
  sameRead,
  type FilterDimension,
  type FilterState,
  type LabRead,
  type LabSettings,
  type LoadedPerson,
  type Model,
} from '@/data';
import type { Display } from '@/lib/format';
import { BASEMAPS, DEFAULT_BASEMAP } from '@/lib/basemaps';
import { readStored, writeStored } from '@/lib/storage';
import { withOld, type OldData } from '@/old/combine';

export type View = 'locations' | 'species' | 'photos' | 'charts';
export type TableView = Exclude<View, 'charts'>;
/** A table's sort: its column and direction, as the table's header sets it. */
export type Sorting = { id: string; desc: boolean }[];
export type MapMode = 'hexes' | 'sites';
export type PhotoLayout = 'grid' | 'list';

type Toast = { id: number; message: string; undo?: () => void };

/** Reset sits in the sidebar, and beside the Filters button while the sidebar is hidden. */
export type ResetSlot = 'side' | 'top';

/** Everything a reset or a data-check shortcut can change, so Undo can put it back. */
type Snapshot = { filters: FilterState; separate: boolean; view: View };

/** Where a row or data-check action came from, for Back: the view, filters and page scroll, and the model they were for. */
export type Back = Snapshot & { scroll: number; model: Model | null };

type State = {
  session: Session | null;
  /** Bumped by every read and sign-in change: only the latest read may land. */
  generation: number;
  settings: LabSettings | null;
  /** The Next packages the last read brought. */
  loaded: LoadedPerson[];
  /** What was read from the old SPARC'd storage, until its sign-out. */
  old: OldData | null;
  /** What the model counts: `loaded` and `old`, each photo in both once. */
  counted: LoadedPerson[];
  model: Model | null;
  /** A read is under way. */
  checking: boolean;
  progress: { done: number; total: number } | null;
  checkedAt: number | null;
  checkError: string | null;
  /** Names of the people whose packages the last read couldn't read. */
  failed: string[];
  filters: FilterState;
  /** "Show each location ID separately", in Data checks. */
  separate: boolean;
  /** The detection interval in minutes; remembered in this browser. */
  interval: number;
  view: View;
  photoLayout: PhotoLayout;
  /** Each table's sort, which its downloads and the report follow too. */
  sorting: Record<TableView, Sorting>;
  display: Display;
  toast: Toast | null;
  mapMode: MapMode;
  /** The map's basemap, which the report's map follows; remembered in this browser. */
  basemap: string;
  /** Sites of the Locations row under the pointer or focus, lit on the map. */
  highlight: number[] | null;
  /** Set by a row or data-check action; a filter change or Reset lets it go. */
  back: Back | null;
  /** The filter sidebar shows (wide screens); remembered in this browser. */
  side: boolean;
  /** The phone Filters sheet is open. */
  sheet: boolean;
  /** The report sheet is open. Either Report button opens it, so a resize that swaps them keeps it. */
  report: boolean;
  /** For about 8 s after Reset: what Undo puts back, and which Reset slot was pressed. */
  resetUndo: (Back & { from: ResetSlot }) | null;

  /** Someone signed in, or out: nothing of the last person's stays. */
  setSession: (session: Session | null) => void;
  beginRead: () => number;
  /** Show what a read brought. */
  applyRead: (read: LabRead) => void;
  /** Count old SPARC'd data alongside, or stop (null). */
  setOld: (old: OldData | null) => void;
  setInterval: (minutes: number) => void;
  setFilters: (change: (f: FilterState) => FilterState) => void;
  /** A filter button's ×, and the other clears of one dimension. With `undo`, says so in a toast whose Undo puts the filter back. */
  clearFilter: (dim: FilterDimension, undo?: string) => void;
  /** The Tagged switch over the photos, which keeps Back: it looks at what a drill-down showed. */
  setPhotoTag: (photoTag: FilterState['photoTag']) => void;
  /** Apply a change to filters and view state with an Undo toast. */
  withUndo: (message: string, change: (s: Snapshot) => Snapshot) => void;
  /** A row or data-check action: `withUndo`, and Back to where it came from, `scroll` included. One level; a new one replaces it. */
  drillDown: (message: string, change: (s: Snapshot) => Snapshot, scroll: number) => void;
  /** Back to where the last drill-down came from. */
  goBack: () => void;
  /** Clear every filter and the tag switch; Undo takes the pressed slot's place for about 8 s. */
  resetFilters: (from?: ResetSlot) => void;
  undoReset: () => void;
  setSide: (side: boolean) => void;
  setSheet: (open: boolean) => void;
  setReport: (open: boolean) => void;
  setSeparate: (separate: boolean) => void;
  setView: (view: View) => void;
  setPhotoLayout: (layout: PhotoLayout) => void;
  setSorting: (view: TableView, sorting: Sorting) => void;
  setDisplay: (display: Partial<Display>) => void;
  setMapMode: (mode: MapMode) => void;
  setBasemap: (id: string) => void;
  setHighlight: (sites: number[] | null) => void;
  showToast: (message: string, undo?: () => void) => void;
  hideToast: () => void;
};

const DISPLAY_KEY = 'sparcd-next-explorer-display';
const SIDE_KEY = 'sparcd-next-explorer-sidebar';
/** How long Undo stays in Reset's place. */
export const RESET_UNDO_MS = 8000;
let resetTimer: ReturnType<typeof setTimeout> | undefined;
const LAYOUT_KEY = 'sparcd-next-explorer-photo-layout';
const BASEMAP_KEY = 'sparcd-next-explorer-basemap';
const INTERVAL_KEY = 'sparcd-next-explorer-interval';
const isMinutes = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

export const DEFAULT_SORTING: Record<TableView, Sorting> = {
  locations: [{ id: 'id', desc: false }],
  species: [{ id: 'dets', desc: true }],
  photos: [{ id: 'time', desc: true }],
};

const DEFAULT_DISPLAY: Display = { coords: 'latlon', precision: DEFAULT_PRECISION };
const isDisplay = (v: unknown): v is Display => {
  const d = v as Display;
  return (
    typeof d === 'object' &&
    d !== null &&
    (d.coords === 'latlon' || d.coords === 'utm') &&
    (d.precision?.method === 'round' || d.precision?.method === 'truncate') &&
    (d.precision.digits === null || (Number.isInteger(d.precision.digits) && d.precision.digits >= 0 && d.precision.digits <= 5))
  );
};

let toastId = 0;

/** The model again from what was read, filters carried over. */
function rebuild() {
  const { model: before, filters, separate, loaded, old, settings } = useStore.getState();
  const { counted, species, old: counts } = withOld(loaded, old, settings!.species);
  const model = buildModel(counted, species, counts);
  useStore.setState({
    counted,
    model,
    filters: before ? carryFilters(before, model, filters, { separate }).state : filters,
    highlight: null,
  });
}

export const useStore = create<State>((set, get) => ({
  session: null,
  generation: 0,
  settings: null,
  loaded: [],
  old: null,
  counted: [],
  model: null,
  checking: false,
  progress: null,
  checkedAt: null,
  checkError: null,
  failed: [],
  filters: NO_FILTERS,
  separate: false,
  interval: readStored(INTERVAL_KEY, DEFAULT_INTERVAL, isMinutes),
  view: 'locations',
  photoLayout: readStored<PhotoLayout>(LAYOUT_KEY, 'grid', (v): v is PhotoLayout => v === 'grid' || v === 'list'),
  sorting: DEFAULT_SORTING,
  display: readStored(DISPLAY_KEY, DEFAULT_DISPLAY, isDisplay),
  toast: null,
  mapMode: 'hexes',
  basemap: readStored(BASEMAP_KEY, DEFAULT_BASEMAP, (v): v is string => typeof v === 'string' && BASEMAPS.some((b) => b.id === v)),
  highlight: null,
  back: null,
  side: readStored(SIDE_KEY, true, (v): v is boolean => typeof v === 'boolean'),
  sheet: false,
  report: false,
  resetUndo: null,

  setSession: (session) =>
    set({
      session,
      generation: get().generation + 1,
      settings: null,
      loaded: [],
      old: null,
      counted: [],
      model: null,
      checking: false,
      progress: null,
      checkedAt: null,
      checkError: null,
      failed: [],
      filters: NO_FILTERS,
      separate: false,
      view: 'locations',
      sorting: DEFAULT_SORTING,
      highlight: null,
      toast: null,
      back: null,
      resetUndo: null,
      report: false,
    }),

  beginRead: () => {
    const generation = get().generation + 1;
    set({ generation, checking: true, progress: null, checkError: null });
    return generation;
  },

  // Filters carry over, so a new species or location doesn't slip into a
  // filter that showed only a few.
  applyRead: ({ settings, people, failed }) => {
    const loaded = people.filter((p) => p.rows.deployments.length);
    const done = { failed, checking: false, checkedAt: Date.now() };
    // Coming back to the tab usually finds nothing new; building the model again would freeze the page for nothing.
    if (get().model && sameRead(get().settings, get().loaded, { settings, people: loaded })) return set(done);
    set({ settings, loaded, ...done });
    rebuild();
  },
  setOld: (old) => {
    if (!old && !get().old) return;
    set({ old });
    if (get().settings) rebuild();
  },
  setInterval: (interval) => {
    writeStored(INTERVAL_KEY, interval);
    set({ interval });
  },

  setFilters: (change) => set({ filters: change(get().filters), back: null, resetUndo: null }),
  clearFilter: (dim, undo) => {
    if (!undo) return set({ filters: clearFilter(get().filters, dim), back: null, resetUndo: null });
    set({ back: null });
    get().withUndo(undo, (s) => ({ ...s, filters: clearFilter(s.filters, dim) }));
  },
  setPhotoTag: (photoTag) => set({ filters: { ...get().filters, photoTag }, resetUndo: null }),

  withUndo: (message, change) => {
    const { filters, separate, view, model: made } = get();
    const before: Snapshot = { filters, separate, view };
    const after = change(before);
    get().setView(after.view);
    set({ filters: after.filters, separate: after.separate, resetUndo: null });
    get().showToast(message, () => {
      // A refresh since may have added items: the filters go back as their buttons named them.
      const now = get().model;
      const restored =
        made && now && now !== made ? carryFilters(made, now, before.filters, { separate: before.separate, strict: true }).state : before.filters;
      get().setView(before.view);
      set({ filters: restored, separate: before.separate, back: null });
      get().showToast('Filters restored');
    });
  },

  drillDown: (message, change, scroll) => {
    const { filters, separate, view, model: made } = get();
    get().withUndo(message, change);
    set({ back: { filters, separate, view, scroll, model: made } });
  },

  goBack: () => {
    const { back, model: now } = get();
    if (!back) return;
    // A refresh since may have added items: the filters go back as their buttons named them.
    const filters =
      back.model && now && now !== back.model
        ? carryFilters(back.model, now, back.filters, { separate: back.separate, strict: true }).state
        : back.filters;
    get().setView(back.view);
    set({ filters, separate: back.separate, back: null, toast: null });
  },

  resetFilters: (from = 'side') => {
    const { filters, separate, view, model: made } = get();
    if (!canReset(filters)) return;
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => set({ resetUndo: null }), RESET_UNDO_MS);
    set({
      filters: resetFilters(filters).state,
      back: null,
      toast: null,
      resetUndo: { filters, separate, view, scroll: 0, model: made, from },
    });
  },
  undoReset: () => {
    const { resetUndo: before, model: now } = get();
    if (!before) return;
    clearTimeout(resetTimer);
    // A refresh since may have added items: the filters go back as their sections named them.
    const filters =
      before.model && now && now !== before.model
        ? carryFilters(before.model, now, before.filters, { separate: before.separate, strict: true }).state
        : before.filters;
    set({ filters, separate: before.separate, resetUndo: null });
    get().showToast('Filters restored');
  },
  setSide: (side) => {
    writeStored(SIDE_KEY, side);
    set({ side });
  },
  setSheet: (sheet) => set({ sheet }),
  setReport: (report) => set({ report }),

  setSeparate: (separate) => set({ separate }),
  setView: (view) => set({ view }),
  setPhotoLayout: (photoLayout) => {
    writeStored(LAYOUT_KEY, photoLayout);
    set({ photoLayout });
  },
  setSorting: (view, sorting) => set({ sorting: { ...get().sorting, [view]: sorting } }),
  setDisplay: (patch) => {
    const display = { ...get().display, ...patch };
    writeStored(DISPLAY_KEY, display);
    set({ display });
  },

  setMapMode: (mapMode) => set({ mapMode }),
  setBasemap: (basemap) => {
    writeStored(BASEMAP_KEY, basemap);
    set({ basemap });
  },
  setHighlight: (highlight) => set({ highlight }),
  showToast: (message, undo) => set({ toast: { id: ++toastId, message, undo } }),
  hideToast: () => set({ toast: null }),
}));

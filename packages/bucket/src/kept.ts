/** The Explorer's copy of the lists it has read, on this computer while a kept sign-in lasts (GATE.md, What a browser keeps). */
export const KEPT_LISTS = 'sparcd-next-explorer-lists';

/** Nothing of the lists outlives the sign-in they were read with. An open copy closes when it hears of this, so the delete goes through. */
export function forgetLists(): void {
  try {
    indexedDB.deleteDatabase(KEPT_LISTS);
  } catch {}
}

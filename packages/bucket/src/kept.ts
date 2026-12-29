/** The Explorer's copy of the lists it has read, on this computer while a kept sign-in lasts (GATE.md, What a browser keeps). */
export const KEPT_LISTS = 'sparcd-next-explorer-lists';

/** Nothing of the lists outlives the sign-in they were read with. An open copy closes when it hears of this, so the delete goes through. */
export function forgetLists(): void {
  try {
    indexedDB.deleteDatabase(KEPT_LISTS);
  } catch {}
}

/** The Explorer's old SPARC'd login, in a tab's sessionStorage, and what it keeps of that storage on this computer. */
export const OLD_LOGIN_KEY = 'sparcd-next.old-sparcd';
export const OLD_KEPT = 'sparcd-explorer-old-sparcd';

/** Takes the old login out of this tab. */
export function forgetOldLogin(): void {
  try {
    sessionStorage.removeItem(OLD_LOGIN_KEY);
  } catch {}
}

/** Nothing read with the old login outlives the sign-in it was used under. Emptied, not deleted: a delete would wait for every open Explorer. */
export function forgetOldKept(): void {
  try {
    const open = indexedDB.open(OLD_KEPT);
    // There is none, so none is made.
    open.onupgradeneeded = () => open.transaction!.abort();
    open.onsuccess = () => {
      const db = open.result;
      const names = Array.from(db.objectStoreNames);
      if (names.length) {
        const tx = db.transaction(names, 'readwrite');
        for (const name of names) tx.objectStore(name).clear();
      }
      db.close();
    };
  } catch {}
}

// What was read last time, so the Explorer opens at once and checks for new
// uploads after. A row is keyed by login and bucket, so another login on this
// device never sees it.

import Dexie, { type Table } from 'dexie';
import type { LoadedPerson } from './people';

type CachedPerson = LoadedPerson & { login: string };

export class ExplorerDb extends Dexie {
  people!: Table<CachedPerson, [string, string]>;

  constructor(name = 'sparcd-next-explorer') {
    super(name);
    this.version(1).stores({ people: '[login+bucket], login' });
  }

  async cached(login: string): Promise<Map<string, LoadedPerson>> {
    const rows = await this.people.where('login').equals(login).toArray();
    return new Map(rows.map(({ login: _login, ...person }) => [person.bucket, person]));
  }

  /** Keep `people` as all this login has: anyone it may no longer read goes. */
  async keep(login: string, people: LoadedPerson[]): Promise<void> {
    await this.transaction('rw', this.people, async () => {
      await this.people.where('login').equals(login).delete();
      await this.people.bulkPut(people.map((p) => ({ ...p, login })));
    });
  }
}

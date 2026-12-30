// From files to the model. Rows are parsed once per download and never changed.

import {
  helperObservations,
  parseLab,
  parseSpecies,
  parseTable,
  readRemovals,
  removedUploads,
  withoutRemoved,
  type PackageRows,
  type Reads,
  type Species,
  type Table,
} from '@sparcd/bucket';
import { buildModel, type Model } from '@/data/model';
import { countedRows, type LabSettings, type LoadedPerson } from '@/data/people';
import { labAreas } from '@/data/areas';
import { withOld, type OldData } from '@/old/combine';
import type { File, Lists, Package } from './lists';

export type Built = { settings: LabSettings; model: Model; counted: LoadedPerson[]; /** Names of the people whose files couldn't be read or made sense of. */ failed: string[] };

const parsed = new WeakMap<File, object[]>();

function rowsOf<T extends Table>({ files }: Package, table: T): PackageRows[T] {
  const file = files.get(`${table}.csv`);
  if (!file) return [] as unknown as PackageRows[T];
  let rows = parsed.get(file);
  if (!rows) parsed.set(file, (rows = parseTable(table, file.text)));
  return rows as PackageRows[T];
}

/** The package's files as a bucket to read. */
function readsOf({ bucket, files }: Package): Reads {
  const text = (key: string) => files.get(key)?.text ?? null;
  return {
    name: bucket,
    getText: async (key) => text(key),
    getCached: async (key, parse) => (files.has(key) ? parse(text(key)!) : null),
    listKeys: async (prefix) => [...files.keys()].filter((key) => key.startsWith(prefix)).sort(),
  };
}

async function count(person: Package, species: Species[], reader: string): Promise<LoadedPerson> {
  const { code, name, bucket, seesAll } = person;
  const reads = readsOf(person);
  // Only those who see a whole package read removals.json; the gate leaves removed uploads out of what others get.
  const rows = withoutRemoved(
    { deployments: rowsOf(person, 'deployments'), media: rowsOf(person, 'media'), observations: rowsOf(person, 'observations') },
    removedUploads(await readRemovals(reads)),
  );
  const helpers = await helperObservations(reads, rows.media, species, rows.observations, undefined, seesAll, reader);
  return { code, name, bucket, rows: countedRows(rows, helpers, seesAll) };
}

export async function build(lists: Lists, old: OldData | null): Promise<Built> {
  const settings = { lab: parseLab(lists.lab.lab), species: parseSpecies(lists.lab.species) };
  const failed = [...lists.failed];
  const loaded: LoadedPerson[] = [];
  for (const person of lists.people) {
    try {
      const p = await count(person, settings.species, lists.reader);
      if (p.rows.deployments.length) loaded.push(p);
    } catch {
      failed.push(person.name);
    }
  }
  const { counted, species, old: counts } = withOld(loaded, old, settings.species);
  return { settings, model: buildModel(counted, species, counts, labAreas(lists.lab.sites)), counted, failed };
}

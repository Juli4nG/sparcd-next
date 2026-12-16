import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PERSON_FILE = join(import.meta.dirname, '..', '.auth', 'person.json');

/**
 * `tester` runs the main flow; `owner` shares an upload with `helper`; `labOwner` and `labHelper` tag together in the lab,
 * and `labAdmin` tags there with lab tagging off; `oldReader` adds old SPARC'd data in the Explorer.
 */
export const PEOPLE = {
  tester: ['e2e', 'E2E Tester'],
  owner: ['ana', 'Ana'],
  helper: ['ben', 'Ben'],
  labOwner: ['lea', 'Lea'],
  labHelper: ['gus', 'Gus'],
  labAdmin: ['adm', 'Ada'],
  oldReader: ['ola', 'Ola'],
  volunteer: ['vol', 'Val'],
  brightener: ['bri', 'Bri'],
  keyer: ['kay', 'Kay'],
  stayer: ['sty', 'Sty'],
  newcomer: ['new', 'Nia'],
} as const;

export type Role = keyof typeof PEOPLE;

export const person = (role: Role = 'tester'): { code: string; password: string } => JSON.parse(readFileSync(PERSON_FILE, 'utf8'))[role];

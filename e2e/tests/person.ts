import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PERSON_FILE = join(import.meta.dirname, '..', '.auth', 'person.json');

/** `tester` runs the main flow; `owner` shares an upload with `helper`. */
export const PEOPLE = { tester: ['e2e', 'E2E Tester'], owner: ['ana', 'Ana'], helper: ['ben', 'Ben'] } as const;

export type Role = keyof typeof PEOPLE;

export const person = (role: Role = 'tester'): { code: string; password: string } => JSON.parse(readFileSync(PERSON_FILE, 'utf8'))[role];

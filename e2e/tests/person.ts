import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PERSON_FILE = join(import.meta.dirname, '..', '.auth', 'person.json');

/** What the gate's people record grants a login that doesn't upload (GATE.md, Area access). */
type Grant = { canUpload: false; areaAccess: 'tag' | 'view'; areas?: readonly string[]; sites?: readonly string[] };

/**
 * `tester` runs the main flow; `owner` shares an upload with `helper`; `labOwner` and `labHelper` tag together in the lab,
 * and `labAdmin` tags there with lab tagging off; `oldReader` adds old SPARC'd data in the Explorer. `areaOwner` uploads at
 * two sites in different areas, where `tagger` is given one site and `partner` the other's area. `cutShort` has uploads cut
 * short, which `coordinator`, an admin, sees. `clerk`, an admin, removes an upload of `remover`'s and brings it back.
 * `noRange` uploads at a site with no area.
 * `neighbor` has photos at the site where `starter`'s upload has none yet, which `overseer`, an admin, sees.
 * `dropout` loses the connection, and `commuter` for a moment, during an upload.
 * `dater` types the day of an upload, and `burster` uploads photos taken in one second.
 * `answerer` answers the Uploader's questions.
 * `manager`, an admin, changes `dated`, and `relogger`, one too, makes herself a new password.
 * `twoPages` tags one upload from two tabs and two computers, and `hurried`
 * closes the page while it saves. `filmer` has uploads of photos and videos.
 * `sharer` shares uploads of different days with `sharee`. `humanOwner` uploads in the lab, where `finder` tags a photo
 * Human and `nextHelper` tags the rest. `dayOwner` uploads at the site `narrowed` tags, whose grant later gets dates.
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
  returner: ['ren', 'Ren'],
  newcomer: ['new', 'Nia'],
  inView: ['ivy', 'Ivy'],
  areaOwner: ['oda', 'Oda'],
  cutShort: ['ina', 'Ina'],
  coordinator: ['crd', 'Cora'],
  remover: ['rmv', 'Rio'],
  clerk: ['clk', 'Rae'],
  noRange: ['nor', 'Nora'],
  neighbor: ['nei', 'Neil'],
  starter: ['sta', 'Stan'],
  overseer: ['ove', 'Olive'],
  dropout: ['dro', 'Drew'],
  commuter: ['com', 'Cam'],
  dater: ['day', 'Dale'],
  answerer: ['ans', 'Ansel'],
  burster: ['bea', 'Bea'],
  manager: ['mia', 'Mia'],
  relogger: ['lou', 'Lou'],
  dated: ['dot', 'Dot', { canUpload: false, areaAccess: 'view', areas: ['East Range'] }],
  twoPages: ['two', 'Tova'],
  hurried: ['hur', 'Hugo'],
  filmer: ['flm', 'Fay'],
  tagger: ['tam', 'Tam', { canUpload: false, areaAccess: 'tag', sites: ['owl-canyon'] }],
  partner: ['pat', 'Pat', { canUpload: false, areaAccess: 'view', areas: ['East Range'] }],
  sharer: ['sia', 'Sia'],
  sharee: ['sam', 'Sam'],
  humanOwner: ['hoa', 'Hoa'],
  finder: ['fin', 'Fin'],
  nextHelper: ['tes', 'Tess'],
  dayOwner: ['dov', 'Dov'],
  narrowed: ['nat', 'Nat', { canUpload: false, areaAccess: 'tag', sites: ['owl-canyon'] }],
} as const satisfies Record<string, readonly [string, string, Grant?]>;

export type Role = keyof typeof PEOPLE;

export const person = (role: Role = 'tester'): { code: string; password: string } => JSON.parse(readFileSync(PERSON_FILE, 'utf8'))[role];

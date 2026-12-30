import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test, type Page, type Response } from '@playwright/test';
import { AwsClient } from 'aws4fetch';
import { openAdmin } from '../../apps/gate/cli.mjs';
import { ORIGIN, localGateEnv } from '../../apps/gate/local/up.mjs';
import { makeFolder, type Folder } from './photos';
import { person } from './person';
import { photoShown, signIn, tagFromFilter, uploadFolder } from './tagging';

// Lea uploads, Gus sees it with no link and tags in it, and Lea takes his tags. Each step builds on the one before.
test.describe.configure({ mode: 'serial' });

const SPECIES_PICTURES = /^https:\/\/arizona\.box\.com\//;
const EMPTY_SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const SETTINGS = join(import.meta.dirname, '..', '..', 'apps', 'gate', 'settings-example', 'lab.json');
/** The gate keeps `labTagging` and each owner's public photos for 30 s, and Home reads again every 20 s. */
const SETTLES = 60_000;

let lea: Page;
let gus: Page;
let folder: Folder;
const tagSaves: Response[] = [];
const helper = () => person('labHelper').code;

/** A gate answer for one of the people, signed as them. */
async function gateAs(role: 'labHelper' | 'labAdmin', path: string) {
  const { code, password } = person(role);
  const aws = new AwsClient({ accessKeyId: code, secretAccessKey: password, service: 's3', region: 'us-east-1' });
  return (await aws.fetch(`${ORIGIN}${path}`, { headers: { 'x-amz-content-sha256': EMPTY_SHA } })).json();
}

async function labTagging(on: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'sparcd-lab-'));
  const file = join(dir, 'lab.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(SETTINGS, 'utf8')), labTagging: on }));
  await openAdmin(localGateEnv()).putSettings([file]);
  rmSync(dir, { recursive: true, force: true });
  await expect.poll(async () => (await gateAs('labHelper', '/-/lab')).tagging, { timeout: SETTLES }).toBe(on);
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(2 * SETTLES);
  // Two contexts, so each keeps its own sign-in.
  lea = await (await browser.newContext()).newPage();
  gus = await (await browser.newContext()).newPage();
  for (const page of [lea, gus]) await page.context().route(SPECIES_PICTURES, (route) => route.abort());
  // His tagger-keys.json goes to his own bucket, so it isn't a save into Lea's.
  gus.on('response', (r) => r.request().method() === 'PUT' && !r.url().endsWith('/tagger-keys.json') && tagSaves.push(r));
  folder = await makeFolder(lea, 'owl-canyon', 3, 12);
  await labTagging(true);
});

test.afterAll(async () => {
  test.setTimeout(2 * SETTLES);
  await lea?.context().close();
  await gus?.context().close();
  if (folder) rmSync(dirname(folder.dir), { recursive: true, force: true });
  await labTagging(false);
});

/** Lea's upload on Gus's Home; other people's uploads in the local stack may be listed too. */
const leasRow = () => gus.getByTestId('lab-row').filter({ hasText: 'Uploaded by Lea' });

test('Lea uploads three photos, and Gus sees them with no link', async () => {
  await uploadFolder(lea, 'labOwner', folder);
  await gus.goto('/tag/');
  await signIn(gus, 'labHelper');
  await expect(leasRow()).toHaveCount(1);
  await expect(leasRow()).toContainText('3 left');
  await expect(gus.getByTestId('card-row')).toHaveCount(0);
  await expect(gus.getByRole('link', { name: 'Tag photos' })).toBeVisible();
});

test("Gus tags two of them, saving only his tags file in Lea's storage, and a reload keeps the place", async () => {
  await leasRow().getByRole('link').click();
  await expect(gus.getByText(/^Uploaded by Lea\./)).toBeVisible();
  await expect(gus.getByRole('button', { name: 'Share' })).toHaveCount(0);
  await tagFromFilter(gus, 1, 'Bobcat');
  await tagFromFilter(gus, 2, 'Coyote');
  await expect(gus.getByTestId('progress')).toContainText('2 / 3 tagged');
  await expect(gus.locator('[data-save-status]')).toHaveText('Saved ✓');
  const path = new RegExp(`^/sparcd-next-${person('labOwner').code}/tags/[a-z0-9-]+_\\d{4}-\\d{2}-\\d{2}/${helper()}\\.csv$`);
  expect(tagSaves.length).toBeGreaterThan(0);
  for (const r of tagSaves) {
    expect(new URL(r.url()).pathname).toMatch(path);
    expect(r.status()).toBe(200);
  }
  expect(new URL(gus.url()).hash).toMatch(new RegExp(`^#lab=${person('labOwner').code}/[a-z0-9-]+_`));
  await gus.reload();
  await expect(gus.getByTestId('progress')).toContainText('2 / 3 tagged');
  await photoShown(gus, 3);
  await gus.getByRole('link', { name: 'Back to uploads' }).click();
  await expect(leasRow()).toContainText('1 left');
  await expect(leasRow()).toContainText('You tagged 2 here');
});

test("Lea sees Gus's tags on Home and uses them", async () => {
  await lea.goto('/tag/');
  const row = lea.getByTestId('card-row');
  await expect(row.getByTestId('helpers')).toHaveText(`${helper()} tagged 2, all waiting for you`);
  await expect(row).toContainText('3 left');
  await row.getByRole('link').click();
  await photoShown(lea, 1);
  const offers = lea.getByRole('list', { name: "Others' tags on this photo" });
  await expect(offers).toContainText(`${helper()}: Bobcat`);
  await lea.getByRole('button', { name: `Use ${helper()}'s tags on 2 untagged photos` }).click();
  await expect(lea.getByTestId('progress')).toContainText('2 / 3 tagged');
  await expect(lea.locator('[data-save-status]')).toHaveText('Saved ✓');
});

test("a photo Lea tags Human leaves Gus's Home by itself", async () => {
  test.setTimeout(2 * SETTLES);
  await expect(leasRow()).toContainText('1 left');
  await lea.keyboard.press('ArrowRight');
  await lea.keyboard.press('ArrowRight');
  await tagFromFilter(lea, 3, 'Human');
  await expect(lea.locator('[data-save-status]')).toHaveText('Saved ✓');
  // His own two tags stay his, so the upload is done for him.
  await expect(leasRow()).toHaveCount(0, { timeout: SETTLES });
  await gus.getByRole('button', { name: /^Tagged/ }).click();
  // Everyone's lists done uploads too, so an earlier run's Lea may be here as well.
  await expect(leasRow().filter({ hasText: 'You tagged 2 here' })).toContainText('Done');
});

test("a photo one helper tagged Human isn't left for the next, whose counts leave it out, and is still its finder's to undo", async ({ browser }) => {
  test.setTimeout(2 * SETTLES);
  const pages = await Promise.all([0, 1, 2].map(async () => (await browser.newContext()).newPage()));
  const [hoa, fin, tess] = pages;
  for (const page of pages) await page.context().route(SPECIES_PICTURES, (route) => route.abort());
  const theirs = await makeFolder(hoa, 'owl-canyon', 3, 12);
  const list = `/tag/#list=everyone&by=${person('humanOwner').code}`;
  try {
    await uploadFolder(hoa, 'humanOwner', theirs);
    await fin.goto(list);
    await signIn(fin, 'finder');
    await fin.getByTestId('lab-row').getByRole('link').click();
    await tagFromFilter(fin, 1, 'Human');
    await expect(fin.locator('[data-save-status]')).toHaveText('Saved ✓');

    await tess.goto(list);
    await signIn(tess, 'nextHelper');
    const row = tess.getByTestId('lab-row');
    await expect(row).toContainText('2 left');
    await row.getByRole('link').click();
    await expect(tess.getByTestId('progress')).toContainText('0 / 2 tagged');
    await tagFromFilter(tess, 1, 'Bobcat');
    await tagFromFilter(tess, 2, 'Bobcat');
    await expect(tess.locator('[data-save-status]')).toHaveText('Saved ✓');
    await tess.goto(list);
    await tess.reload();
    await expect(tess.getByText('All photos are tagged.')).toBeVisible();

    // The finder takes the tag back, and the next helper gets the photo.
    await fin.keyboard.press('Control+z');
    await expect(fin.getByTestId('progress')).toContainText('0 / 3 tagged');
    await expect(fin.locator('[data-save-status]')).toHaveText('Saved ✓');
    await tess.reload();
    await expect(row).toContainText('1 left');
  } finally {
    for (const page of pages) await page.context().close();
    rmSync(dirname(theirs.dir), { recursive: true, force: true });
  }
});

test("with lab tagging off, an admin still tags in Lea's new upload", async ({ browser }) => {
  test.setTimeout(3 * SETTLES);
  await labTagging(false);
  await openAdmin(localGateEnv()).setAdmin(person('labAdmin').code, true);
  // The gate re-reads people every 5 s.
  await expect.poll(async () => (await gateAs('labAdmin', '/-/whoami')).admin, { timeout: 20_000 }).toBe(true);
  const owner = await (await browser.newContext()).newPage();
  const ada = await (await browser.newContext()).newPage();
  for (const page of [owner, ada]) await page.context().route(SPECIES_PICTURES, (route) => route.abort());
  const saves: Response[] = [];
  ada.on('response', (r) => r.request().method() === 'PUT' && !r.url().endsWith('/tagger-keys.json') && saves.push(r));
  const more = await makeFolder(owner, 'owl-canyon', 2, 13);
  try {
    await uploadFolder(owner, 'labOwner', more);
    await ada.goto(`/tag/#list=everyone&by=${person('labOwner').code}`);
    await signIn(ada, 'labAdmin');
    const row = ada.getByTestId('lab-row').filter({ hasText: '2 left' });
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await row.getByRole('link').click();
    await expect(ada.getByText(/^Uploaded by Lea\./)).toBeVisible();
    await tagFromFilter(ada, 1, 'Bobcat');
    await expect(ada.locator('[data-save-status]')).toHaveText('Saved ✓');
    const path = new RegExp(`^/sparcd-next-${person('labOwner').code}/tags/[a-z0-9-]+_\\d{4}-\\d{2}-\\d{2}/${person('labAdmin').code}\\.csv$`);
    expect(saves.length).toBeGreaterThan(0);
    for (const r of saves) {
      expect(new URL(r.url()).pathname).toMatch(path);
      expect(r.status()).toBe(200);
    }
  } finally {
    await owner.context().close();
    await ada.context().close();
    rmSync(dirname(more.dir), { recursive: true, force: true });
  }
});

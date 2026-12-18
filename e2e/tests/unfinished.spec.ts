import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Browser, type Page, type Route } from '@playwright/test';
import { AwsClient } from 'aws4fetch';
import { openAdmin } from '../../apps/gate/cli.mjs';
import { ORIGIN, localGateEnv } from '../../apps/gate/local/up.mjs';
import { makeFolder, type Folder } from './photos';
import { person } from './person';
import { signIn } from './tagging';

// Ina's tab closes while her photos upload. Her list and Cora's, an admin's, say how many of the photos arrived, an upload
// with none yet leaves the other apps working, and uploading the same folder again finishes it.
test.describe.configure({ mode: 'serial' });

const EMPTY_SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const PHOTO_PUT = /\/Media\/([0-9a-f]{64})\//;

let page: Page;
/** 30 photos, of which 25 arrive before the tab closes. */
let folder: Folder;
/** 3 photos, none of which arrive. */
let small: Folder;
const errors: string[] = [];

const pad = (n: number) => String(n).padStart(2, '0');
/** The day a folder's upload is listed under: the one in its name. */
const dayOf = (f: Folder) => `${f.date.getFullYear()}-${pad(f.date.getMonth() + 1)}-${pad(f.date.getDate())}`;

/** A file in Ina's bucket, as stored, or '' when it isn't there. */
async function stored(file: string): Promise<string> {
  const { code, password } = person('cutShort');
  const aws = new AwsClient({ accessKeyId: code, secretAccessKey: password, service: 's3', region: 'us-east-1' });
  const res = await aws.fetch(`${ORIGIN}/sparcd-next-${code}/${file}`, { headers: { 'x-amz-content-sha256': EMPTY_SHA } });
  return res.ok ? res.text() : '';
}

/**
 * Uploads `f` as Ina in a tab of its own. Photo files wait until the questions are answered; then the first `through`
 * photos' go and the rest never get an answer. Once `arrived` says the package shows it, the tab closes.
 */
async function cutShort(browser: Browser, f: Folder, through: number, arrived: () => Promise<void>) {
  const context = await browser.newContext();
  const tab = await context.newPage();
  const passed = new Set<string>();
  const held: Route[] = [];
  let answered = false;
  const pass = (route: Route) => {
    const id = PHOTO_PUT.exec(route.request().url())![1];
    if (passed.size < through) passed.add(id);
    if (passed.has(id)) void route.continue();
  };
  await context.route(PHOTO_PUT, (route) => (route.request().method() !== 'PUT' ? route.continue() : answered ? pass(route) : void held.push(route)));
  await tab.goto('/upload/');
  await signIn(tab, 'cutShort');
  await tab.goto('/upload/#send');
  await tab.locator('input[aria-label="Folder of photos"]').setInputFiles(f.dir);
  await expect(tab.getByTestId('found')).toHaveText(`${f.count} photos found`);
  await tab.getByRole('button', { name: 'Next' }).click();
  await tab.getByRole('list', { name: 'Sites' }).getByRole('button').first().click();
  await tab.getByRole('button', { name: /^From the folder name/ }).click();
  await tab.getByRole('button', { name: 'Finish' }).click();
  answered = true;
  held.splice(0).forEach(pass);
  await arrived();
  await context.close();
}

const mediaRows = async () => (await stored('media.csv')).trim().split('\n').length - 1;

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext()).newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  // Days of this run's own, so an earlier run's Ina on the same storage isn't taken for this one.
  const days = 60 + (parseInt(person('cutShort').code.slice(-6), 16) % 3000);
  folder = await makeFolder(page, 'owl-canyon', 30, days);
  small = await makeFolder(page, 'owl-canyon', 3, days + 1);
});

test.afterAll(async () => {
  await page?.context().close();
  for (const f of [folder, small]) if (f) rmSync(dirname(f.dir), { recursive: true, force: true });
});

test('an upload cut short shows how many of its photos arrived, on a wide screen and a phone', async ({ browser }) => {
  test.setTimeout(120_000);
  // The first rows are saved once 25 photos are in. No more than 25 go, or one arriving just then would be saved with them.
  await cutShort(browser, folder, 25, () => expect.poll(mediaRows, { timeout: 30_000 }).toBe(25));
  // Its row is written before any photo goes.
  await cutShort(browser, small, 0, () => expect.poll(() => stored('deployments.csv'), { timeout: 30_000 }).toContain('uploading:3'));

  await page.goto('/upload/');
  await signIn(page, 'cutShort');
  const row = (f: Folder) => page.getByTestId('upload-row').filter({ hasText: dayOf(f) });
  const count = (f: Folder, text: string) => row(f).getByText(text).filter({ visible: true });
  await expect(count(folder, '25 of 30 uploaded')).toHaveClass(/text-warn/);
  await expect(count(small, '0 of 3 uploaded')).toHaveClass(/text-warn/);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(count(folder, '25 of 30 uploaded')).toHaveClass(/text-small/);
  await expect(count(small, '0 of 3 uploaded')).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
});

test("an admin sees the same in Everyone's", async ({ browser }) => {
  test.setTimeout(60_000);
  await openAdmin(localGateEnv()).setAdmin(person('coordinator').code, true);
  const cora = await (await browser.newContext()).newPage();
  try {
    await cora.goto('/upload/');
    await signIn(cora, 'coordinator');
    // A reload before the sign-in is kept would abort it.
    await expect(cora.getByRole('button', { name: 'Logout' })).toBeVisible();
    // The gate re-reads people every 5 s, so a sign-in made before then isn't an admin's yet.
    const rows = cora.getByTestId('lab-row').filter({ hasText: 'Ina' });
    await expect(async () => {
      await cora.reload();
      await cora.getByRole('group', { name: 'Whose uploads' }).getByRole('button', { name: /^Everyone's/ }).click({ timeout: 3000 });
      await expect(rows.filter({ hasText: dayOf(folder) })).toContainText('25 of 30 uploaded', { timeout: 3000 });
    }).toPass({ timeout: 30_000 });
    await expect(rows.filter({ hasText: dayOf(small) })).toContainText('0 of 3 uploaded');
  } finally {
    await cora.context().close();
  }
});

test('an upload with no photos yet leaves the Tagger, the Explorer and Admin working', async ({ browser }) => {
  await page.goto('/tag/');
  const mine = page.getByRole('group', { name: 'Whose uploads' }).getByRole('button', { name: /^My uploads/ });
  await mine.click();
  // The Tagger lists only uploads with photos to tag.
  await expect(mine).toHaveText('My uploads (1)');
  await expect(page.getByText('25 untagged photos in your 1 upload')).toBeVisible();
  await page.goto('/explore/');
  await page.getByRole('tab', { name: 'Locations' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Owl Canyon' })).not.toHaveCount(0);
  const cora = await (await browser.newContext()).newPage();
  cora.on('pageerror', (e) => errors.push(e.message));
  try {
    await cora.goto('/admin/');
    await signIn(cora, 'coordinator');
    await expect(cora.getByTestId('person-row').filter({ hasText: person('cutShort').code })).toContainText('2 uploads · 0 of 25 tagged');
  } finally {
    await cora.context().close();
  }
  expect(errors).toEqual([]);
});

test('uploading the same folder again finishes it, and the count goes', async () => {
  test.setTimeout(120_000);
  await page.goto('/upload/');
  await page.goto('/upload/#send');
  await page.locator('input[aria-label="Folder of photos"]').setInputFiles(folder.dir);
  await expect(page.getByTestId('found')).toHaveText('30 photos found');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('list', { name: 'Sites' }).getByRole('button').first().click();
  await page.getByRole('button', { name: /^From the folder name/ }).click();
  await page.getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByTestId('saved')).toHaveText('All 30 photos are uploaded', { timeout: 60_000 });
  await page.goto('/upload/');
  const row = page.getByTestId('upload-row').filter({ hasText: dayOf(folder) });
  await expect(row).toContainText('30');
  await expect(row).not.toContainText('uploaded');
  expect(await stored('deployments.csv')).not.toContain('uploading:30');
  expect(errors).toEqual([]);
});

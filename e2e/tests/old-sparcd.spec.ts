import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page, type Route } from '@playwright/test';
import { makeFolder, type Folder } from './photos';
import { NAME, OLD, SITE, env, offerOldData, seedOldCollection, unzip, unzipBytes } from './oldSparcd';
import { signIn, uploadFolder } from './tagging';

// Ola uploads two photos to Next, and an old-layout collection sits in the
// local MinIO, which plays the old SPARC'd server. The Explorer reads both.
test.describe.configure({ mode: 'serial' });

const SPECIES_PICTURES = /^https:\/\/arizona\.box\.com\//;

let page: Page;
let folder: Folder;
let oldPhotos: Folder;

const sidebar = () => page.getByTestId('old-sparcd');
const photoCount = () => page.locator('.rowcount');

/** Saved from either storage, a photo is the card's image without its EXIF, where cameras and old SPARC'd put the position. */
function isPhotoWithoutCameraData(saved: Buffer, onCard: string) {
  const card = readFileSync(onCard);
  expect(card.includes('Exif')).toBe(true);
  expect(saved.includes('Exif')).toBe(false);
  expect(saved.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  expect(saved.subarray(-2000)).toEqual(card.subarray(-2000));
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  page = await browser.newPage();
  await page.context().route(SPECIES_PICTURES, (route) => route.abort());
  folder = await makeFolder(page, SITE, 2, 30);
  oldPhotos = await makeFolder(page, SITE, 2, 30);
  await uploadFolder(page, 'oldReader', folder);
  await seedOldCollection(folder, oldPhotos);
});

test.afterAll(async () => {
  await page?.close();
  for (const f of [folder, oldPhotos]) if (f) rmSync(dirname(f.dir), { recursive: true, force: true });
});

test("the Explorer offers old SPARC'd data only when the lab names a server", async () => {
  await page.goto('/explore/');
  await expect(page.getByText('Detection interval (minutes)')).toBeVisible();
  await expect(sidebar()).toHaveCount(0);
  await offerOldData(page);
  await page.reload();
  await expect(sidebar().getByRole('button', { name: "Add old SPARC'd data" })).toBeVisible();
});

test('signs in with the old login, apart from the Next one, and lists its collections', async () => {
  await sidebar().getByRole('button', { name: "Add old SPARC'd data" }).click();
  const dialog = page.getByRole('dialog', { name: "Old SPARC'd data" });
  await expect(dialog.getByTestId('old-server')).toHaveText(OLD);
  await dialog.getByLabel('Username').fill(env.S3_ACCESS_KEY_ID);
  await dialog.getByLabel('Password').fill('not-the-password');
  await dialog.getByRole('button', { name: 'Sign in' }).click();
  await expect(dialog.getByRole('alert')).toHaveText("That username or password didn't work.");
  await dialog.getByLabel('Password').fill(env.S3_SECRET_ACCESS_KEY);
  await dialog.getByRole('button', { name: 'Sign in' }).click();
  await expect(dialog.getByRole('checkbox', { name: NAME })).toBeVisible();
  await expect(dialog.getByLabel('Photos taken from')).not.toHaveValue('');
});

test('loads one collection and counts it with Next, a photo in both once', async () => {
  const dialog = page.getByRole('dialog', { name: "Old SPARC'd data" });
  await dialog.getByRole('checkbox', { name: NAME }).check();
  await dialog.getByRole('button', { name: 'Load' }).click();
  await expect(dialog).toHaveCount(0);
  // Three of its photos are in the last 12 months; the fourth is two years old.
  await expect(sidebar().getByTestId('old-summary')).toHaveText('1 collection · 3 photos');
  await expect(sidebar().getByText(/^Dates asked for: \w{3} \d{4} to \w{3} \d{4}$/)).toBeVisible();
  await page.getByRole('tab', { name: 'Photos' }).click();
  await expect(photoCount()).toHaveText('4 photos');
  // Old photos' tiles are small pictures made in the browser, not the originals.
  await expect(page.locator('.tile img[src^="data:image/jpeg"]')).toHaveCount(3);
  await expect(page.locator('.collname')).toContainText('+ 1 old collection');
  await page.locator('#fsec-people').click();
  const people = page.getByRole('dialog', { name: 'People' });
  await expect(people.getByRole('heading', { name: "Old SPARC'd collections" })).toBeVisible();
  await expect(people.getByRole('checkbox', { name: NAME })).toBeChecked();
  await page.keyboard.press('Escape');
});

test("Download photo saves the full-size file under its name on the card, from Next and from old SPARC'd", async () => {
  const detail = page.locator('.detail');
  const fileName = detail.locator('[data-field="File name"] dd');
  const at = detail.locator('.rowcount');
  const open = detail.getByRole('link', { name: 'Open full size' });
  const save = detail.getByRole('link', { name: 'Download photo' });
  const show = async (file: string) => {
    for (let n = 0; (await fileName.innerText()) !== file; n++) {
      expect(n, `${file} is in view`).toBeLessThan(4);
      const was = await at.innerText();
      await detail.getByRole('button', { name: 'Next photo' }).click();
      await expect(at).not.toHaveText(was);
    }
  };
  await page.locator('.tile').first().click();

  // Next's photos come through the gate on this origin: the link itself saves, with its name.
  await show('IMG_0002.JPG');
  const href = (await open.getAttribute('href'))!;
  expect(new URL(href, page.url()).origin).toBe(new URL(page.url()).origin);
  await expect(save).toHaveAttribute('href', href);
  await expect(save).toHaveAttribute('download', 'IMG_0002.JPG');
  const [fromNext] = await Promise.all([page.waitForEvent('download'), save.click()]);
  expect(fromNext.suggestedFilename()).toBe('IMG_0002.JPG');
  expect(fromNext.url()).toBe(new URL(href, page.url()).href);
  isPhotoWithoutCameraData(readFileSync((await fromNext.path())!), join(folder.dir, 'IMG_0002.JPG'));

  // An old photo is shown, opened and saved from a copy held here without its camera data: nothing on the page links to
  // the old server's file.
  await show('IMG_0101.JPG');
  // Away and straight back: the copy let go on the way isn't shown again.
  await detail.getByRole('button', { name: 'Next photo' }).click();
  await detail.getByRole('button', { name: 'Previous photo' }).click();
  await expect(fileName).toHaveText('IMG_0101.JPG');
  await expect(detail.locator('img.full.on')).toBeVisible();
  const held = (await open.getAttribute('href'))!;
  expect(held).toMatch(/^blob:/);
  await expect(save).toHaveAttribute('href', held);
  await expect(detail.locator('img.full')).toHaveAttribute('src', held);
  expect(await page.content()).not.toContain(`${OLD}/`);
  isPhotoWithoutCameraData(Buffer.from(await page.evaluate(async (url) => [...new Uint8Array(await (await fetch(url)).arrayBuffer())], held)), join(oldPhotos.dir, 'IMG_0001.JPG'));
  const [whole] = await Promise.all([page.context().waitForEvent('page'), open.click()]);
  const width = () => whole.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth);
  await expect.poll(width).toBe(800);
  const [fromOld] = await Promise.all([page.waitForEvent('download'), save.click()]);
  expect(fromOld.suggestedFilename()).toBe('IMG_0101.JPG');
  isPhotoWithoutCameraData(readFileSync((await fromOld.path())!), join(oldPhotos.dir, 'IMG_0001.JPG'));
  await expect(detail).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);
  // The photo in its own tab is still there after the panel has gone.
  await whole.reload();
  await expect.poll(width).toBe(800);
  await whole.close();
});

test("Download all saves the photos the filters show as one .zip, from Next and from old SPARC'd", async () => {
  const all = page.getByRole('button', { name: 'Download all' });
  const zipFrom = async (button: string, clickCount = 1) => {
    const [zip] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: button }).click({ clickCount })]);
    return { name: zip.suggestedFilename(), files: unzipBytes(readFileSync((await zip.path())!)) };
  };
  // A double-click's second click doesn't cancel it.
  const whole = await zipFrom('Download all', 2);
  expect(whole.name).toMatch(/-photos\.zip$/);
  const names = Object.keys(whole.files);
  expect(names).toHaveLength(4);
  for (const name of names) expect(name).toMatch(/^.+_\d{4}-\d\d-\d\d_\d{6}_IMG_\d{4}\.JPG$/);
  isPhotoWithoutCameraData(whole.files[names.find((n) => n.endsWith('IMG_0101.JPG'))!], join(oldPhotos.dir, 'IMG_0001.JPG'));
  for (const name of names) expect(whole.files[name].includes('Exif'), name).toBe(false);
  await expect(page.getByText('4 photos downloaded')).toBeVisible();

  // One can't be fetched: the rest are saved, and Try again gets it.
  const one = (url: URL) => url.href.startsWith(OLD) && url.pathname.endsWith('IMG_0101.JPG');
  const refuse = (route: Route) => route.abort();
  await page.route(one, refuse);
  expect(Object.keys((await zipFrom('Download all')).files)).toHaveLength(3);
  await expect(page.getByText('1 of 4 photos couldn’t be downloaded')).toBeVisible();
  await page.unroute(one, refuse);
  const rest = await zipFrom('Try again');
  expect(rest.name).toMatch(/-photos-rest\.zip$/);
  expect(Object.keys(rest.files)).toHaveLength(1);
  await expect(all).toBeEnabled();

  // At work, it shows on the other tables too, until it's done or cancelled.
  const hold = () => {};
  await page.route(one, hold);
  await all.click();
  await expect(all).toBeDisabled();
  await page.getByRole('tab', { name: 'Species' }).click();
  const progress = page.getByRole('progressbar', { name: 'Downloading photos' });
  await expect(progress).toBeInViewport();
  await page.getByRole('tab', { name: 'Photos' }).click();
  await expect(async () => {
    await page.getByRole('button', { name: 'Cancel' }).click({ timeout: 500 });
    await expect(progress).toHaveCount(0, { timeout: 500 });
  }).toPass();
  await expect(all).toBeEnabled();
  await page.unroute(one, hold);
});

test('counts independent detections by the interval, and exports both sources', async () => {
  await page.getByRole('tab', { name: 'Species' }).click();
  const bobcat = page.getByRole('row', { name: /Bobcat/ });
  const independent = async () => {
    const heads = await page.getByRole('columnheader').allInnerTexts();
    return (await bobcat.getByRole('cell').allInnerTexts())[heads.findIndex((h) => h.startsWith('Independent detections'))];
  };
  await expect.poll(independent).toBe('2');
  await page.getByLabel('Detection interval (minutes)').fill('180');
  await expect.poll(independent).toBe('1');
  await page.getByLabel('Detection interval (minutes)').fill('60');

  await page.locator('#reportbtn').click();
  const report = page.getByRole('dialog', { name: 'Report preview' });
  await expect(report.getByRole('region', { name: 'Data checks' })).toContainText("1 photo was in both old SPARC'd and Next; each counted once.");
  await report.getByRole('button', { name: 'More formats' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'CSV files (.zip)' }).click()]);
  const files = unzip(readFileSync((await download.path())!));
  expect(Object.keys(files)).toContain('species-by-location.csv');
  // The first line of each item holds its number; the Definitions under them repeat the names.
  const summary = (item: string) => files['summary.csv'].split('\r\n').find((l) => l.startsWith(`${item},`))!.split(',')[1];
  expect(['Photos', 'Photos with identifiable animals', 'Independent detections'].map(summary)).toEqual(['4', '2', '2']);
  const photos = files['photos.csv'].split('\r\n').filter(Boolean);
  const source = photos[0].split(',').indexOf('Source');
  expect(photos.slice(1).map((l) => l.split(',')[source]).sort()).toEqual([NAME, NAME, NAME, 'Next']);
  await report.getByRole('button', { name: 'Close' }).click();
});

test('a reload shows the kept old data before the old server answers, and says so when it never does', async () => {
  const checking = sidebar().getByText("Checking old SPARC'd for changes…");
  let answer!: () => void;
  const held = new Promise<void>((r) => (answer = r));
  await page.route(`${OLD}/**`, async (route) => {
    await held;
    await route.continue();
  });
  await page.reload();
  await expect(sidebar().getByTestId('old-summary')).toHaveText('1 collection · 3 photos');
  await expect(checking).toBeVisible();
  answer();
  await expect(checking).toHaveCount(0);
  await page.unroute(`${OLD}/**`);

  await page.route(`${OLD}/**`, (route) => route.abort());
  await page.reload();
  await expect(sidebar().getByText("Couldn't finish checking old SPARC'd for changes. This is what this device kept.")).toBeVisible();
  await expect(sidebar().getByTestId('old-summary')).toHaveText('1 collection · 3 photos');
  await page.unroute(`${OLD}/**`);
});

test('a reload keeps the old login and reads the same again; signing out of it drops its photos', async () => {
  await page.reload();
  await expect(sidebar().getByTestId('old-summary')).toContainText('3 photos');
  await page.getByRole('tab', { name: 'Photos' }).click();
  await expect(page.locator('.tile img[src^="data:image/jpeg"]')).toHaveCount(3);
  await expect(sidebar().getByText("Checking old SPARC'd for changes…")).toHaveCount(0);
  await sidebar().getByRole('button', { name: "Sign out of old SPARC'd" }).click();
  await expect(sidebar().getByTestId('old-summary')).toHaveCount(0);
  await expect(sidebar().getByRole('button', { name: "Add old SPARC'd data" })).toBeVisible();
  await page.getByRole('tab', { name: 'Photos' }).click();
  await expect(photoCount()).toHaveText('2 photos');
  await page.reload();
  await expect(sidebar().getByRole('button', { name: "Add old SPARC'd data" })).toBeVisible();
});

test("the Explorer's own sign-out lets the old login go too", async () => {
  await sidebar().getByRole('button', { name: "Add old SPARC'd data" }).click();
  const dialog = page.getByRole('dialog', { name: "Old SPARC'd data" });
  await dialog.getByLabel('Username').fill(env.S3_ACCESS_KEY_ID);
  await dialog.getByLabel('Password').fill(env.S3_SECRET_ACCESS_KEY);
  await dialog.getByRole('button', { name: 'Sign in' }).click();
  await expect(dialog.getByRole('checkbox', { name: NAME })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Logout' }).click();
  expect(await page.evaluate(() => sessionStorage.getItem('sparcd-next.old-sparcd'))).toBeNull();
  await signIn(page, 'oldReader');
  await expect(sidebar().getByRole('button', { name: "Add old SPARC'd data" })).toBeVisible();
});

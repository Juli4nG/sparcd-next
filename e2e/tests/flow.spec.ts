import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { AwsClient } from 'aws4fetch';
import { PHOTO_LATITUDE, PHOTO_MAKE, VIDEOS, VIDEO_LOCATION, addVideos, makeFolder, type Folder } from './photos';
import { person } from './person';

// One person, one tab, start to finish: each step builds on the one before.
test.describe.configure({ mode: 'serial' });

const SITE = { id: 'owl-canyon', name: 'Owl Canyon' };
/** Species pictures come from an outside host; the letter stands in for them. */
const SPECIES_PICTURES = /^https:\/\/arizona\.box\.com\//;
/** With uploads slowed to 2.5 s a file and six photos in flight, 24 photos take about 10 s: time enough for a time left. */
const PHOTOS = 24;

let page: Page;
let folder: Folder;
let withVideos: Folder;
let bigVideo: Folder;
let cholla: Folder;
let juniper: Folder;
let creek: Folder;
let cardHref: string;
let videoCardHref: string;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.context().route(SPECIES_PICTURES, (route) => route.abort());
  folder = await makeFolder(page, SITE.id, PHOTOS, 10);
  withVideos = await makeFolder(page, SITE.id, 2, 20);
  addVideos(withVideos);
  // Newer than the rest, so they head Home's list and the queue takes them first.
  cholla = await makeFolder(page, 'cholla-flat', 2, 3);
  juniper = await makeFolder(page, 'juniper-draw', 2, 4);
  // Named for the site the volunteer adds, so the second upload finds it from the folder name.
  creek = await makeFolder(page, `${person().code}-creek-bend`, 2, 15);
});

test.afterAll(async () => {
  await page?.close();
  for (const f of [folder, withVideos, bigVideo, cholla, juniper, creek]) if (f) rmSync(dirname(f.dir), { recursive: true, force: true });
});

const signIn = async () => {
  const { code, password } = person();
  await page.getByRole('textbox', { name: 'Login name' }).fill(code);
  await page.getByRole('textbox', { name: 'Password' }).fill(password);
  await page.getByRole('button', { name: 'Connect' }).click();
};

async function chooseFolder(chosen = folder, found = `${PHOTOS} photos found`) {
  // Through the start page, so a flow left on its done screen at #send starts fresh.
  await page.goto('/upload/');
  await page.goto('/upload/#send');
  await page.locator('input[aria-label="Folder of photos"]').setInputFiles(chosen.dir);
  await expect(page.getByTestId('found')).toHaveText(found);
  await page.getByRole('button', { name: 'Next' }).click();
}

/** Site and date as the folder name gives them, then Finish. */
async function answerQuestions(chosen = folder, siteName = SITE.name) {
  await expect(page.getByRole('heading', { name: 'Where was the camera?' })).toBeVisible();
  await expect(page.getByTestId('folder')).toContainText(chosen.name);
  const site = page.getByRole('list', { name: 'Sites' }).getByRole('button').first();
  await expect(site).toContainText(siteName);
  await expect(site).toHaveClass(/bg-mark/);
  await site.click();

  await expect(page.getByRole('heading', { name: 'When were these photos collected?' })).toBeVisible();
  const fromName = page.getByRole('button', { name: /^From the folder name/ });
  const day = chosen.date.toLocaleDateString('en-US', { weekday: 'long', day: 'numeric', month: 'long' });
  await expect(fromName).toContainText(day);
  await expect(fromName).toHaveClass(/bg-mark/);
  await fromName.click();

  await expect(page.getByRole('heading', { name: 'Anything to add?' })).toBeVisible();
  await page.getByRole('button', { name: 'Finish' }).click();
}

/** The big photo has loaded and the tag screen takes answers. */
async function photoShown(n: number) {
  const img = page.getByRole('img', { name: `Photo ${n}`, exact: true });
  await expect(img).toHaveClass(/opacity-100/);
  await expect(img).toHaveJSProperty('complete', true);
  expect(await img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  // Answers count only once the photo has settled on screen (SETTLE_MS in tag/Simple.tsx).
  await expect(page.getByRole('region', { name: 'Photo' })).toHaveAttribute('data-shown', 'true');
}

const saved = () => expect(page.locator('[data-save-status]')).toHaveText('Saved ✓');
/** "Nov 9", the day in an upload's short line. */
const day = (f: Folder) => f.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** Blank on every photo of the upload on screen, in order, one key each. */
async function blankAll(count: number) {
  for (let n = 1; n <= count; n++) {
    await photoShown(n);
    await page.keyboard.press('0');
    await expect(page.getByTestId('progress')).toContainText(`${n} / ${count} tagged`);
  }
}

test('signs in on the Uploader', async () => {
  await page.goto('/upload/');
  await signIn();
  await expect(page.getByRole('link', { name: 'Upload photos' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Logout' })).toBeVisible();
});

test('uploads a folder: site and date from its name, speed and time left, then done', async () => {
  // Slow each photo file just enough for the pace line to settle on a speed and a time left.
  await page.route(/\/Media\//, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    await new Promise((r) => setTimeout(r, 2500));
    await route.fallback();
  });
  await chooseFolder();
  await answerQuestions();

  await expect(page.getByRole('heading', { name: 'Uploading your photos' })).toBeVisible();
  await expect(page.getByTestId('sent-count')).toContainText(`of ${PHOTOS} uploaded`);
  await expect(page.getByTestId('pace')).toContainText(/\d+\.\d MB per second/, { timeout: 20_000 });
  await expect(page.getByTestId('pace')).toContainText(/ · (Less than a minute|About .+) left/, { timeout: 20_000 });

  await expect(page.getByTestId('saved')).toHaveText(`All ${PHOTOS} photos are uploaded`, { timeout: 60_000 });
  await expect(page.getByText(/were already uploaded before/)).toHaveCount(0);
  const tagNow = page.getByRole('link', { name: 'Tag them now' });
  cardHref = (await tagNow.getAttribute('href'))!;
  expect(cardHref).toMatch(new RegExp(`^/tag/#card=${SITE.id}_\\d{4}-\\d{2}-\\d{2}$`));
  await page.unrouteAll({ behavior: 'wait' });
});

test('the Uploader start page shows its loading line, then the upload, which opens in the Tagger', async () => {
  // deployments.csv waits until the loading line has been seen.
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  await page.route(/\/deployments\.csv(\?|$)/, async (route) => {
    await released;
    await route.fallback();
  });
  await page.goto('/upload/');
  await expect(page.getByText('Loading…')).toBeVisible();
  release();

  const rows = page.getByTestId('upload-row');
  await expect(rows).toHaveCount(1);
  await expect(page.getByText('Loading…')).toHaveCount(0);
  await expect(page.getByTestId('summary')).toHaveText(`1 upload · ${PHOTOS} photos, 0 tagged`);
  const link = rows.getByRole('link');
  await expect(link).toContainText(SITE.name);
  await expect(link).toHaveAttribute('href', cardHref);
  await page.unrouteAll({ behavior: 'wait' });
  await link.click();
  await expect(page).toHaveURL(cardHref);
  await photoShown(1);
});

test('uploading the same folder again says the photos were already uploaded', async () => {
  await chooseFolder();
  await answerQuestions();
  await expect(page.getByTestId('saved')).toHaveText(`All ${PHOTOS} photos are uploaded`, { timeout: 30_000 });
  await expect(page.getByText(`${PHOTOS} photos were already uploaded before.`)).toBeVisible();
});

test('uploads videos with the photos: a still for each, the video type, and what the camera wrote kept apart, with no position', async () => {
  await chooseFolder(withVideos, '2 photos and 2 videos found');
  await answerQuestions(withVideos);
  await expect(page.getByTestId('saved')).toHaveText('All 2 photos and 2 videos are uploaded', { timeout: 30_000 });
  await expect(page.getByText(/didn’t upload|couldn’t be|can’t be opened|too big/)).toHaveCount(0);
  videoCardHref = (await page.getByRole('link', { name: 'Tag them now' }).getAttribute('href'))!;

  // Straight to storage, as the person, to see what was stored.
  const { code, password } = person();
  const aws = new AwsClient({ accessKeyId: code, secretAccessKey: password, service: 's3', region: 'us-east-1' });
  const bucket = `http://localhost:8080/sparcd-next-${code}`;
  const get = async (key: string) => {
    const res = await aws.fetch(`${bucket}/${key}`, { headers: { 'x-amz-content-sha256': EMPTY_SHA } });
    expect(res.status, key).toBe(200);
    return Buffer.from(await res.arrayBuffer());
  };
  const media = (await get('media.csv')).toString('utf8');
  const views: Record<string, [number, number]> = {};
  for (const name of VIDEOS) {
    const card = readFileSync(join(withVideos.dir, name));
    const id = createHash('sha256').update(card).digest('hex');
    expect(media).toMatch(new RegExp(`^${id},.*,${name},video/mp4,`, 'm'));
    const original = await get(`Media/${id}/${name}`);
    expect(original.length).toBe(card.length);
    expect(original.includes(VIDEO_LOCATION)).toBe(false);
    const cameraData = await get(`Media/${id}/camera-data.exif`);
    expect(cameraData.includes('mvhd')).toBe(true);
    expect(cameraData.includes(VIDEO_LOCATION)).toBe(false);
    expect(cameraData.includes('loci')).toBe(false);
    await get(`Media/${id}/thumb.jpg`);
    views[name] = jpegSize(await get(`Media/${id}/view.jpg`));
  }
  expect(readFileSync(join(withVideos.dir, VIDEOS[0])).includes(VIDEO_LOCATION)).toBe(true);
  for (const name of ['IMG_0001.JPG', 'IMG_0002.JPG']) {
    const card = readFileSync(join(withVideos.dir, name));
    const id = createHash('sha256').update(card).digest('hex');
    expect([card.includes(PHOTO_MAKE), card.includes(PHOTO_LATITUDE)]).toEqual([true, true]);
    const original = await get(`Media/${id}/${name}`);
    expect([original.includes(PHOTO_MAKE), original.includes(PHOTO_LATITUDE)]).toEqual([false, false]);
    const cameraData = await get(`Media/${id}/camera-data.exif`);
    expect([cameraData.includes(PHOTO_MAKE), cameraData.includes(PHOTO_LATITUDE)]).toEqual([true, false]);
    expect(media).toMatch(new RegExp(`^${id},.*,${name},image/jpeg,"\\{""Make"":""${PHOTO_MAKE}""\\}",`, 'm'));
  }
  // The VP9 video's still is its own 320 × 240 frame; the undecodable one gets the 1600 × 900 placeholder.
  expect(views).toEqual({ [VIDEOS[0]]: [320, 240], [VIDEOS[1]]: [1600, 900] });
});

test('the Tagger opens with no second sign-in', async () => {
  await page.goto('/tag/');
  await expect(page.getByRole('heading', { name: 'Uploads', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Login name' })).toHaveCount(0);
});

test('tags a photo from the filter: / then a name then Enter, and the tag is still there after a reload', async () => {
  await page.goto(cardHref);
  await photoShown(1);
  const filter = page.getByRole('textbox', { name: 'Filter species' });
  await page.keyboard.press('/');
  await expect(filter).toBeFocused();
  await page.keyboard.type('Bobcat');
  await page.keyboard.press('Enter');
  // It moved on; the receipt under the photo is only for the photo it is about.
  await expect(page.getByTestId('strip').getByRole('button', { name: 'Photo 1, tagged' })).toBeVisible();
  await expect(filter).toHaveValue('');
  await expect(filter).not.toBeFocused();
  await saved();
  await expect(page.getByTestId('progress')).toContainText(`1 / ${PHOTOS} tagged`);

  await page.reload();
  await expect(page.getByTestId('progress')).toContainText(`1 / ${PHOTOS} tagged`);
  await page.getByRole('button', { name: 'Photo 1, tagged' }).click();
  await photoShown(1);
  await expect(page.getByRole('button', { name: 'Remove Bobcat from this photo' })).toBeVisible();
});

test('a big photo that fails to load offers Try again, which loads it', async () => {
  let failing = true;
  const views: string[] = [];
  await page.route(/\/Media\/[0-9a-f]{64}\/view\.jpg/, (route) => {
    views.push(route.request().url());
    return failing ? route.abort('connectionfailed') : route.fallback();
  });
  await page.goto(cardHref);
  await page.reload();
  // The first untagged photo is photo 2.
  await expect(page.getByText(`Photo 2 of ${PHOTOS}`)).toBeVisible();
  await expect(page.getByText("This photo didn't load. Check your internet connection.")).toBeVisible();

  failing = false;
  const before = views.length;
  await page.getByRole('button', { name: 'Try again' }).click();
  await photoShown(2);
  expect(views.length).toBeGreaterThan(before);

  // The lab calls its blank entry Ghost, and the button says so.
  await page.getByRole('button', { name: 'Ghost', exact: true }).click();
  await expect(page.getByTestId('strip').getByRole('button', { name: 'Photo 2, tagged' })).toBeVisible();
  await saved();
  await expect(page.getByTestId('progress')).toContainText(`2 / ${PHOTOS} tagged`);
  await page.unrouteAll({ behavior: 'wait' });
});

test('All photos shows the counts, filters, and opens a photo big', async () => {
  await page.goto(cardHref);
  await page.reload();
  await photoShown(3);
  await page.getByRole('button', { name: 'All photos' }).click();
  const grid = page.getByRole('list', { name: 'All photos' });
  const filter = (name: string) => page.getByRole('group', { name: 'Show' }).getByRole('button', { name });
  await expect(filter(`Untagged (${PHOTOS - 2})`)).toBeVisible();
  await expect(filter('Tagged (2)')).toBeVisible();
  await expect(filter(`All (${PHOTOS})`)).toHaveAttribute('aria-pressed', 'true');
  await expect(grid.locator('[aria-current="true"]')).toHaveAccessibleName('Photo 3');

  await filter('Tagged (2)').click();
  await expect(grid.getByRole('button')).toHaveText(['Bobcat', 'Ghost']);
  await expect(grid.getByRole('button').first()).toHaveAccessibleName('Photo 1, Bobcat');
  await filter(`Untagged (${PHOTOS - 2})`).click();
  await expect(grid.getByRole('button').first()).toHaveAccessibleName('Photo 3');

  // One way out of the grid, and it isn't a second Back: the view switch, where All photos is pressed.
  await expect(page.getByRole('button', { name: /back/i })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'All photos' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Photo', exact: true }).click();
  await expect(grid).toHaveCount(0);
  await photoShown(3);
  await page.getByRole('button', { name: 'All photos' }).click();
  await page.keyboard.press('Escape');
  await expect(grid).toHaveCount(0);
  await photoShown(3);
  await page.getByRole('button', { name: 'All photos' }).click();
  await filter(`All (${PHOTOS})`).click();
  await grid.getByRole('button', { name: 'Photo 5', exact: true }).click();
  await expect(grid).toHaveCount(0);
  await expect(page.getByText(`Photo 5 of ${PHOTOS}`)).toBeVisible();
  await photoShown(5);
});

test('zooms with a double-click onto the original, brightens, and tags while zoomed', async () => {
  const layer = page.getByTestId('photo-layer');
  await expect(layer).toHaveAttribute('style', /scale\(1\)/);
  const original = page.waitForResponse((r) => /\/Media\/[0-9a-f]{64}\/(?!thumb\.jpg|view\.jpg)[^/?]+\?/.test(r.url()) && r.ok());
  await page.getByTestId('zoom').dblclick();
  await expect(layer).toHaveAttribute('style', /scale\(2\.5\)/);
  await original;
  await expect(page.getByTestId('original')).toHaveAttribute('data-loaded', 'true');

  const brighten = page.getByRole('button', { name: /^Brighten the photo/ });
  await expect(brighten).toHaveAttribute('aria-pressed', 'false');
  await brighten.click();
  await expect(brighten).toHaveAccessibleName('Brighten the photo: brighter');
  await expect(brighten).toHaveAttribute('aria-pressed', 'true');
  await expect(layer).toHaveAttribute('style', /filter: url\("?#brighten-1"?\)/);

  // The filter's matches stand in for the buttons; a click on one tags it.
  const rail = page.getByRole('complementary', { name: 'Species' });
  await rail.getByRole('textbox', { name: 'Filter species' }).fill('bobc');
  await expect(rail.getByRole('group', { name: 'Common species' })).toHaveCount(0);
  await rail.getByRole('button', { name: /^Bobcat/ }).click();
  await expect(page.getByTestId('strip').getByRole('button', { name: 'Photo 5, tagged' })).toBeVisible();
  await saved();
  await expect(page.getByTestId('progress')).toContainText(`3 / ${PHOTOS} tagged`);
  // On to the next photo: the zoom resets, Brighten stays on.
  await photoShown(6);
  await expect(layer).toHaveAttribute('style', /scale\(1\).*#brighten-1/);

  await page.reload();
  await expect(page.getByTestId('progress')).toContainText(`3 / ${PHOTOS} tagged`);
  await expect(page.getByRole('button', { name: /^Brighten the photo/ })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'All photos' }).click();
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Tagged (3)' }).click();
  await expect(page.getByRole('list', { name: 'All photos' }).getByRole('button', { name: 'Photo 5, Bobcat' })).toBeVisible();
});

test('with Next photo after tagging off, tagging keeps the photo', async () => {
  await page.getByRole('button', { name: 'Photo', exact: true }).click();
  // After the reload the upload opened on its first untagged photo.
  await photoShown(3);
  const moveOn = page.getByRole('checkbox', { name: 'Next photo after tagging' });
  await expect(moveOn).toBeChecked();
  await moveOn.uncheck();
  await page.keyboard.press('0');
  await expect(page.getByTestId('receipt')).toContainText('Photo 3 marked Ghost');
  await expect(page.getByTestId('progress')).toContainText(`4 / ${PHOTOS} tagged`);
  await expect(page.getByText(`Photo 3 of ${PHOTOS}`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove Ghost from this photo' })).toBeVisible();
  await saved();
  // It stays off on this computer until turned back on.
  await page.reload();
  await expect(moveOn).not.toBeChecked();
  await moveOn.check();
});

test('plays a video over its still, without zoom, and tags it like a photo', async () => {
  const stream = page.waitForResponse((r) => r.url().includes(`/${VIDEOS[0]}?`));
  await page.goto(videoCardHref);
  // The VP9 video is the oldest, so the upload opens on it.
  await expect(page.getByText('Video 1 of 4')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Photo' })).toHaveAttribute('data-shown', 'true');
  // A ranged read, so seeking a long video doesn't download all of it.
  expect((await stream).status()).toBe(206);
  const video = page.locator('video');
  await expect(video).toHaveAttribute('poster', /\/view\.jpg\?/);
  await video.evaluate((v: HTMLVideoElement) => {
    v.muted = true;
    return v.play();
  });
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= v.HAVE_CURRENT_DATA && !v.error)).toBe(true);
  await expect(page.getByTestId('strip').getByRole('button', { name: 'Video 1' }).getByTestId('play-badge')).toBeVisible();

  // No zoom, but Brighten works.
  const layer = page.getByTestId('photo-layer');
  const box = (await page.getByTestId('zoom').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  await page.mouse.wheel(0, -400);
  const brighten = page.getByRole('button', { name: /^Brighten the video/ });
  await brighten.click();
  await expect(layer).toHaveAttribute('style', /scale\(1\).*#brighten-1/);
  await expect(page.getByRole('button', { name: 'Zoom out' })).toHaveCount(0);
  await brighten.click();
  await brighten.click();
  await expect(brighten).toHaveAttribute('aria-pressed', 'false');

  // The lab's letter key for Bobcat is L, shown on its row.
  const bobcatRow = page.getByRole('group', { name: 'All species' }).getByRole('button', { name: /^Bobcat/ });
  await expect(bobcatRow.locator('kbd')).toHaveText('L');
  await expect(bobcatRow.locator('kbd')).toBeVisible();
  await page.keyboard.press('l');
  await expect(page.getByTestId('strip').getByRole('button', { name: 'Video 1, tagged' })).toBeVisible();
  await saved();
  await page.reload();
  await expect(page.getByTestId('progress')).toContainText('1 / 4 tagged');
  await page.getByTestId('strip').getByRole('button', { name: 'Video 1, tagged' }).click();
  await expect(page.getByRole('button', { name: 'Remove Bobcat from this video' })).toBeVisible();
});

test("a video the browser can't play shows its still, and tags", async () => {
  await page.getByTestId('strip').getByRole('button', { name: /^Video [2-4]$/ }).click();
  await expect(page.getByText("This video can't play in this browser.")).toBeVisible();
  await expect(page.locator('video')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Photo' })).toHaveAttribute('data-shown', 'true');
  // The lab's name for its blank entry finds it.
  await page.getByRole('textbox', { name: 'Filter species' }).fill('ghost');
  await page.keyboard.press('Enter');
  await saved();
  await expect(page.getByTestId('progress')).toContainText('2 / 4 tagged');

  await page.getByRole('button', { name: 'All photos' }).click();
  const grid = page.getByRole('list', { name: 'All photos' });
  await expect(grid.getByRole('button', { name: 'Video 1, Bobcat' }).getByTestId('play-badge')).toBeVisible();
  await expect(grid.getByTestId('play-badge')).toHaveCount(2);
  await page.getByRole('button', { name: 'Photo', exact: true }).click();
  await expect(grid).toHaveCount(0);
});

test('finishing an upload says so, and Home keeps it under Tagged', async () => {
  await page.reload();
  // The two left; tagging the first moves on to the other.
  for (const done of [3, 4]) {
    await expect(page.getByRole('region', { name: 'Photo' })).toHaveAttribute('data-shown', 'true');
    await page.keyboard.press('0');
    await expect(page.getByTestId('progress')).toContainText(`${done} / 4 tagged`);
  }
  await saved();
  const rail = page.getByRole('complementary', { name: 'Species' });
  await expect(rail.getByText('All 4 photos and videos tagged.')).toBeVisible();
  await rail.getByRole('link', { name: 'Back to uploads' }).click();

  await expect(page.getByRole('heading', { name: 'Uploads', exact: true })).toBeVisible();
  const show = page.getByRole('group', { name: 'Show' });
  const rows = page.getByTestId('card-row');
  await expect(show.getByRole('button', { name: 'To tag (1)' })).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(`${PHOTOS - 4} left`);
  await show.getByRole('button', { name: 'Tagged (1)' }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Done');
  await expect(rows.getByRole('link')).toHaveAttribute('href', `${videoCardHref.slice('/tag/'.length)}&list=mine`);
});

test('uploads from two more sites, for the queue', async () => {
  for (const [f, name] of [[cholla, 'Cholla Flat'], [juniper, 'Juniper Draw']] as const) {
    await chooseFolder(f, '2 photos found');
    await answerQuestions(f, name);
    await expect(page.getByTestId('saved')).toHaveText('All 2 photos are uploaded', { timeout: 30_000 });
  }
});

test("Tag photos opens the upload at the top of Home's list", async () => {
  await page.goto('/tag/');
  await expect(page.getByText(`${PHOTOS - 4 + 2 + 2} untagged photos in your 3 uploads`)).toBeVisible();
  // Home's first row is the upload the queue opens.
  await expect(page.getByTestId('card-row').first()).toContainText(/Cholla Flat.*cholla-flat/);
  await page.getByRole('link', { name: 'Tag photos' }).click();
  await expect(page).toHaveURL('/tag/#tag&list=mine');
  await expect(page.getByRole('heading', { name: /^Cholla Flat – cholla-flat/ })).toBeVisible();
  await expect(page.getByText('Upload 1 of 3')).toBeVisible();
});

test('finishing an upload in the queue offers the next, with focus, and Enter opens it, still in full screen', async () => {
  await page.getByRole('button', { name: 'Full screen' }).click();
  await blankAll(2);
  const rail = page.getByRole('complementary', { name: 'Species' });
  await expect(rail.getByText(`Cholla Flat, ${day(cholla)} is done.`)).toBeVisible();
  const next = rail.getByRole('button', { name: `Next: Juniper Draw, ${day(juniper)} →` });
  await expect(next).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: /Juniper Draw – juniper-draw/ })).toBeVisible();
  await expect(page.getByText('Upload 2 of 3')).toBeVisible();
  await expect(page).toHaveURL('/tag/#tag&list=mine');
  await photoShown(1);
  await expect(page.getByRole('button', { name: 'Exit full screen' })).toBeVisible();
});

test('a Site filter narrows the queue, its last upload says so, and Back to uploads keeps the filter', async () => {
  await page.getByRole('link', { name: 'Back to uploads' }).click();
  await expect(page.getByRole('heading', { name: 'Uploads', exact: true })).toBeVisible();
  // Home reads the stored package, so Cholla Flat's tags made it before Next moved on.
  await expect(page.getByText(`${PHOTOS - 4 + 2} untagged photos in your 2 uploads`)).toBeVisible();
  await page.getByRole('combobox', { name: 'Site' }).selectOption('Juniper Draw');
  await expect(page).toHaveURL('/tag/#list=mine&site=Juniper%20Draw');
  await expect(page.getByText('2 untagged photos in your 1 upload')).toBeVisible();
  const row = page.getByTestId('card-row');
  await expect(row).toHaveCount(1);
  await expect(row.getByRole('link')).toHaveAttribute('href', /^#card=juniper-draw_[\d-]+&list=mine&site=Juniper%20Draw$/);

  await page.getByRole('link', { name: 'Tag photos' }).click();
  await expect(page).toHaveURL('/tag/#tag&list=mine&site=Juniper%20Draw');
  await expect(page.getByRole('heading', { name: /Juniper Draw – juniper-draw/ })).toBeVisible();
  await expect(page.getByText('Upload 1 of 1')).toBeVisible();
  await blankAll(2);
  const rail = page.getByRole('complementary', { name: 'Species' });
  await expect(rail.getByText('Every photo here is tagged.')).toBeVisible();
  await expect(rail.getByRole('button', { name: /^Next/ })).toHaveCount(0);
  await saved();

  await rail.getByRole('link', { name: 'Back to uploads' }).click();
  await expect(page).toHaveURL('/tag/#list=mine&site=Juniper%20Draw');
  await expect(page.getByRole('combobox', { name: 'Site' })).toHaveValue('Juniper Draw');
  await expect(page.getByText('Every photo in your 1 upload is tagged.')).toBeVisible();
});

test('the species panel sits left of the photo until Settings moves it right, and the choice stays after a reload', async () => {
  await page.goto(cardHref);
  const rail = page.getByRole('complementary', { name: 'Species' });
  const photo = page.getByRole('region', { name: 'Photo' });
  await expect(photo).toHaveAttribute('data-shown', 'true');
  const side = async () => {
    const [r, p] = [(await rail.boundingBox())!, (await photo.boundingBox())!];
    return r.x + r.width <= p.x ? 'left' : r.x >= p.x + p.width ? 'right' : 'overlap';
  };
  expect(await side()).toBe('left');
  // Moving the panel keeps the photo as it is, zoom included.
  const layer = page.getByTestId('photo-layer');
  await page.getByTestId('zoom').dblclick();
  await expect(layer).toHaveAttribute('style', /scale\(2\.5\)/);

  const settings = page.getByRole('button', { name: 'Settings' });
  await settings.click();
  const panel = page.getByRole('dialog', { name: 'Settings' });
  const right = panel.getByRole('group', { name: 'Species panel' }).getByRole('button', { name: 'Right' });
  await right.click();
  await expect(right).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(side).toBe('right');
  await expect(layer).toHaveAttribute('style', /scale\(2\.5\)/);

  await page.reload();
  await expect(photo).toHaveAttribute('data-shown', 'true');
  expect(await side()).toBe('right');
});

test('Settings switches to dark at once, and Escape closes it and gives focus back', async () => {
  const settings = page.getByRole('button', { name: 'Settings' });
  const panel = page.getByRole('dialog', { name: 'Settings' });
  await settings.click();
  await panel.getByRole('button', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(settings).toBeFocused();

  await settings.click();
  await panel.getByRole('button', { name: 'Light' }).click();
  await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
  // A click on the empty middle of the header, outside the panel.
  await page.mouse.click(640, 28);
  await expect(panel).toHaveCount(0);
});

test('at phone width the header keeps the name and all of Logout', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const app of ['/upload/', '/tag/']) {
    await page.goto(app);
    const header = page.locator('header');
    const name = header.getByText('E2E Tester');
    await expect(name).toBeVisible();
    expect(await name.evaluate((e) => e.scrollWidth <= e.clientWidth), `${app} shows the whole name`).toBe(true);
    await expect(header.getByText('localhost')).toBeHidden();
    const bar = (await header.boundingBox())!;
    for (const button of [header.getByRole('button', { name: 'Logout' }), header.getByRole('button', { name: 'Settings' })]) {
      const b = (await button.boundingBox())!;
      expect(b.x + b.width, app).toBeLessThanOrEqual(390);
      expect(b.y + b.height, app).toBeLessThanOrEqual(bar.y + bar.height);
    }
    await header.getByRole('button', { name: 'Settings' }).click();
    const panel = (await page.getByRole('dialog', { name: 'Settings' }).boundingBox())!;
    expect(panel.x, app).toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width, app).toBeLessThanOrEqual(390);
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({ width: 1280, height: 900 });
});

test("a list longer than the window scrolls by itself, and the page stays put", async () => {
  await page.setViewportSize({ width: 1280, height: 200 });
  for (const [app, row] of [
    ['/upload/', 'upload-row'],
    ['/tag/', 'card-row'],
  ]) {
    await page.goto(app);
    await expect(page.getByTestId(row).first()).toContainText('photos');
    expect(await page.locator('main').evaluate((e) => e.scrollHeight > e.clientHeight), `${app} has a list to scroll`).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), app).toBe(0);
    await expect(page.locator('html')).toHaveCSS('overscroll-behavior-y', 'none');
  }
  await page.setViewportSize({ width: 1280, height: 900 });
});

test('old /simple/ and /classic/ paths go to the new apps', async () => {
  await page.goto('/simple/upload/');
  await expect(page).toHaveURL('/upload/');
  await page.goto('/classic/tag/');
  await expect(page).toHaveURL('/tag/');
});

test('a 100 MB video uploads while the page keeps answering', async () => {
  // A playable video with 100 MiB of media data after it, made here rather than committed.
  bigVideo = await makeFolder(page, SITE.id, 0, 30);
  const file = join(bigVideo.dir, 'VID_0100.MP4');
  copyFileSync(join(import.meta.dirname, '..', 'fixtures', VIDEOS[0]), file);
  const mdat = Buffer.alloc(100 * 2 ** 20);
  mdat.writeUInt32BE(mdat.length);
  mdat.write('mdat', 4);
  appendFileSync(file, mdat);
  await page.addInitScript(() => {
    const w = window as unknown as { longest: number };
    w.longest = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.longest = Math.max(w.longest, e.duration);
    }).observe({ type: 'longtask', buffered: true });
  });
  // Playwright reads every request's body into one string while any route is on, and 100 MB overflows it.
  await page.context().unrouteAll({ behavior: 'wait' });
  await chooseFolder(bigVideo, '1 video found');
  await answerQuestions(bigVideo);
  await expect(page.getByTestId('saved')).toHaveText('The video is uploaded',{ timeout: 30_000 });
  await page.context().route(SPECIES_PICTURES, (route) => route.abort());
  // Uploading the video as bytes held the main thread for about 5 s here, and minutes at 200 MB.
  expect(await page.evaluate(() => (window as unknown as { longest: number }).longest)).toBeLessThan(1000);
});

test('adds a site of its own with typed coordinates, uploads there, and the picker offers it next time', async () => {
  const { code, password } = person();
  const id = `${code}-creek-bend`;
  await chooseFolder(creek, '2 photos found');
  await expect(page.getByRole('heading', { name: 'Where was the camera?' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Sites' }).getByRole('button', { name: /Creek Bend/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Add a new site' }).click();

  await expect(page.getByRole('heading', { name: 'Add a new site' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Site name' }).fill('Creek Bend');
  await expect(page.getByText(`Site ID: ${id}`)).toBeVisible();
  const latitude = page.getByRole('textbox', { name: 'Latitude' });
  await latitude.fill('91');
  await page.getByRole('textbox', { name: 'Longitude' }).fill('-110.61942');
  await page.getByRole('button', { name: 'Add this site' }).click();
  await expect(latitude).toHaveAccessibleDescription('A number from -90 to 90, like 31.84213.');
  await latitude.fill('31.84213');
  await page.getByRole('button', { name: 'Add this site' }).click();

  await expect(page.getByRole('heading', { name: 'When were these photos collected?' })).toBeVisible();
  await page.getByRole('button', { name: /^From the folder name/ }).click();
  await page.getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByTestId('saved')).toHaveText('All 2 photos are uploaded', { timeout: 30_000 });
  await expect(page.getByText(`Creek Bend – ${id}`)).toBeVisible();

  const aws = new AwsClient({ accessKeyId: code, secretAccessKey: password, service: 's3', region: 'us-east-1' });
  const res = await aws.fetch(`http://localhost:8080/sparcd-next-${code}/deployments.csv`, { headers: { 'x-amz-content-sha256': EMPTY_SHA } });
  expect(res.status).toBe(200);
  const rows = (await res.text()).split('\n').filter((r) => r.startsWith(`${id}_`));
  expect(rows).toHaveLength(1);
  // The position exactly as typed, and no uncertainty: it isn't rounded.
  expect(rows[0]).toMatch(new RegExp(`^${id}_\\d{4}-\\d{2}-\\d{2},${id},Creek Bend,31\\.84213,-110\\.61942,,`));

  // Next time the folder name finds it, marked as the volunteer's own.
  await chooseFolder(creek, '2 photos found');
  const mine = page.getByRole('list', { name: 'Sites' }).getByRole('button', { name: /Creek Bend/ });
  await expect(mine).toContainText('Your site');
  await expect(mine).toContainText(id);
  await answerQuestions(creek, 'Creek Bend');
  await expect(page.getByText('2 photos were already uploaded before.')).toBeVisible({ timeout: 30_000 });
});

test('signs out, in every open tab', async () => {
  await page.goto('/upload/');
  await expect(page.getByRole('link', { name: 'Upload photos' })).toBeVisible();
  // A tab opened from this one starts with a copy of its sign-in.
  const [other] = await Promise.all([page.waitForEvent('popup'), page.evaluate(() => void window.open('/tag/'))]);
  await expect(other.getByRole('heading', { name: 'Uploads', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Logout' }).click();
  await expect(page.getByRole('textbox', { name: 'Login name' })).toBeVisible();
  await expect(other.getByRole('textbox', { name: 'Login name' })).toBeVisible();
  await other.reload();
  await expect(other.getByRole('textbox', { name: 'Login name' })).toBeVisible();
  await other.close();
  await page.goto('/tag/');
  await expect(page.getByRole('textbox', { name: 'Login name' })).toBeVisible();
});

const EMPTY_SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** Width and height from a JPEG's frame header. */
function jpegSize(jpeg: Buffer): [number, number] {
  for (let i = 2; i < jpeg.length; ) {
    const marker = jpeg[i + 1];
    if (marker >= 0xc0 && marker <= 0xc2) return [jpeg.readUInt16BE(i + 7), jpeg.readUInt16BE(i + 5)];
    i += 2 + jpeg.readUInt16BE(i + 2);
  }
  throw new Error('no frame header');
}

import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { makeFolder, type Folder } from './photos';
import { signIn, tagFromFilter, uploadFolder } from './tagging';

// The Explorer keeps its lists on this computer while a kept sign-in lasts (GATE.md, What a browser keeps). Ren uploads
// two photos and comes back to them. Each step builds on the one before.
test.describe.configure({ mode: 'serial' });

let page: Page;
let folder: Folder;
let upload: string;

const photos = (p: Page) => p.locator('.rowcount');
const update = (p: Page) => p.getByRole('button', { name: 'Update', exact: true });
const kept = (p: Page) => p.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));

/** People's lists storage sent whole, by file name, from now on. One that hadn't changed isn't in it, nor are the lab's settings, read on every visit. */
function downloads(p: Page): string[] {
  const names: string[] = [];
  p.on('response', (r) => {
    const path = new URL(r.url()).pathname;
    const name = path.split('/').pop()!;
    if (r.request().method() === 'GET' && r.status() === 200 && name.endsWith('.csv') && !path.startsWith('/sparcd-next-settings/')) names.push(name);
  });
  return names;
}

/** Whose lists the computer keeps, the last check it knows of, and each list's version. `owner` hands them to someone else. */
const inside = (p: Page, owner?: string) =>
  p.evaluate(
    (owner) =>
      new Promise((resolve) => {
        const open = indexedDB.open('sparcd-next-explorer-lists');
        open.onsuccess = () => {
          const tx = open.result.transaction(['owner', 'files'], 'readwrite');
          if (owner) tx.objectStore('owner').put(owner, 'owner');
          const [who, checked, files] = [tx.objectStore('owner').get('owner'), tx.objectStore('owner').get('checked'), tx.objectStore('files').getAll()];
          tx.oncomplete = () => {
            open.result.close();
            resolve({ owner: who.result, checked: checked.result, files: files.result.map((f) => f.etag) });
          };
        };
      }),
    owner,
  );

async function tag(p: Page, n: number, name: string) {
  const tagger = await p.context().newPage();
  await tagger.goto(upload);
  await tagFromFilter(tagger, n, name);
  await expect(tagger.locator('[data-save-status]')).toHaveText('Saved ✓');
  await tagger.close();
}

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext()).newPage();
  folder = await makeFolder(page, 'second-visit', 2, 10);
});

test.afterAll(async () => {
  await page.context().close();
  rmSync(dirname(folder.dir), { recursive: true, force: true });
});

test('a second visit shows the photos before any list arrives, and downloads none that is the same', async () => {
  test.setTimeout(120_000);
  await uploadFolder(page, 'returner', folder);
  upload = page.url();
  await page.goto('/explore/');
  await page.getByRole('tab', { name: 'Photos' }).click();
  await expect(photos(page)).toHaveText('2 photos');
  await expect(update(page)).toBeEnabled();

  let letGo = () => {};
  const held = new Promise<void>((resolve) => (letGo = resolve));
  await page.context().route('**/media.csv', async (route) => {
    await held;
    await route.continue();
  });
  const sent = downloads(page);
  await page.reload();
  await page.getByRole('tab', { name: 'Photos' }).click();
  await expect(photos(page)).toHaveText('2 photos');
  await expect(page.getByRole('button', { name: 'Updating…' })).toBeDisabled();
  await expect(page.getByRole('progressbar', { name: 'Updating' })).toBeVisible();
  letGo();
  await expect(update(page)).toBeEnabled();
  await expect(page.getByRole('progressbar')).toHaveCount(0);
  await expect(page.getByText('Updated just now')).toBeVisible();
  expect(sent).toEqual([]);
  await page.context().unroute('**/media.csv');
});

test('Update brings a tag saved since, downloading only the tags', async () => {
  await tag(page, 1, 'Bobcat');
  await page.getByRole('tab', { name: 'Species' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Bobcat' })).toHaveCount(0);
  const sent = downloads(page);
  await update(page).click();
  await expect(page.getByRole('row').filter({ hasText: 'Bobcat' })).toHaveCount(1);
  await expect(update(page)).toBeEnabled();
  expect(sent).toEqual(['observations.csv']);
});

test('a tab writes nothing over what another sign-in has come to keep, and the next visit starts afresh', async () => {
  const taken = await inside(page, 'someone else');
  await tag(page, 2, 'Coyote');
  await update(page).click();
  await expect(page.getByRole('row').filter({ hasText: 'Coyote' })).toHaveCount(1);
  await expect(update(page)).toBeEnabled();
  expect(await inside(page)).toEqual(taken);
  const sent = downloads(page);
  await page.reload();
  await expect(update(page)).toBeEnabled();
  expect(sent.sort()).toEqual(['deployments.csv', 'media.csv', 'observations.csv']);
  await expect.poll(() => inside(page)).toMatchObject({ owner: expect.stringContaining('ren'), files: { length: 3 } });
});

test('a Logout in another app leaves none of it on the computer', async () => {
  expect(await kept(page)).toContain('sparcd-next-explorer-lists');
  const uploader = await page.context().newPage();
  await uploader.goto('/upload/');
  await uploader.getByRole('button', { name: 'Logout' }).click();
  await expect(page.getByRole('textbox', { name: 'Login name' })).toBeVisible();
  await expect.poll(() => kept(uploader)).not.toContain('sparcd-next-explorer-lists');
  await uploader.close();
});

test('nothing is kept for a sign-in that is not to be', async () => {
  await page.getByRole('checkbox', { name: 'Keep me signed in on this computer' }).uncheck();
  await signIn(page, 'returner');
  await expect(update(page)).toBeEnabled();
  expect(await kept(page)).not.toContain('sparcd-next-explorer-lists');
});

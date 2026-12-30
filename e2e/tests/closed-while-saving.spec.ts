import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { makeFolder } from './photos';
import { storedTags } from './stored';
import { photoShown, signIn, uploadFolder } from './tagging';

// A tab closed before a save's last answer: observations.csv is stored, and the page never learns how the rest went.
const who = 'hurried';
const computers: BrowserContext[] = [];

async function computer(browser: Browser): Promise<BrowserContext> {
  const c = await browser.newContext();
  await c.route(/^https:\/\/arizona\.box\.com\//, (route) => route.abort());
  computers.push(c);
  return c;
}

test.afterEach(async () => {
  for (const c of computers.splice(0)) await c.close();
});

async function start(browser: Browser, daysAgo: number) {
  const page = await (await computer(browser)).newPage();
  const folder = await makeFolder(page, 'owl-canyon', 3, daysAgo);
  await uploadFolder(page, who, folder);
  rmSync(dirname(folder.dir), { recursive: true, force: true });
  const href = page.url();
  const upload = /owl-canyon_\d{4}-\d{2}-\d{2}/.exec(href)![0];
  return { page, href, tags: () => storedTags(who, upload, 1) };
}

/** Closes the tab, answering "Leave site?" with Leave. */
async function closeTab(page: Page) {
  page.on('dialog', (d) => void d.accept());
  const gone = page.waitForEvent('close');
  await page.close({ runBeforeUnload: true });
  await gone;
}

const saved = (page: Page) => expect(page.locator('[data-save-status=saved]').first()).toBeAttached();
const tagged = (page: Page, n: number) => expect(page.getByTestId('progress')).toContainText(`${n} / 3 tagged`);

test('a tag taken off on another computer stays off when the first computer opens the upload again', async ({ browser }) => {
  const { page: one, href, tags } = await start(browser, 70);
  await one.route('**/datapackage.json*', () => {});
  const last = one.waitForRequest('**/datapackage.json*');
  await one.keyboard.press('y');
  await last;
  expect(await tags()).toBe('Canis latrans 1');
  await closeTab(one);

  const two = await (await computer(browser)).newPage();
  await two.goto(href);
  await signIn(two, who);
  await photoShown(two, 2);
  await two.keyboard.press('ArrowLeft');
  await photoShown(two, 1);
  await two.getByRole('button', { name: 'Remove Coyote from this photo' }).click();
  await saved(two);
  expect(await tags()).toBe('');

  const again = await computers[0].newPage();
  await again.goto(href);
  await tagged(again, 0);
  await photoShown(again, 1);
  // A tag it still held would be saved with this one.
  await again.keyboard.press('ArrowRight');
  await photoShown(again, 2);
  await again.keyboard.press('p');
  await saved(again);
  expect(await tags()).toBe('');
});

for (const [file, daysAgo] of [['datapackage.json', 80], ['observations.csv', 90]] as const)
  test(`a second species added while the first saves is kept without a question, with no answer for ${file}`, async ({ browser }) => {
    const { page, href, tags } = await start(browser, daysAgo);
    await page.route(`**/${file}*`, async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      await route.fetch();
    });
    await page.keyboard.press('y');
    await expect.poll(tags).toBe('Canis latrans 1');
    await photoShown(page, 2);
    await page.keyboard.press('ArrowLeft');
    await photoShown(page, 1);
    await page.keyboard.press('p');
    await expect(page.getByRole('button', { name: 'Remove Puma from this photo' })).toBeVisible();
    await closeTab(page);

    const again = await computers[0].newPage();
    await again.goto(href);
    await expect.poll(tags).toBe('Canis latrans 1, Puma concolor 1');
    await saved(again);
    await expect(again.getByRole('dialog')).toHaveCount(0);
  });

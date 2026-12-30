import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { makeFolder } from './photos';
import { correctFirstTime, storedTable, storedTags } from './stored';
import { photoShown, signIn, uploadFolder } from './tagging';

// An upload left open in one tab or on one computer, and tagged in another since.
const who = 'twoPages';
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

/** Uploads three photos of its own, open on photo 1. */
async function start(browser: Browser, daysAgo: number) {
  const page = await (await computer(browser)).newPage();
  const folder = await makeFolder(page, 'owl-canyon', 3, daysAgo);
  await uploadFolder(page, who, folder);
  rmSync(dirname(folder.dir), { recursive: true, force: true });
  const href = page.url();
  const upload = /owl-canyon_\d{4}-\d{2}-\d{2}/.exec(href)![0];
  return { page, href, tags: (n: number) => storedTags(who, upload, n), upload };
}

const saved = (page: Page) => expect(page.locator('[data-save-status=saved]').first()).toBeAttached();
const asks = (page: Page) => page.getByRole('dialog', { name: 'Which tags are right?' });

test('two tabs: tags saved in one are not replaced by the other, opened before, until the person picks', async ({ browser }) => {
  const { page: first, href, tags } = await start(browser, 40);
  const second = await first.context().newPage();
  await second.goto(href);
  await photoShown(second, 1);
  await first.bringToFront();
  await first.keyboard.press('y');
  await photoShown(first, 2);
  await saved(first);

  await second.bringToFront();
  await second.keyboard.press('p');
  await photoShown(second, 2);
  await second.keyboard.press('l');
  await expect(asks(second)).toBeVisible();
  // Another key, or Enter, picks nothing.
  await second.keyboard.press('Enter');
  await expect(asks(second).getByRole('definition')).toHaveText(['Coyote', 'Puma']);
  expect([await tags(1), await tags(2)]).toEqual(['Canis latrans 1', 'Lynx rufus 1']);

  await asks(second).getByRole('button', { name: "Use this computer's" }).click();
  await expect.poll(() => tags(1)).toBe('Puma concolor 1');
  await second.keyboard.press('Control+z');
  await photoShown(second, 1);
  await expect(second.getByTestId('receipt')).toHaveText('Undone');
  await expect.poll(() => tags(1)).toBe('Canis latrans 1');
  await saved(second);
  await expect(asks(second)).toHaveCount(0);
});

test('two computers: a photo tagged Human on one stays private when the other tags it', async ({ browser }) => {
  const { page: one, href, tags, upload } = await start(browser, 50);
  const two = await (await computer(browser)).newPage();
  await two.goto(href);
  await signIn(two, who);
  await photoShown(two, 1);
  await one.keyboard.press('/');
  await one.keyboard.type('human');
  await one.keyboard.press('Enter');
  await photoShown(one, 2);
  await saved(one);

  const open = async () => (await storedTable(who, 'media.csv')).filter((m) => m.deploymentID === upload && m.filePublic === 'true').length;
  expect(await open()).toBe(2);
  await two.keyboard.press('y');
  await expect(asks(two)).toBeVisible();
  expect([await tags(1), await open()]).toEqual(['Homo sapiens 1', 2]);
  await asks(two).getByRole('button', { name: 'Keep the saved tags' }).click();
  await photoShown(two, 2);
  await two.keyboard.press('y');
  await expect.poll(() => tags(2)).toBe('Canis latrans 1');
  expect([await tags(1), await open()]).toEqual(['Homo sapiens 1', 2]);
});

test('leaving right after tagging asks first, then goes on', async ({ browser }) => {
  const { page: first, href, tags } = await start(browser, 60);
  const second = await first.context().newPage();
  await second.goto(href);
  await photoShown(second, 1);
  await first.bringToFront();
  await first.keyboard.press('y');
  await photoShown(first, 2);
  await saved(first);

  await second.bringToFront();
  await second.keyboard.press('p');
  await second.getByRole('link', { name: 'Back to uploads' }).click();
  await asks(second).getByRole('button', { name: "Use this computer's" }).click();
  await expect(second.getByRole('link', { name: 'Tag photos' })).toBeVisible();
  expect(await tags(1)).toBe('Puma concolor 1');
});

test("a page left open while a photo's time was corrected saves its tag at the corrected time", async ({ browser }) => {
  const { page, upload } = await start(browser, 65);
  const time = await correctFirstTime(who, upload);
  await page.keyboard.press('y');
  await saved(page);
  const rows = (await storedTable(who, 'observations.csv')).filter((o) => o.deploymentID === upload);
  expect(rows.map((o) => [o.eventStart, o.eventEnd])).toEqual([[time, time]]);
});

/** Opens the queue at this upload in a tab of its own, tags photo 1 in the first tab, and leaves the queue's tab in front. */
async function older(first: Page, href: string): Promise<Page> {
  const queue = await first.context().newPage();
  await queue.goto('/tag/');
  await queue.getByRole('link', { name: 'Tag photos' }).click();
  await photoShown(queue, 1);
  await first.bringToFront();
  await first.goto(href);
  await photoShown(first, 1);
  await first.keyboard.press('y');
  await photoShown(first, 2);
  await saved(first);
  await queue.bringToFront();
  return queue;
}
const focused = (page: Page) => page.evaluate(() => document.activeElement?.textContent);

test('Enter on Next, then again as the question opens, does not go on without an answer', async ({ browser }) => {
  test.setTimeout(90_000);
  // The queue opens the newest upload first, then this one.
  await start(browser, 75);
  const { page: first, href, tags } = await start(browser, 5);
  const queue = await older(first, href);
  for (const n of [2, 3]) {
    await queue.keyboard.press('ArrowRight');
    await photoShown(queue, n);
    await queue.keyboard.press('l');
  }
  await photoShown(queue, 1);
  await saved(queue);
  await queue.keyboard.press('p');
  await expect(queue.getByRole('button', { name: /^Next:/ })).toBeFocused();
  await queue.keyboard.press('Enter');
  await expect(asks(queue)).toBeVisible();
  await expect(queue.getByRole('dialog', { name: 'Saving' })).toHaveCount(0);
  expect(await focused(queue)).toBe('Which tags are right?');
  await queue.keyboard.press('Enter');
  await queue.keyboard.press('Shift+Tab');
  expect(await focused(queue)).toBe("Use this computer's");
  await queue.keyboard.press('Enter');
  await expect(asks(queue)).toHaveCount(0);
  await expect(queue.getByText('Upload 2 of')).toBeVisible();
  expect(await tags(1)).toBe('Puma concolor 1');
});

test("the browser's Back waits for the answer, and goes only where it was last asked to", async ({ browser }) => {
  const { page: first, href, tags } = await start(browser, 10);
  const second = await first.context().newPage();
  await second.goto('/tag/');
  await second.evaluate((h) => void (location.hash = h), href.slice(href.indexOf('#')));
  await photoShown(second, 1);
  await first.bringToFront();
  await first.keyboard.press('y');
  await photoShown(first, 2);
  await saved(first);
  await second.bringToFront();
  await second.keyboard.press('p');
  await expect(asks(second)).toBeVisible();
  const home = second.getByRole('link', { name: 'Tag photos' });
  await second.goBack();
  await expect(second).not.toHaveURL(/#card=/);
  await expect(asks(second)).toBeVisible();
  await expect(home).toHaveCount(0);
  // Forward again: the upload stays, whatever Back asked before.
  await second.goForward();
  await expect(second).toHaveURL(/#card=/);
  await asks(second).getByRole('button', { name: 'Keep the saved tags' }).click();
  await expect(asks(second)).toHaveCount(0);
  await expect(second.getByRole('region', { name: 'Photo' })).toBeVisible();
  await second.goBack();
  await expect(home).toBeVisible();
  expect(await tags(1)).toBe('Canis latrans 1');
});

test('the question opens over the Share dialog, and Esc or an answer leaves that open', async ({ browser }) => {
  const { page: first, href } = await start(browser, 15);
  const second = await first.context().newPage();
  await second.goto(href);
  await photoShown(second, 1);
  await first.bringToFront();
  await first.keyboard.press('y');
  await photoShown(first, 2);
  await saved(first);
  await second.bringToFront();
  await second.keyboard.press('p');
  await second.getByRole('button', { name: 'Share', exact: true }).click();
  const share = second.getByRole('dialog', { name: 'Share for tagging' });
  await share.getByRole('button', { name: 'Create link' }).click();
  await expect(asks(second)).toBeVisible();
  expect(await focused(second)).toBe('Which tags are right?');
  await second.keyboard.press('Escape');
  await expect(share).toBeVisible();
  await expect(asks(second)).toBeVisible();
  await asks(second).getByRole('button', { name: "Use this computer's" }).click();
  await expect(asks(second)).toHaveCount(0);
  expect(await share.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await share.getByRole('button', { name: 'Create link' }).click();
  await expect(share.getByLabel('Share link')).toHaveCount(1);
  await second.keyboard.press('Escape');
  await expect(share).toHaveCount(0);
  await expect(second.getByRole('button', { name: 'Share', exact: true })).toBeFocused();
});

for (const [answer, daysAgo] of [['Keep the saved tags', 25], ["Use this computer's", 35]] as const)
  test(`photos tagged together, one of them tagged elsewhere since: the line and Undo are for what was done, after "${answer}"`, async ({ browser }) => {
    const { page: first, href, tags } = await start(browser, daysAgo);
    const second = await first.context().newPage();
    await second.goto(href);
    await photoShown(second, 1);
    await first.bringToFront();
    await first.keyboard.press('y');
    await photoShown(first, 2);
    await saved(first);
    await second.bringToFront();
    await second.getByRole('button', { name: 'All photos', exact: true }).click();
    await second.getByRole('button', { name: 'Select', exact: true }).click();
    await second.getByRole('button', { name: /^Select all/ }).click();
    await second.getByRole('button', { name: /^Tag selected/ }).click();
    await second.keyboard.press('p');
    await expect(asks(second)).toBeVisible();
    await expect(second.getByTestId('grid-receipt')).toHaveCount(0);
    await asks(second).getByRole('button', { name: answer }).click();
    await expect(asks(second)).toHaveCount(0);
    await expect(second.getByTestId('grid-receipt')).toHaveCount(0);

    await second.getByRole('list', { name: 'All photos' }).getByRole('button', { name: /^Photo 2/ }).click();
    await photoShown(second, 2);
    if (answer === "Use this computer's") await second.keyboard.press('Control+z');
    await second.keyboard.press('Control+z');
    await expect(second.getByTestId('progress')).toContainText('1 / 3 tagged');
    await expect(second.getByRole('button', { name: 'Undo' })).toBeDisabled();
    await saved(second);
    expect([await tags(1), await tags(2), await tags(3)]).toEqual(['Canis latrans 1', '', '']);
  });

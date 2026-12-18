import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { makeFolder, type Folder } from './photos';
import { photoShown, uploadFolder } from './tagging';

// What's tagged on the photo stays in view while the species scroll, beside the photo and under it.
test.describe.configure({ mode: 'serial' });

let page: Page;
let folder: Folder;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.context().route(/^https:\/\/arizona\.box\.com\//, (route) => route.abort());
  folder = await makeFolder(page, 'owl-canyon', 2, 25);
});

test.afterAll(async () => {
  await page?.close();
  if (folder) rmSync(dirname(folder.dir), { recursive: true, force: true });
});

const tags = () => page.getByTestId('on-photo');
const all = () => page.getByRole('group', { name: 'All species' }).getByRole('button');

/** On top at its middle, so nothing scrolled past covers it. */
const onTop = (l: Locator) =>
  l.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  });

test('beside the photo, a species clicked far down the list shows at the top, with its count', async () => {
  test.setTimeout(120_000);
  await uploadFolder(page, 'inView', folder);
  await page.getByRole('checkbox', { name: 'Next photo after tagging' }).uncheck();
  await expect(tags()).toContainText('No tags yet');
  const empty = (await tags().boundingBox())!;

  const last = all().last();
  const name = (await last.getAttribute('title'))!.replace(/ \(.*/, '');
  await last.scrollIntoViewIfNeeded();
  const before = (await last.boundingBox())!;
  await last.click();
  await expect(tags()).toContainText(name);
  await expect(tags()).toBeInViewport({ ratio: 1 });
  expect(await onTop(tags())).toBe(true);
  // The first tag leaves the species where they were, so a second click lands on the same one.
  expect((await tags().boundingBox())!.height).toBe(empty.height);
  expect((await last.boundingBox())!.y).toBe(before.y);

  await tags().getByRole('button', { name: 'One more' }).click();
  await expect(tags().getByRole('textbox', { name: `Count of ${name}` })).toHaveValue('2');
});

test('a species reached with Shift+Tab comes out from under it', async () => {
  const rows = all();
  const at = (await rows.count()) - 8;
  // Right under the box, so the row before it is hidden behind.
  await rows.nth(at).evaluate((el) => {
    const box = document.querySelector('[data-testid=on-photo]')!.getBoundingClientRect();
    el.closest('aside')!.scrollBy(0, el.getBoundingClientRect().top - box.bottom);
  });
  await rows.nth(at).evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
  await page.keyboard.press('Shift+Tab');
  await expect(rows.nth(at - 1)).toBeFocused();
  expect(await onTop(rows.nth(at - 1))).toBe(true);
});

test('under the photo, on a phone, it stays at the top as the page scrolls', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await photoShown(page, 1);
  await all().last().scrollIntoViewIfNeeded();
  await expect(page.getByRole('region', { name: 'Photo' })).not.toBeInViewport();
  await expect(tags()).toBeInViewport({ ratio: 1 });
  expect(await onTop(tags())).toBe(true);
});

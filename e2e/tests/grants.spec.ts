import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { makeFolder, type Folder } from './photos';
import { signIn, tagFromFilter, uploadFolder } from './tagging';

// Oda uploads at Owl Canyon, in the North Slope, and at Juniper Draw, in the East Range. Tam, a Tagger, is given Owl
// Canyon and Pat, a partner, the East Range (person.ts). Each step builds on the one before.
test.describe.configure({ mode: 'serial' });

const folders: Folder[] = [];

/** A page in its own context, so each person keeps their own sign-in. */
async function fresh(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.context().route(/^https:\/\/arizona\.box\.com\//, (route) => route.abort());
  return page;
}

test.afterAll(() => {
  for (const f of folders) rmSync(dirname(f.dir), { recursive: true, force: true });
});

test('Oda uploads at a site in each of two areas', async ({ browser }) => {
  test.setTimeout(120_000);
  for (const site of ['owl-canyon', 'juniper-draw']) {
    const page = await fresh(browser);
    const folder = await makeFolder(page, site, 2, 10);
    folders.push(folder);
    await uploadFolder(page, 'areaOwner', folder);
    await page.context().close();
  }
});

test('Tam, a Tagger given Owl Canyon, sees and tags only the uploads there, and a key set there holds in a fresh browser', async ({ browser }) => {
  const tam = await fresh(browser);
  await tam.goto('/upload/');
  await signIn(tam, 'tagger');
  await expect(tam.getByTestId('view-only')).toHaveText(/^This login is for tagging the lab's photos, not uploading\./);

  await tam.goto('/tag/');
  const rows = tam.getByTestId('lab-row');
  // An earlier run's Oda, on storage kept from before, is listed too.
  const odas = rows.filter({ hasText: 'Oda' });
  await expect(odas.first()).toContainText('Owl Canyon');
  await expect(rows.filter({ hasNotText: 'Owl Canyon' })).toHaveCount(0);
  await odas.first().getByRole('link').click();
  await tagFromFilter(tam, 1, 'Bobcat');
  await expect(tam.locator('[data-save-status]')).toHaveText('Saved ✓');

  const keys = tam.getByRole('dialog', { name: 'Keys' });
  await tam.getByRole('button', { name: 'Keys', exact: true }).click();
  await keys.getByRole('textbox', { name: 'Filter species' }).fill('Jaguar');
  await keys.getByRole('button', { name: 'Set key for Jaguar' }).click();
  const saved = tam.waitForResponse((r) => r.url().endsWith('/tagger-keys.json') && r.request().method() === 'PUT' && r.ok());
  await tam.keyboard.press('1');
  await saved;
  const upload = tam.url();
  await tam.context().close();

  const later = await fresh(browser);
  await later.goto(upload);
  await signIn(later, 'tagger');
  await later.getByRole('button', { name: 'Keys', exact: true }).click();
  const jaguar = later.getByRole('dialog', { name: 'Keys' }).getByRole('listitem').filter({ has: later.getByText('Jaguar', { exact: true }) });
  await expect(jaguar.locator('kbd')).toHaveText(['1']);
  await later.context().close();
});

test('Pat, a partner given the East Range, sees only it in the Explorer, and the Uploader and the Tagger say the login is for viewing', async ({ browser }) => {
  const pat = await fresh(browser);
  await pat.goto('/upload/');
  await signIn(pat, 'partner');
  await expect(pat.getByTestId('view-only')).toHaveText(/^This login is for viewing the lab's data, not uploading\./);
  await pat.goto('/tag/');
  await expect(pat.getByTestId('view-only')).toHaveText(/^This login is for viewing the lab's data, not tagging\./);

  await pat.goto('/explore/');
  await pat.getByRole('tab', { name: 'Locations' }).click();
  await expect(pat.getByRole('row').filter({ hasText: 'Juniper Draw' })).toHaveCount(1);
  await expect(pat.getByRole('row').filter({ hasText: 'Owl Canyon' })).toHaveCount(0);
  await pat.context().close();
});

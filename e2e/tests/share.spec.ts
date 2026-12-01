import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page, type Response } from '@playwright/test';
import { AwsClient } from 'aws4fetch';
import { makeFolder, type Folder } from './photos';
import { person, type Role } from './person';

// Ana shares an upload with Ben, Ben tags in it, and Ana takes his tags. Each step builds on the one before.
test.describe.configure({ mode: 'serial' });

const SPECIES_PICTURES = /^https:\/\/arizona\.box\.com\//;
const EMPTY_SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const DROP = /^\/sparcd-next-[a-z0-9]+\/shared\/[a-z2-7]{26}\/tags\/[a-z0-9]+\.csv$/;

let ana: Page;
let ben: Page;
let folder: Folder;
let link: string;
const drops: Response[] = [];

test.beforeAll(async ({ browser }) => {
  // Two contexts, so each keeps its own sign-in.
  ana = await (await browser.newContext()).newPage();
  ben = await (await browser.newContext()).newPage();
  for (const page of [ana, ben]) await page.context().route(SPECIES_PICTURES, (route) => route.abort());
  await ana.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  ben.on('response', (r) => DROP.test(new URL(r.url()).pathname) && drops.push(r));
  folder = await makeFolder(ana, 'owl-canyon', 3, 12);
});

test.afterAll(async () => {
  await ana?.context().close();
  await ben?.context().close();
  if (folder) rmSync(dirname(folder.dir), { recursive: true, force: true });
});

async function signIn(page: Page, role: Role) {
  const { code, password } = person(role);
  await page.getByRole('textbox', { name: 'Login name' }).fill(code);
  await page.getByRole('textbox', { name: 'Password' }).fill(password);
  await page.getByRole('button', { name: 'Connect' }).click();
}

async function photoShown(page: Page, n: number) {
  await expect(page.getByRole('img', { name: `Photo ${n}`, exact: true })).toHaveClass(/opacity-100/);
  await expect(page.getByRole('region', { name: 'Photo' })).toHaveAttribute('data-shown', 'true');
}

async function tagFromFilter(page: Page, n: number, name: string) {
  await photoShown(page, n);
  await page.keyboard.press('/');
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('receipt')).toContainText(`${name} on photo ${n}`);
}

const helper = () => person('helper').code;

test('Ana uploads three photos and makes a share link for them', async () => {
  await ana.goto('/upload/');
  await signIn(ana, 'owner');
  await ana.goto('/upload/#send');
  await ana.locator('input[aria-label="Folder of photos"]').setInputFiles(folder.dir);
  await expect(ana.getByTestId('found')).toHaveText('3 photos found');
  await ana.getByRole('button', { name: 'Next' }).click();
  await ana.getByRole('list', { name: 'Sites' }).getByRole('button').first().click();
  await ana.getByRole('button', { name: /^From the folder name/ }).click();
  await ana.getByRole('button', { name: 'Finish' }).click();
  await expect(ana.getByTestId('saved')).toHaveText('All 3 photos are uploaded', { timeout: 60_000 });
  await ana.getByRole('link', { name: 'Tag them now' }).click();
  await photoShown(ana, 1);

  await ana.getByRole('button', { name: 'Share' }).click();
  const dialog = ana.getByRole('dialog', { name: 'Share for tagging' });
  await expect(dialog).toContainText('Anyone with this link can see these photos for 7 days, without signing in.');
  await expect(dialog).toContainText("Only photos you've tagged Human are left out.");
  await expect(dialog.getByRole('textbox', { name: 'Share link' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Create link' }).click();
  await expect(dialog).toContainText('New link. Works until');
  link = await dialog.getByRole('textbox', { name: 'Share link' }).inputValue();
  expect(link).toMatch(/^http:\/\/localhost:8080\/tag\/#share=http%3A%2F%2Flocalhost%3A8080%2Fsparcd-next-ana[0-9a-f]+%2Fshared%2F/);
  await dialog.getByRole('button', { name: 'Copy' }).click();
  await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await ana.evaluate(() => navigator.clipboard.readText())).toBe(link);
  await ana.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // Opened again, the dialog lists the link already made.
  await ana.getByRole('button', { name: 'Share' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Share link' })).toHaveCount(1);
  await ana.keyboard.press('Escape');
});

test("Ana's own link is refused", async () => {
  await ana.goto(link);
  await expect(ana.getByText('This link is to your own photos.')).toBeVisible();
  await expect(ana.getByRole('region', { name: 'Photo' })).toHaveCount(0);
});

test('Ben opens the link, signs in, and it still opens the shared photos, where he tags two', async () => {
  await ben.goto(link);
  await expect(ben.getByText('Sign in to open the upload shared with you.')).toBeVisible();
  await signIn(ben, 'helper');
  await expect(ben.getByText(/^Shared by Ana\. The link works until /)).toBeVisible();
  await expect(ben.getByRole('button', { name: 'Share' })).toHaveCount(0);
  await tagFromFilter(ben, 1, 'Bobcat');
  await tagFromFilter(ben, 2, 'Coyote');
  await expect(ben.getByTestId('progress')).toContainText('2 / 3 tagged');
  await expect(ben.locator('[data-save-status]')).toHaveText('Saved ✓');
  // Every save also writes Ben's whole tags file into Ana's drop box.
  await expect.poll(() => drops.length).toBeGreaterThan(0);
  await Promise.all(drops.map((r) => r.finished()));
  expect(drops.map((r) => [r.request().method(), r.status()])).toEqual(drops.map(() => ['PUT', 200]));
});

test("Ben's Home lists the upload under Shared with you, apart from his own", async () => {
  await ben.getByRole('link', { name: 'Back to uploads' }).click();
  await expect(ben.getByRole('heading', { name: 'Uploads', exact: true })).toBeVisible();
  await expect(ben.getByTestId('card-row')).toHaveCount(0);
  await expect(ben.getByRole('link', { name: 'Tag photos' })).toHaveCount(0);
  const shared = ben.getByTestId('shared-row');
  await expect(shared).toHaveCount(1);
  await expect(shared).toContainText("Ana's photos – North Slope");
  await expect(shared).toContainText('You tagged 2 of 3 photos');
  await shared.getByRole('link', { name: 'Tag →' }).click();
  await expect(ben.getByText(/^Shared by Ana\./)).toBeVisible();
  await expect(ben.getByTestId('progress')).toContainText('2 / 3 tagged');
});

test("Ana sees Ben's tags on Home, and the photos still count as untagged", async () => {
  await ana.goto('/tag/');
  const row = ana.getByTestId('card-row');
  // Ben's last tags file goes up just after his last save; Home reads it on load.
  await expect(async () => {
    await ana.reload();
    await expect(row.getByTestId('helpers')).toHaveText(`${helper()} tagged 2, all waiting for you`, { timeout: 2000 });
  }).toPass();
  await expect(row).toContainText('3 left');
});

test("Ana uses Ben's tags on one photo, then on the rest at once, and they count as tagged", async () => {
  await ana.getByTestId('card-row').getByRole('link').click();
  await photoShown(ana, 1);
  const offers = ana.getByRole('list', { name: "Others' tags on this photo" });
  await expect(offers).toContainText(`${helper()}: Bobcat`);
  const all = ana.getByRole('button', { name: `Use ${helper()}'s tags on 2 untagged photos` });
  await expect(all).toBeVisible();

  await offers.getByRole('button', { name: 'Use these' }).click();
  await expect(ana.getByTestId('receipt')).toContainText(`Used ${helper()}'s tags on photo 1`);
  await expect(ana.getByTestId('progress')).toContainText('1 / 3 tagged');
  // It moved on to photo 2, which Ben also tagged.
  await photoShown(ana, 2);
  await expect(offers).toContainText(`${helper()}: Coyote`);

  await ana.getByRole('button', { name: `Use ${helper()}'s tags on 1 untagged photo` }).click();
  await expect(ana.getByTestId('progress')).toContainText('2 / 3 tagged');
  await expect(offers).toHaveCount(0);
  await expect(ana.getByRole('button', { name: /^Use .*'s tags on/ })).toHaveCount(0);
  await expect(ana.locator('[data-save-status]')).toHaveText('Saved ✓');

  await ana.reload();
  await expect(ana.getByTestId('progress')).toContainText('2 / 3 tagged');
  await ana.getByRole('link', { name: 'Back to uploads' }).click();
  await expect(ana.getByTestId('card-row')).toContainText('1 left');

  // They are Ana's rows now, credited to Ben.
  const { code, password } = person('owner');
  const aws = new AwsClient({ accessKeyId: code, secretAccessKey: password, service: 's3', region: 'us-east-1' });
  const res = await aws.fetch(`http://localhost:8080/sparcd-next-${code}/observations.csv`, { headers: { 'x-amz-content-sha256': EMPTY_SHA } });
  const [header, ...rows] = (await res.text()).trim().split('\n').map((l) => l.split(','));
  const col = (name: string) => header.indexOf(name);
  expect(rows.map((r) => [r[col('observationID')].split('-')[1], r[col('scientificName')], r[col('classifiedBy')]])).toEqual([
    [code, 'Lynx rufus', helper()],
    [code, 'Canis latrans', helper()],
  ]);
});

import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { AwsClient } from 'aws4fetch';
import { openAdmin } from '../../apps/gate/cli.mjs';
import { ORIGIN, localGateEnv } from '../../apps/gate/local/up.mjs';
import { makeFolder, type Folder } from './photos';
import { person } from './person';
import { signIn, uploadFolder } from './tagging';

// Rae, an admin, archives Rio's upload while Rio is about to add the same folder to it again (GATE.md, Removed uploads).
// It leaves Rio's lists, the Uploader sends nothing into it, and it comes back as it was.
test.describe.configure({ mode: 'serial' });

let rio: Page;
let rae: Page;
let folder: Folder;
const errors: string[] = [];

/** Rio's upload in Admin, found by login, as an earlier run's Rio may be on the same storage. */
const rioRow = () => rae.getByTestId('upload-row');
const findRio = () => rae.getByLabel('Find an upload by site, person or date').fill(person('remover').code);

/** Whether the gate takes Rae for an admin yet: it re-reads people every 5 s. */
async function raeIsAdmin(): Promise<boolean> {
  const { code, password } = person('clerk');
  const aws = new AwsClient({ accessKeyId: code, secretAccessKey: password, service: 's3', region: 'us-east-1' });
  const res = await aws.fetch(`${ORIGIN}/-/whoami`, { headers: { 'x-amz-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' } });
  return res.ok && (await res.json()).admin === true;
}

test.beforeAll(async ({ browser }) => {
  rio = await (await browser.newContext()).newPage();
  rae = await (await browser.newContext()).newPage();
  for (const p of [rio, rae]) p.on('pageerror', (e) => errors.push(e.message));
  folder = await makeFolder(rio, 'removed', 2, 20);
});

test.afterAll(async () => {
  for (const p of [rio, rae]) await p?.context().close();
  if (folder) rmSync(dirname(folder.dir), { recursive: true, force: true });
});

test('an upload archived while its owner is about to add to it takes no more photos', async () => {
  test.setTimeout(120_000);
  await uploadFolder(rio, 'remover', folder);
  await rio.goto('/upload/#send');
  await rio.locator('input[aria-label="Folder of photos"]').setInputFiles(folder.dir);
  await expect(rio.getByTestId('found')).toHaveText('2 photos found');
  await rio.getByRole('button', { name: 'Next' }).click();
  await rio.getByRole('list', { name: 'Sites' }).getByRole('button').first().click();
  await rio.getByRole('button', { name: /^From the folder name/ }).click();
  const finish = rio.getByRole('button', { name: 'Finish' });
  await expect(finish).toBeVisible();

  await openAdmin(localGateEnv()).setAdmin(person('clerk').code, true);
  await expect.poll(raeIsAdmin, { timeout: 30_000 }).toBe(true);
  await rae.goto('/admin/#uploads');
  await signIn(rae, 'clerk');
  await findRio();
  await expect(rioRow()).toHaveCount(1, { timeout: 15_000 });
  await rioRow().getByRole('button', { name: /^Archive / }).click();
  await rae.getByRole('dialog').getByRole('button', { name: 'Archive', exact: true }).click();
  const archived = rae.getByRole('region', { name: 'Archived uploads' });
  await expect(archived.getByTestId('upload-row')).toContainText('Rio · Archived by Rae on ');

  const sent: string[] = [];
  rio.on('request', (r) => r.method() === 'PUT' && sent.push(new URL(r.url()).pathname));
  await finish.click();
  await expect(rio.getByText(/^An admin archived your upload from /)).toBeVisible();
  await expect(finish).toHaveCount(0);
  expect(sent).toEqual([]);
});

test("it leaves its owner's lists, and comes back as it was", async () => {
  await rio.goto('/upload/');
  await expect(rio.getByTestId('summary')).toHaveText("You haven't uploaded any photos yet");
  await rio.goto('/tag/');
  await rio.getByRole('group', { name: 'Whose uploads' }).getByRole('button', { name: /^My uploads/ }).click();
  await expect(rio.getByText("You haven't uploaded any photos yet")).toBeVisible();

  await rioRow().getByRole('button', { name: /^Bring back / }).click();
  await rae.getByRole('dialog').getByRole('button', { name: 'Bring back', exact: true }).click();
  await expect(rae.getByRole('region', { name: 'Archived uploads' })).toHaveCount(0);
  await expect(rioRow()).toContainText('2 photos · 0 tagged');

  await rio.reload();
  await rio.getByRole('group', { name: 'Whose uploads' }).getByRole('button', { name: /^My uploads/ }).click();
  await expect(rio.getByText('2 untagged photos in your 1 upload')).toBeVisible();
  expect(errors).toEqual([]);
});

import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { AwsClient } from 'aws4fetch';
import { openAdmin } from '../../apps/gate/cli.mjs';
import { ORIGIN, localGateEnv } from '../../apps/gate/local/up.mjs';
import { person, type Role } from './person';
import { signIn } from './tagging';

const EMPTY_SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

async function gateAs(role: Role, path: string) {
  const { code, password } = person(role);
  const aws = new AwsClient({ accessKeyId: code, secretAccessKey: password, service: 's3', region: 'us-east-1' });
  const res = await aws.fetch(`${ORIGIN}${path}`, { headers: { 'x-amz-content-sha256': EMPTY_SHA } });
  return res.ok ? res.json() : null;
}

/** Signs an admin in on Admin's page for `tab`. */
async function openAs(browser: Browser, role: Role, tab: string): Promise<Page> {
  await openAdmin(localGateEnv()).setAdmin(person(role).code, true);
  // The gate re-reads people every 5 s.
  await expect.poll(async () => (await gateAs(role, '/-/whoami'))?.admin, { timeout: 30_000 }).toBe(true);
  const page = await (await browser.newContext()).newPage();
  await page.context().route(/^https:\/\/(arizona\.box|i\.imgur)\.com\//, (route) => route.abort());
  await page.goto(`/admin/#${tab}`);
  await signIn(page, role);
  return page;
}

test.afterAll(async () => {
  await openAdmin(localGateEnv()).putSettings([join(import.meta.dirname, '..', '..', 'apps', 'gate', 'settings-example', 'species.json')]);
});

const row = (page: Page, role: Role) => page.locator('main:not([hidden])').getByTestId('person-row').filter({ hasText: person(role).code });

test('photos taken to a day that is no real, full date are refused, and clearing it all means no limit', async ({ browser }) => {
  const page = await openAs(browser, 'manager', 'people');
  const dialog = page.getByRole('dialog');
  const to = dialog.getByLabel('to', { exact: true });
  const save = dialog.getByRole('button', { name: 'Save' });
  const dataTo = async () => (await gateAs('manager', '/-/admin/people')).find((p: { code: string }) => p.code === person('dated').code).dataTo;
  const type = async (keys: string) => {
    await to.focus();
    await page.keyboard.type(keys);
  };
  const refused = dialog.getByText("The last date isn't a full date. Give its month, day and four-digit year, or clear all of it.");

  // Into an empty field, where the browser reports no change.
  await row(page, 'dated').getByRole('button', { name: 'Access' }).click();
  await type('02312026');
  await save.click();
  await expect(refused).toBeVisible();
  await type('05302026');
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(await dataTo()).toBe('2026-05-30');

  // Over a date that is there, and with the year as two digits.
  for (const keys of ['0631', '111726']) {
    await row(page, 'dated').getByRole('button', { name: 'Access' }).click();
    await type(keys);
    await save.click();
    await expect(refused).toBeVisible();
    page.once('dialog', (d) => d.accept());
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
  }
  expect(await dataTo()).toBe('2026-05-30');

  await row(page, 'dated').getByRole('button', { name: 'Access' }).click();
  await to.focus();
  for (const part of ['Backspace', 'Tab', 'Backspace', 'Tab', 'Backspace']) await page.keyboard.press(part);
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(await dataTo()).toBeNull();

  await page.getByRole('button', { name: 'Add a person' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Dee');
  await dialog.getByLabel('Login name').fill(`${person('dated').code}x`);
  await type('06312026');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(refused).toBeVisible();
  await page.context().close();
});

test("a new password isn't lost to Back without asking, and its own buttons ask nothing", async ({ browser }) => {
  const page = await openAs(browser, 'relogger', 'species');
  const asked: string[] = [];
  page.on('dialog', (d) => {
    asked.push(d.message());
    void d.dismiss();
  });
  const password = page.getByTestId('password');
  const make = async (role: Role) => {
    await row(page, role).getByRole('button', { name: 'New password' }).click();
    await page.getByRole('button', { name: 'Make a new password' }).click();
    await expect(password).toBeVisible();
  };
  await page.getByRole('link', { name: 'People' }).click();

  await make('dated');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(password).toHaveCount(0);
  expect(asked).toEqual([]);

  // Her own: only the server command can make an admin another, so losing it locks her out.
  await make('relogger');
  const shown = await password.innerText();
  await page.goBack();
  await expect.poll(() => asked).toEqual(["Leave this password? It won't be shown again."]);
  await expect(password).toHaveText(shown);
  await expect(page).toHaveURL(/#people$/);

  await page.getByRole('dialog').getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('textbox', { name: 'Login name' }).fill(person('relogger').code);
  await page.getByRole('textbox', { name: 'Password' }).fill(shown);
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByRole('link', { name: 'People' })).toBeVisible();
  expect(asked).toHaveLength(1);
  await page.context().close();
});

test('a second species of type Unknown is refused, as its tags would read as the first’s', async ({ browser }) => {
  const page = await openAs(browser, 'manager', 'species');
  const dialog = page.getByRole('dialog');
  const stored = () => gateAs('manager', '/-/admin/settings/species.json');
  const before = await stored();
  await page.getByRole('button', { name: 'Add a species' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Unidentified bat');
  await dialog.getByLabel('Scientific name').fill('Chiroptera sp.');
  await dialog.getByLabel('Type').selectOption({ label: 'Unknown' });
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Only one species can have the type Unknown, and Unknown has it. Rename that one, or choose another type.');
  expect(await stored()).toEqual(before);
  await page.context().close();
});

test('a species archived to put another in its place says it still has the name, and gives it up once renamed', async ({ browser }) => {
  const page = await openAs(browser, 'manager', 'species');
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: 'Save' });
  await page.getByRole('button', { name: 'Archive Gila Monster' }).click();
  await dialog.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const add = async () => {
    await page.getByRole('button', { name: 'Add a species' }).click();
    await dialog.getByLabel('Name', { exact: true }).fill('Gila Monster');
    await dialog.getByLabel('Scientific name').fill('Heloderma suspectum cinctum');
    await save.click();
  };
  await add();
  await expect(dialog.getByRole('alert')).toHaveText('Gila Monster is the name of an archived species. Rename that one first.');
  page.once('dialog', (d) => d.accept());
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Edit Gila Monster' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Gila Monster (old)');
  await save.click();
  await expect(dialog).toHaveCount(0);
  await add();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('species-row').filter({ hasText: 'Heloderma suspectum cinctum' })).toBeVisible();
  await page.context().close();
});

test('the Overview shows a person paused or renamed since it was read, and stays loaded after a change of access', async ({ browser }) => {
  const page = await openAs(browser, 'manager', 'overview');
  const dialog = page.getByRole('dialog');
  let reads = 0;
  page.on('request', (r) => r.url().endsWith('/-/lab') && reads++);
  const change = async (button: string, yes: string, fill?: () => Promise<void>) => {
    await page.getByRole('link', { name: 'People' }).click();
    await row(page, 'dated').getByRole('button', { name: button, exact: true }).click();
    await fill?.();
    await dialog.getByRole('button', { name: yes, exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole('link', { name: 'Overview' }).click();
    // People lists the same person, until the Overview is on screen.
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  };
  await expect(row(page, 'dated')).toContainText('Active');
  reads = 0;
  await change('Access', 'Save', () => dialog.getByRole('radio', { name: /^Tagger/ }).check());
  await expect(row(page, 'dated')).toContainText('Active');
  expect(reads).toBe(0);
  await change('Pause', 'Pause');
  await expect(row(page, 'dated')).toContainText('Paused');
  expect(reads).toBe(1);
  await change('Resume', 'Resume');
  await expect(row(page, 'dated')).toContainText('Active');
  await change('Rename', 'Save', () => dialog.getByLabel('Name', { exact: true }).fill('Dorothy'));
  await expect(row(page, 'dated')).toContainText('Dorothy');
  await page.context().close();
});

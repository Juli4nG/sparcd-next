import { expect, type Page } from '@playwright/test';
import { person, type Role } from './person';
import type { Folder } from './photos';

export async function signIn(page: Page, role: Role) {
  const { code, password } = person(role);
  await page.getByRole('textbox', { name: 'Login name' }).fill(code);
  await page.getByRole('textbox', { name: 'Password' }).fill(password);
  await page.getByRole('button', { name: 'Connect' }).click();
}

export async function photoShown(page: Page, n: number) {
  await expect(page.getByRole('img', { name: `Photo ${n}`, exact: true })).toHaveClass(/opacity-100/);
  await expect(page.getByRole('region', { name: 'Photo' })).toHaveAttribute('data-shown', 'true');
}

export async function tagFromFilter(page: Page, n: number, name: string) {
  await photoShown(page, n);
  await page.keyboard.press('/');
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('strip').getByRole('button', { name: `Photo ${n}, tagged` })).toBeVisible();
}

/** Signs in, uploads the folder to `site`, or else the first one, and opens it in the Tagger. */
export async function uploadFolder(page: Page, role: Role, folder: Folder, site = '') {
  await page.goto('/upload/');
  await signIn(page, role);
  await page.goto('/upload/#send');
  await page.locator('input[aria-label="Folder of photos"]').setInputFiles(folder.dir);
  await expect(page.getByTestId('found')).toHaveText(`${folder.count} photos found`);
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('list', { name: 'Sites' }).getByRole('button').filter({ hasText: site }).first().click();
  await page.getByRole('button', { name: /^From the folder name/ }).click();
  await page.getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByTestId('saved')).toHaveText(`All ${folder.count} photos are uploaded`, { timeout: 60_000 });
  await page.getByRole('link', { name: 'Tag them now' }).click();
  await photoShown(page, 1);
}

/** Makes a share link for the open upload. */
export async function makeLink(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Share for tagging' });
  await dialog.getByRole('button', { name: 'Create link' }).click();
  await expect(dialog).toContainText('New link. Works until');
  const link = await dialog.getByRole('textbox', { name: 'Share link' }).inputValue();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  return link;
}

/** Waits until everything tagged is stored. */
export const saved = (page: Page) => expect(page.locator('[data-save-status]')).toHaveText('Saved ✓');

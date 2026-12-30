import { renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { makeFolder } from './photos';
import { signIn } from './tagging';

// Chrome's date field takes 11/17/26 as the year 0026. The day is in the upload's ID, so it couldn't be put right after.
test.use({ locale: 'en-US' });

test('a day typed with a two-digit year goes no further until the year is whole', async ({ page }) => {
  const made = await makeFolder(page, 'owl-canyon', 1, 10);
  // No date in the name, so the volunteer types one.
  const dir = join(dirname(made.dir), 'owl-canyon');
  renameSync(made.dir, dir);
  try {
    await page.goto('/upload/');
    await signIn(page, 'dater');
    await page.goto('/upload/#send');
    await page.locator('input[aria-label="Folder of photos"]').setInputFiles(dir);
    await expect(page.getByTestId('found')).toHaveText('1 photo found');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('list', { name: 'Sites' }).getByRole('button').first().click();

    const day = page.getByLabel('Another day:');
    const next = page.getByRole('button', { name: 'Next' });
    const problem = page.getByText(`Type all four digits of the year, such as ${new Date().getFullYear()}.`);
    const question = page.getByRole('heading', { name: 'When were these photos collected?' });
    // Tab from the button before lands on the field's month.
    await page.getByRole('button', { name: /^Yesterday/ }).focus();
    await page.keyboard.press('Tab');
    await page.keyboard.type('11/17/26');
    await expect(day).toHaveValue('0026-11-17');
    await expect(next).toBeDisabled();
    await expect(problem).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(problem).toBeVisible();
    await expect(question).toBeVisible();

    // Typed over with the whole year, by way of 0002, 0020 and 0202.
    await page.keyboard.type('2025');
    await expect(day).toHaveValue('2025-11-17');
    await expect(problem).toHaveCount(0);
    await next.click();
    await expect(page.getByText('November 17, 2025')).toBeVisible();
  } finally {
    rmSync(dirname(dir), { recursive: true, force: true });
  }
});

import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { makeFolder } from './photos';
import { storedText } from './stored';
import { signIn } from './tagging';

test('notes given with a second folder for the same site and date are kept with the first ones', async ({ page }) => {
  const folders = [await makeFolder(page, 'juniper-draw', 1, 14), await makeFolder(page, 'juniper-draw', 1, 14)];
  try {
    await page.goto('/upload/');
    await signIn(page, 'answerer');
    for (const [i, notes] of ['strap was broken', 'broken'].entries()) {
      await page.goto('/upload/#send');
      await page.locator('input[aria-label="Folder of photos"]').setInputFiles(folders[i].dir);
      await page.getByRole('button', { name: 'Next' }).click();
      await page.getByRole('list', { name: 'Sites' }).getByRole('button', { name: /Juniper Draw/ }).click();
      await page.getByRole('button', { name: /^From the folder name/ }).click();
      await page.getByRole('textbox', { name: /^Notes/ }).fill(notes);
      await page.getByRole('button', { name: 'Finish' }).click();
      await expect(page.getByTestId('saved')).toHaveText('The photo is uploaded');
      await page.getByRole('link', { name: 'Back to the start' }).click();
    }
    expect(await storedText('answerer', 'deployments.csv')).toContain(',"strap was broken\nbroken"\n');
  } finally {
    for (const f of folders) rmSync(dirname(f.dir), { recursive: true, force: true });
  }
});

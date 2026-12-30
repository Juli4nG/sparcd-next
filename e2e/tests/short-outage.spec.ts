import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { person } from './person';
import { makeFolder } from './photos';
import { signIn } from './tagging';

// The internet comes back just as the page asks storage whether a photo it got no answer for arrived after all.
test('an upload carries on by itself after a short loss of internet', async ({ page, context }) => {
  test.setTimeout(120_000);
  const folder = await makeFolder(page, 'owl-canyon', 40, 12);
  try {
    await page.goto('/upload/');
    await signIn(page, 'commuter');
    await page.goto('/upload/#send');
    // Photos go up slowly enough to lose the internet among them.
    await context.route(/\/Media\/.*\/thumb\.jpg/, async (route) => {
      await new Promise((r) => setTimeout(r, 400));
      await route.continue().catch(() => {});
    });
    await page.locator('input[aria-label="Folder of photos"]').setInputFiles(folder.dir);
    await expect(page.getByTestId('found')).toHaveText('40 photos found');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('list', { name: 'Sites' }).getByRole('button').first().click();
    await page.getByRole('button', { name: /^From the folder name/ }).click();
    await page.getByRole('button', { name: 'Finish' }).click();
    await expect(page.getByTestId('sent-count')).toHaveText(/^[1-9]\d* of 40 uploaded/);

    const asked = page.waitForRequest((r) => new URL(r.url()).pathname === `/sparcd-next-${person('commuter').code}` && /prefix=Media%2F[0-9a-f]{64}/.test(r.url()), { timeout: 40_000 });
    await context.setOffline(true);
    await expect(page.getByText('No internet. Uploading will carry on when it’s back.')).toBeVisible();
    await asked;
    await context.setOffline(false);
    await expect(page.getByTestId('saved')).toHaveText('All 40 photos are uploaded', { timeout: 60_000 });
  } finally {
    rmSync(dirname(folder.dir), { recursive: true, force: true });
  }
});

import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { person } from './person';
import { makeFolder } from './photos';
import { uploadFolder } from './tagging';

// The lab's settings arrive, and the connection goes before any photos' lists do.
test('a connection lost during an Update leaves the photos on screen, and Try again checks again', async ({ page }) => {
  test.setTimeout(90_000);
  const folder = await makeFolder(page, 'lost-connection', 2, 35);
  try {
    await uploadFolder(page, 'dropout', folder);
    await page.goto('/explore/');
    const update = page.getByRole('button', { name: 'Update', exact: true });
    await expect(update).toBeEnabled();
    await page.getByRole('tab', { name: 'Photos' }).click();
    await expect(page.locator('.rowcount')).toHaveText('2 photos');

    const own = (url: URL) => url.pathname.startsWith(`/sparcd-next-${person('dropout').code}`);
    await page.context().route(own, (route) => route.abort('internetdisconnected'));
    await update.click();
    const notice = page.getByRole('alert');
    await expect(notice).toContainText("We couldn't check for new uploads. Check your internet connection and try again.", { timeout: 20_000 });
    await expect(page.locator('.rowcount')).toHaveText('2 photos');

    await page.context().unroute(own);
    await notice.getByRole('button', { name: 'Try again' }).click();
    await expect(notice).toHaveCount(0);
    await expect(update).toBeEnabled();
    await expect(page.locator('.rowcount')).toHaveText('2 photos');
  } finally {
    rmSync(dirname(folder.dir), { recursive: true, force: true });
  }
});

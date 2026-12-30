import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { makeFolder } from './photos';
import { uploadFolder } from './tagging';

// Cholla Flat has a position but no area in the lab's site list.
test('a site on the map with no area has no range, not no location', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const earlier = await (await browser.newContext()).newPage();
  const folders = [await makeFolder(page, 'cholla-flat', 2, 15), await makeFolder(page, 'juniper-draw', 2, 45)];
  try {
    await uploadFolder(earlier, 'noRange', folders[1], 'Juniper Draw');
    await uploadFolder(page, 'noRange', folders[0], 'Cholla Flat');
    await page.goto('/explore/');
    const range = page.getByRole('button', { name: /^Range/ });
    await range.click();
    const picker = page.getByRole('dialog', { name: 'Range' });
    await picker.getByRole('checkbox', { name: 'East Range' }).uncheck();
    await expect(picker).toContainText('No range');
    await expect(range).toContainText('No range');
    await expect(page.locator('#table').getByRole('row').filter({ hasText: 'Cholla Flat' })).toHaveCount(1);
  } finally {
    await earlier.context().close();
    for (const f of folders) rmSync(dirname(f.dir), { recursive: true, force: true });
  }
});

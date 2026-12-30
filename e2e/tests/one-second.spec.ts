import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { makeFolder } from './photos';
import { uploadFolder } from './tagging';

const COUNT = 8;

test('the Explorer steps through photos of one second in the order they were taken, newest first', async ({ page }) => {
  const folder = await makeFolder(page, 'owl-canyon', COUNT, 10);
  try {
    // makeFolder sets photos three minutes apart, from 06:00:00.
    for (const name of readdirSync(folder.dir)) {
      const file = join(folder.dir, name);
      const bytes = readFileSync(file);
      bytes.write('06:00:00', bytes.indexOf(' 06:') + 1, 'latin1');
      writeFileSync(file, bytes);
    }
    await uploadFolder(page, 'burster', folder);
    await page.goto('/explore/');
    await page.getByRole('tab', { name: 'Photos' }).click();
    await page.getByRole('button', { name: /\d{4}-\d\d-\d\d 06:00/ }).first().click();
    const photo = page.getByRole('dialog');
    const seen: string[] = [];
    for (let n = 1; n <= COUNT; n++) {
      await expect(photo).toContainText(`${n} of ${COUNT}`);
      seen.push(/IMG_\d+/.exec(await photo.innerText())![0]);
      await page.keyboard.press('ArrowRight');
    }
    expect(seen).toEqual(Array.from({ length: COUNT }, (_, i) => `IMG_000${COUNT - i}`));
  } finally {
    rmSync(dirname(folder.dir), { recursive: true, force: true });
  }
});

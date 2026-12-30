import { copyFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { openStorage } from '../../apps/gate/cli.mjs';
import { localGateEnv } from '../../apps/gate/local/up.mjs';
import { makeFolder } from './photos';
import { person } from './person';
import { photoShown, saved, signIn, uploadFolder } from './tagging';

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

test('a Tagger given fewer days later still sees that they tagged the photo they have left', async ({ browser }) => {
  test.setTimeout(150_000);
  const dov = await (await browser.newContext()).newPage();
  const nat = await (await browser.newContext()).newPage();
  for (const page of [dov, nat]) await page.context().route(/^https:\/\/arizona\.box\.com\//, (route) => route.abort());
  // 21 photos of one day, and one of the day after.
  const folder = await makeFolder(dov, 'owl-canyon', 21, 12);
  const later = await makeFolder(dov, 'owl-canyon', 1, 11);
  try {
    copyFileSync(join(later.dir, 'IMG_0001.JPG'), join(folder.dir, 'IMG_0022.JPG'));
    await uploadFolder(dov, 'dayOwner', { ...folder, count: 22 });
    const list = `/tag/#list=everyone&by=${person('dayOwner').code}`;
    await nat.goto(list);
    await signIn(nat, 'narrowed');
    await nat.getByTestId('lab-row').getByRole('link').click();
    for (let n = 1; n <= 22; n++) {
      await photoShown(nat, n);
      await nat.keyboard.press('l');
      await expect(nat.getByTestId('strip').getByRole('button', { name: `Photo ${n}, tagged` })).toBeVisible();
    }
    await saved(nat);

    const day = isoDay(new Date(later.date.getTime() - 86_400_000));
    await openStorage(localGateEnv()).registry.edit(person('narrowed').code, { dataFrom: day, dataTo: day });
    await nat.goto(list);
    await expect(async () => {
      await nat.reload();
      await nat.getByRole('button', { name: /^All \(/ }).click({ timeout: 3000 });
      await expect(nat.getByTestId('lab-row')).toContainText('1 photo', { timeout: 2000 });
    }).toPass({ timeout: 30_000 });
    await expect(nat.getByTestId('lab-row')).toContainText('You tagged 1 here');
  } finally {
    await dov.context().close();
    await nat.context().close();
    for (const f of [folder, later]) rmSync(dirname(f.dir), { recursive: true, force: true });
  }
});

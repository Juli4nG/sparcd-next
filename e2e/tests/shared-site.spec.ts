import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { AwsClient } from 'aws4fetch';
import { openAdmin } from '../../apps/gate/cli.mjs';
import { ORIGIN, localGateEnv } from '../../apps/gate/local/up.mjs';
import { makeFolder } from './photos';
import { person } from './person';
import { signIn, uploadFolder } from './tagging';

const EMPTY_SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

async function isAdmin(role: 'overseer'): Promise<boolean> {
  const { code, password } = person(role);
  const aws = new AwsClient({ accessKeyId: code, secretAccessKey: password, service: 's3', region: 'us-east-1' });
  return (await (await aws.fetch(`${ORIGIN}/-/whoami`, { headers: { 'x-amz-content-sha256': EMPTY_SHA } })).json()).admin;
}

// Neil has photos at Mesquite Tank. Stan's upload there has begun, and none of its photos has arrived.
test("the report's data checks leave out someone with no photos at a site", async ({ browser }) => {
  test.setTimeout(90_000);
  const open = async () => (await browser.newContext()).newPage();
  const [neil, stan, olive] = [await open(), await open(), await open()];
  const folder = await makeFolder(neil, 'mesquite-tank', 2, 25);
  try {
    await openAdmin(localGateEnv()).setAdmin(person('overseer').code, true);
    await uploadFolder(neil, 'neighbor', folder, 'Mesquite Tank');

    await stan.context().route(/\/Media\//, (route) => (route.request().method() === 'PUT' ? undefined : route.continue()));
    await stan.goto('/upload/');
    await signIn(stan, 'starter');
    await stan.goto('/upload/#send');
    await stan.locator('input[aria-label="Folder of photos"]').setInputFiles(folder.dir);
    await stan.getByRole('button', { name: 'Next' }).click();
    await stan.getByRole('list', { name: 'Sites' }).getByRole('button').filter({ hasText: 'Mesquite Tank' }).click();
    await stan.getByRole('button', { name: /^From the folder name/ }).click();
    const saved = stan.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/deployments.csv') && r.ok());
    await stan.getByRole('button', { name: 'Finish' }).click();
    await saved;
    await stan.context().close();

    // The gate re-reads people every 5 s.
    await expect.poll(() => isAdmin('overseer'), { timeout: 20_000 }).toBe(true);
    await olive.goto('/explore/');
    await signIn(olive, 'overseer');
    await olive.getByRole('button', { name: 'Report & export' }).click();
    const report = olive.getByRole('article', { name: 'Report' });
    await expect(report.getByRole('row').filter({ hasText: 'mesquite-tank' }).filter({ hasText: 'Neil' })).not.toHaveCount(0);
    await expect(report).not.toContainText('Stan has');
  } finally {
    await Promise.all([neil, stan, olive].map((p) => p.context().close()));
    rmSync(dirname(folder.dir), { recursive: true, force: true });
  }
});

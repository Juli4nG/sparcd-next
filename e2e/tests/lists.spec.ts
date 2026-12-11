import { expect, test } from '@playwright/test';
import { signIn } from './tagging';

test("someone with no uploads opens the Tagger on Everyone's, and a pick of My uploads stays", async ({ page }) => {
  await page.goto('/tag/');
  await signIn(page, 'newcomer');
  const lists = page.getByRole('group', { name: 'Whose uploads' });
  const mine = lists.getByRole('button', { name: /^My uploads/ });
  const everyone = lists.getByRole('button', { name: /^Everyone's/ });
  const invitation = page.getByRole('heading', { name: 'Photos you upload will be listed here' });
  await expect(everyone).toHaveAttribute('aria-pressed', 'true');
  await expect(mine).toHaveText('My uploads (0)');
  await expect(invitation).toHaveCount(0);

  await mine.click();
  await expect(mine).toHaveAttribute('aria-pressed', 'true');
  await expect(invitation).toBeVisible();
  await expect(page.getByText("You haven't uploaded any photos yet")).toBeVisible();
  await page.reload();
  await expect(invitation).toBeVisible();
  // Opened afresh, with nothing in the address after /tag/, it still remembers.
  await page.goto('/tag/');
  await expect(mine).toHaveAttribute('aria-pressed', 'true');
  await expect(invitation).toBeVisible();

  await page.getByRole('button', { name: "Show Everyone's" }).click();
  await expect(everyone).toHaveAttribute('aria-pressed', 'true');
  await page.goto('/tag/');
  await expect(everyone).toHaveAttribute('aria-pressed', 'true');
});

test('the Uploader opens on My uploads, with one way to upload', async ({ page }) => {
  await page.goto('/upload/');
  await signIn(page, 'newcomer');
  const lists = page.getByRole('group', { name: 'Whose uploads' });
  await expect(lists.getByRole('button', { name: /^My uploads/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: 'Your uploads will be listed here' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Upload photos' })).toHaveCount(1);
  await page.getByRole('button', { name: "Everyone's", exact: true }).click();
  await expect(lists.getByRole('button', { name: /^Everyone's/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('link', { name: 'Upload photos' })).toHaveCount(1);
});

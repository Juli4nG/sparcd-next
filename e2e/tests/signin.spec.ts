import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { signIn } from './tagging';

// "Keep me signed in on this computer": the sign-in outlasts closing the browser until Logout, in every app.

/** Closes the browser and opens it again: what's in localStorage stays, the tabs' sessionStorage goes. */
async function reopen(browser: Browser, context: BrowserContext): Promise<BrowserContext> {
  const state = await context.storageState();
  await context.close();
  return browser.newContext({ storageState: state });
}

const signedIn = (page: Page) => expect(page.getByRole('button', { name: 'Logout' })).toBeVisible();
const signedOut = (page: Page) => expect(page.getByRole('textbox', { name: 'Login name' })).toBeVisible();

test('a kept sign-in outlasts closing the browser, in every app, until Logout', async ({ browser }) => {
  let context = await browser.newContext();
  let page = await context.newPage();
  await page.goto('/upload/');
  await expect(page.getByRole('checkbox', { name: 'Keep me signed in on this computer' })).toBeChecked();
  await signIn(page, 'stayer');
  await signedIn(page);

  context = await reopen(browser, context);
  page = await context.newPage();
  await page.goto('/tag/');
  await signedIn(page);
  await page.goto('/explore/');
  await signedIn(page);

  // Logout in one tab signs out the others, ones opened after the browser came back too, and the computer forgets it.
  const other = await context.newPage();
  await other.goto('/upload/');
  await signedIn(other);
  await page.goto('/tag/');
  await page.getByRole('button', { name: 'Logout' }).click();
  await signedOut(page);
  await signedOut(other);
  await other.reload();
  await signedOut(other);

  context = await reopen(browser, context);
  page = await context.newPage();
  await page.goto('/upload/');
  await signedOut(page);
  await context.close();
});

test('unticked, the sign-in lasts only until the browser closes', async ({ browser }) => {
  let context = await browser.newContext();
  let page = await context.newPage();
  await page.goto('/upload/');
  await page.getByRole('checkbox', { name: 'Keep me signed in on this computer' }).uncheck();
  await signIn(page, 'stayer');
  await signedIn(page);
  await page.reload();
  await signedIn(page);

  context = await reopen(browser, context);
  page = await context.newPage();
  await page.goto('/upload/');
  await signedOut(page);
  await context.close();
});

test('one account per browser: someone else signing in, in another tab, sends this tab back to the sign-in form', async ({ browser }) => {
  const context = await browser.newContext();
  const ana = await context.newPage();
  const bob = await context.newPage();
  await ana.goto('/upload/');
  await bob.goto('/upload/');
  await signIn(ana, 'stayer');
  await signedIn(ana);
  await signIn(bob, 'brightener');
  await signedIn(bob);
  await signedOut(ana);
  await ana.reload();
  await signedIn(ana);
  await expect(ana.getByText('Bri', { exact: true })).toBeVisible();
  await context.close();
});

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { saveSignIn, savedSignIn } from '@sparcd/bucket';
import { Shell } from '../src/app/Shell';

// The gate refuses a request signed over 15 minutes from its own time (GATE.md), whatever the password.
let error = 'x-amz-date outside the window';
beforeEach(() => {
  vi.stubGlobal('fetch', async (req: Request | URL) =>
    String(req instanceof Request ? req.url : req).endsWith('/config.json') ? new Response('', { status: 404 }) : Response.json({ error }, { status: 403 }),
  );
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});
const show = () => render(<Shell toolName="Tagger">{() => <p>in</p>}</Shell>);
const signIn = async () => {
  show();
  fireEvent.change(await screen.findByLabelText(/login name/i), { target: { value: 'ana' } });
  fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: 'pw' } });
  fireEvent.submit(screen.getByLabelText(/login name/i).closest('form')!);
};

it('says the clock is wrong, not the password', async () => {
  error = 'x-amz-date outside the window';
  await signIn();
  expect(await screen.findByText(/make sure your computer's time is correct/)).toBeTruthy();
  expect(screen.queryByText(/didn’t work/)).toBeNull();
});

it('still says so for a wrong password', async () => {
  error = 'signature mismatch';
  await signIn();
  expect(await screen.findByText(/That login name and password didn’t work/)).toBeTruthy();
});

it('keeps a saved sign-in, and says what to do', async () => {
  error = 'x-amz-date outside the window';
  saveSignIn('ana', 'pw', true);
  show();
  expect(await screen.findByText(/^Your computer's clock is wrong/)).toBeTruthy();
  expect(savedSignIn()?.login).toBe('ana');
});

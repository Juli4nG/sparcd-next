// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Dialog, dialogOpen } from '../src/app/Dialog';

afterEach(cleanup);

const none = () => {};
const Page = ({ first, second, onFirst = none, onSecond = none }: { first?: boolean; second?: boolean; onFirst?: () => void; onSecond?: () => void }) => (
  <>
    <button>Page</button>
    {first && (
      <Dialog label="First" onClose={onFirst}>
        <button>One</button>
        <button>Two</button>
      </Dialog>
    )}
    {second && (
      <Dialog label="Second" onClose={onSecond}>
        <h2 data-autofocus tabIndex={-1}>
          Heading
        </h2>
        <button>Three</button>
        <button>Four</button>
      </Dialog>
    )}
  </>
);
const focused = () => document.activeElement?.textContent;
const key = (name: string, shiftKey = false) => fireEvent.keyDown(document.activeElement!, { key: name, shiftKey });
const start = (el: JSX.Element) => {
  const view = render(<Page />);
  act(() => screen.getByRole('button', { name: 'Page' }).focus());
  view.rerender(el);
  return view;
};

it('starts on its first control, keeps Tab inside and gives focus back', () => {
  const view = start(<Page first />);
  expect([focused(), dialogOpen()]).toEqual(['One', true]);
  key('Tab', true);
  expect(focused()).toBe('Two');
  key('Tab');
  expect(focused()).toBe('One');
  view.rerender(<Page />);
  expect([focused(), dialogOpen()]).toEqual(['Page', false]);
});

it('keeps focus when one opened before it closes, and gives it back to the page', () => {
  const view = start(<Page first />);
  view.rerender(<Page first second />);
  expect(focused()).toBe('Heading');
  view.rerender(<Page second />);
  expect(focused()).toBe('Heading');
  view.rerender(<Page />);
  expect(focused()).toBe('Page');
});

it('gives focus back to the dialog under it, whose own control may have lost it meanwhile', () => {
  const view = start(<Page first />);
  act(() => screen.getByRole('button', { name: 'Two' }).focus());
  view.rerender(<Page first second />);
  view.rerender(<Page first />);
  expect(focused()).toBe('Two');
  act(() => (document.activeElement as HTMLElement).blur());
  view.rerender(<Page first second />);
  view.rerender(<Page first />);
  expect(focused()).toBe('One');
});

it('Shift+Tab from a heading stays inside', () => {
  start(<Page second />);
  key('Tab', true);
  expect(focused()).toBe('Four');
});

it('Escape is for the one on top', () => {
  const [onFirst, onSecond] = [vi.fn(), vi.fn()];
  const view = start(<Page first onFirst={onFirst} onSecond={onSecond} />);
  view.rerender(<Page first second onFirst={onFirst} onSecond={onSecond} />);
  key('Escape');
  expect([onFirst.mock.calls.length, onSecond.mock.calls.length]).toEqual([0, 1]);
});

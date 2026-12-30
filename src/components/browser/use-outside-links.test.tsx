import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DesktopBrowserEvent } from '@/lib/client/desktop-browser';
import { ANYWHERE, OPEN_BROWSER, openBrowser, showBrowser, usePickedBrowser } from './show-browser';
import { useOutsideLinks } from './use-outside-links';

let root: Root;
let container: HTMLElement;
let waiting: boolean;
let listeners: Set<(event: DesktopBrowserEvent) => void>;
const ask = vi.fn(async () => { const was = waiting; waiting = false; return was; });
/** A link opens in the app's window, as `browser-pane.ts` says it. */
const arrive = async () => { waiting = true; await act(async () => { for (const listener of listeners) listener({ type: 'show' }); }); };

beforeEach(() => {
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>');
  vi.stubGlobal('window', window); vi.stubGlobal('document', document); vi.stubGlobal('Event', window.Event); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  waiting = false; listeners = new Set(); ask.mockClear();
  window.riDesktop = { platform: 'darwin', browser: { act: ask, onEvent: (listener: (event: DesktopBrowserEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } } } as never;
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

const Links = ({ show }: { show: Parameters<typeof useOutsideLinks>[0] }) => { useOutsideLinks(show); return null; };

it('takes the link that started the app, then each one after, once', async () => {
  waiting = true;
  const show = vi.fn();
  await act(async () => root.render(createElement(Links, { show })));
  expect(show.mock.calls).toEqual([[false, null]]);
  await arrive();
  expect(show.mock.calls).toEqual([[false, null], [true, null]]);
  // Said twice, as after the page loads again, it's still one link.
  await act(async () => { for (const listener of listeners) listener({ type: 'show' }); });
  expect(show).toHaveBeenCalledTimes(2);
  await act(async () => { for (const listener of listeners) listener({ type: 'address' }); });
  expect(ask).toHaveBeenCalledTimes(3);
  // A page in one of their profiles has something to ask, so that's the one to show.
  waiting = true;
  await act(async () => { for (const listener of listeners) listener({ type: 'show', profile: 'p-work' } as never); });
  expect(ask).toHaveBeenLastCalledWith({ type: 'take-link' }, 'p-work');
  expect(show).toHaveBeenLastCalledWith(true, 'p-work');
});

it('leaves it for a page that can show it, and lives with an app too old to have any', async () => {
  waiting = true;
  await act(async () => root.render(createElement(Links, { show: null })));
  expect([ask.mock.calls.length, listeners.size]).toEqual([0, 0]);
  const show = vi.fn();
  await act(async () => root.render(createElement(Links, { show })));
  expect(show).toHaveBeenCalledOnce();
  ask.mockRejectedValueOnce(new Error('Invalid input'));
  await arrive();
  expect(show).toHaveBeenCalledOnce();
});

it('turns whichever Browser is on screen to the person\'s own', async () => {
  const Beside = ({ agent }: { agent: string | null }) => createElement('p', null, usePickedBrowser(agent)[0] ?? 'its own');
  await act(async () => root.render(createElement('div', null, createElement(Beside, { agent: 'planning' }), createElement(Beside, { agent: null }))));
  expect(container.textContent).toBe('its ownits own');
  await act(async () => showBrowser('planning', 'ws-planning'));
  expect(container.textContent).toBe('ws-planningits own');
  await act(async () => showBrowser(ANYWHERE, '@here'));
  expect(container.textContent).toBe('@here@here');
  // From Settings, which asks for it to be brought up too.
  const up = vi.fn();
  window.addEventListener(OPEN_BROWSER, up, { once: true });
  await act(async () => openBrowser('agent'));
  expect([container.textContent, up.mock.calls.length]).toEqual(['agentagent', 1]);
});

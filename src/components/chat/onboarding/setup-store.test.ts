import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSetup, resetSetup, setSetup } from './setup-store';

let stored: Map<string, string>;
beforeEach(() => {
  stored = new Map();
  const { window } = parseHTML('<!doctype html><html><body></body></html>');
  Object.assign(window, { sessionStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) } });
  vi.stubGlobal('window', window);
  resetSetup();
});
afterEach(() => vi.unstubAllGlobals());

describe('what the setup card remembers', () => {
  it('keeps what they chose across a reload, such as coming back from a sign-in page', () => {
    setSetup({ open: 'phone', projects: ['/code/shop'], name: 'Sam', startedIn: 'chat-1' });
    resetSetup({ keep: true });
    expect(getSetup()).toMatchObject({ open: 'phone', projects: ['/code/shop'], name: 'Sam', startedIn: 'chat-1' });
  });

  it('never stores the phone’s sign-in link, or anything only true while the page is open', () => {
    setSetup({ pairing: { device: { id: 'phone-1' }, plaintext: 'ri_live_secret' } as never, starting: true, savingHarness: true, naming: true });
    expect([...stored.values()].join()).not.toContain('ri_live_secret');
    resetSetup({ keep: true });
    expect(getSetup()).toMatchObject({ pairing: null, starting: false, savingHarness: false, naming: false });
  });

  it('starts from nothing when what was kept can’t be read', () => {
    stored.set('ri:setup-card', '{broken');
    resetSetup({ keep: true });
    expect(getSetup()).toMatchObject({ open: null, projects: null, startedIn: null });
  });
});

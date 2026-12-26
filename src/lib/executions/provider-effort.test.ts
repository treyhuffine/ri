import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  readProviderEffort,
  readProviderEfforts,
  writeProviderEffort,
} from './provider-effort';

const KEY = 'ri.agent.effort.v1';

function stubStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  });
  return store;
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('provider effort memory', () => {
  it('round-trips one provider', () => {
    stubStorage();
    writeProviderEffort('codex', 'xhigh');
    expect(readProviderEffort('codex')).toBe('xhigh');
  });

  it('keeps providers independent — the reason this is a map', () => {
    stubStorage();
    writeProviderEffort('codex', 'xhigh');
    writeProviderEffort('claude', 'low');
    expect(readProviderEffort('codex')).toBe('xhigh');
    expect(readProviderEffort('claude')).toBe('low');
    expect(readProviderEfforts()).toEqual({ codex: 'xhigh', claude: 'low' });
  });

  it('returns null for a provider never set, so callers fall back', () => {
    stubStorage();
    expect(readProviderEffort('codex')).toBeNull();
    expect(readProviderEffort(null)).toBeNull();
    expect(readProviderEffort(undefined)).toBeNull();
  });

  it('refuses to persist a value outside the known ladder', () => {
    stubStorage();
    writeProviderEffort('codex', 'turbo' as never);
    expect(readProviderEffort('codex')).toBeNull();
  });

  it('never remembers Persistent, which is picked for one chat at a time', () => {
    const store = stubStorage();
    writeProviderEffort('codex', 'high');
    writeProviderEffort('codex', 'persistent');
    expect(readProviderEffort('codex')).toBe('high');
    store.set(KEY, JSON.stringify({ codex: 'persistent' }));
    expect(readProviderEffort('codex')).toBeNull();
  });

  it('drops invalid stored values on read rather than dispatching them', () => {
    // A value written by an older build must not flow into a dispatch.
    stubStorage({ [KEY]: JSON.stringify({ codex: 'turbo', claude: 'high' }) });
    expect(readProviderEfforts()).toEqual({ claude: 'high' });
  });

  it('reads the effort Claude had before Ultracode was a switch as Extra high, and leaves Codex’s ultra', () => {
    stubStorage({ [KEY]: JSON.stringify({ claude: 'ultra', codex: 'ultra' }) });
    expect(readProviderEffort('claude')).toBe('xhigh');
    expect(readProviderEfforts()).toEqual({ claude: 'xhigh', codex: 'ultra' });
  });

  it('survives corrupt storage', () => {
    stubStorage({ [KEY]: 'not json' });
    expect(readProviderEfforts()).toEqual({});
    stubStorage({ [KEY]: '["array"]' });
    expect(readProviderEfforts()).toEqual({});
  });

  it('is inert without a window (SSR)', () => {
    expect(() => writeProviderEffort('codex', 'high')).not.toThrow();
    expect(readProviderEffort('codex')).toBeNull();
  });

  it('ignores a null effort rather than clearing the entry', () => {
    stubStorage();
    writeProviderEffort('codex', 'high');
    writeProviderEffort('codex', null);
    expect(readProviderEffort('codex')).toBe('high');
  });
});


it('keeps remembered effort private to each Home and member without changing the personal key', () => {
  const store = stubStorage();
  const maya = { homeId: 'team-a', viewerId: 'maya' };
  const trey = { homeId: 'team-a', viewerId: 'trey' };
  const another = { homeId: 'team-b', viewerId: 'maya' };
  writeProviderEffort('codex', 'ultra');
  expect(readProviderEffort('codex', maya)).toBeNull();
  writeProviderEffort('codex', 'low', maya);
  writeProviderEffort('codex', 'high', trey);
  expect(readProviderEffort('codex', maya)).toBe('low');
  expect(readProviderEffort('codex', trey)).toBe('high');
  expect(readProviderEffort('codex', another)).toBeNull();
  expect(readProviderEffort('codex')).toBe('ultra');
  expect(store.get(KEY)).toBe(JSON.stringify({ codex: 'ultra' }));
});

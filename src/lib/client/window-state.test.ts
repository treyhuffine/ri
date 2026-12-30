import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetWindowState, readWindowChoice, readWindowOnly, writeWindowChoice, writeWindowOnly } from './window-state';

function storage(): Storage {
  const values: Record<string, string> = {};
  // Object.keys on real Storage lists the stored keys, so the double is a plain object with hidden methods.
  return Object.defineProperties(values, {
    getItem: { value: (key: string) => values[key] ?? null },
    setItem: { value: (key: string, value: string) => { values[key] = value; } },
    removeItem: { value: (key: string) => { delete values[key]; } },
  }) as unknown as Storage;
}

let localStorage: Storage;
let sessions: Record<string, Storage>;

/** The page is this window from now on, freshly loaded. A desktop window has a name and loses its session storage on a restart. */
function open(name: string, kind: 'browser' | 'desktop' = 'desktop') {
  _resetWindowState();
  vi.stubGlobal('window', {
    localStorage,
    sessionStorage: kind === 'desktop' ? storage() : sessions[name] ??= storage(),
    ...(kind === 'desktop' ? { riDesktop: { windowId: name } } : {}),
  });
}

beforeEach(() => { localStorage = storage(); sessions = {}; vi.useFakeTimers(); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe.each(['desktop', 'browser'] as const)('a %s window', (kind) => {
  it('starts from the last choice made anywhere, then keeps its own', () => {
    open('first', kind);
    writeWindowChoice('rail', 'folded');
    open('second', kind);
    expect(readWindowChoice('rail')).toBe('folded');
    writeWindowChoice('rail', 'wide');
    open('first', kind);
    expect(readWindowChoice('rail')).toBe('folded');
    open('third', kind);
    expect(readWindowChoice('rail')).toBe('wide');
  });

  it('is not moved by a choice another window makes after it opened', () => {
    open('first', kind);
    expect(readWindowChoice('pad')).toBeNull();
    open('second', kind);
    writeWindowChoice('pad', 'open');
    open('first', kind);
    expect(readWindowChoice('pad')).toBeNull();
  });

  it('has its own tabs, and a new window starts without any', () => {
    open('first', kind);
    writeWindowOnly('tabs', 'a,b');
    open('second', kind);
    expect(readWindowOnly('tabs')).toBeNull();
    open('first', kind);
    expect(readWindowOnly('tabs')).toBe('a,b');
  });
});

it('forgets the layouts of windows closed long ago, never its own', () => {
  open('mine');
  writeWindowOnly('tabs', 'a');
  for (let i = 0; i < 30; i += 1) {
    vi.advanceTimersByTime(1000);
    open(`w${i}`);
    writeWindowOnly('tabs', String(i));
  }
  open('mine');
  writeWindowOnly('tabs', 'a');
  vi.advanceTimersByTime(1000);
  open('w29');
  expect(readWindowOnly('tabs')).toBe('29');
  open('w0');
  expect(readWindowOnly('tabs')).toBeNull();
  open('mine');
  expect(readWindowOnly('tabs')).toBe('a');
  expect(Object.keys(localStorage).filter((key) => key.startsWith('ri.window:')).length).toBeLessThanOrEqual(21);
});

it('still works with storage turned off', () => {
  _resetWindowState();
  const refuse = () => { throw new Error('denied'); };
  vi.stubGlobal('window', { localStorage: { getItem: refuse, setItem: refuse }, sessionStorage: { getItem: refuse, setItem: refuse } });
  writeWindowChoice('rail', 'folded');
  expect(readWindowChoice('rail')).toBe('folded');
  expect(readWindowChoice('pad')).toBeNull();
});

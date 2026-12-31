/**
 * Whether this computer and a Home on another one share sign-ins, which is the
 * person's to say, once (docs/shared-home-browser.md, "Between two
 * computers"). It also gets the Home's key that they're locked with.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DesktopBrowserSharing } from '../src/lib/client/desktop-browser';

const KEY_MS = 30_000;
const KEY_ENDPOINT = '/api/browser/sign-ins/key';

export interface SharingHome {
  /** It runs on this computer, so there's nothing to ask and nothing to lock. */
  here: boolean;
  request: (path: string, init: RequestInit) => Promise<Response>;
}

interface Saved {
  /** What they said. Null until they have. */
  share: boolean | null;
  /** They said yes at some point, so what came from there is still on this computer. */
  shared: boolean;
}

export type BrowserSharing = ReturnType<typeof createSharing>;

export function createSharing(options: { file: string; home: SharingHome; /** It turned on, off, or there's something to ask. */ changed: () => void }) {
  const { file, changed } = options;
  let { home } = options;
  let saved = read(file);
  /** Its key, and what its computer is called. */
  let known: { key: string; computer: string } | null = null;
  let asking: Promise<void> | null = null;

  const askForKey = () => (asking ??= fetchKey().finally(() => { asking = null; }));
  /** An older Home, or one with its browser turned off, has none. There's nothing to ask then. */
  async function fetchKey(): Promise<void> {
    const response = await home.request(KEY_ENDPOINT, { signal: AbortSignal.timeout(KEY_MS) });
    if (!response.ok) throw new Error(`The Home answered ${response.status}`);
    const isFirst = known === null;
    known = await response.json() as { key: string; computer: string };
    if (isFirst) changed();
  }

  const isOn = () => home.here || saved.share === true;
  async function key(again = false): Promise<string> {
    if (known === null || again) await askForKey();
    return known!.key;
  }
  /** Hear from the Home whether it can, before anyone is asked. */
  const look = (): void => { if (!home.here && known === null) void askForKey().catch(() => { /* the next time it connects */ }); };

  return {
    isOn, key, look,
    state(): DesktopBrowserSharing {
      if (home.here) return { state: 'here' };
      const state = saved.share === null ? (known ? 'ask' : 'unknown') : saved.share ? 'on' : 'off';
      return { state, ...(known ? { computer: known.computer } : {}) };
    },
    /** The same Home, reached another way. */
    carryOn(next: SharingHome): void { home = next; look(); },
    async set(share: boolean): Promise<void> {
      if (home.here) return;
      // Only a Home that can, or they'd think it's on.
      if (share) await key();
      const next = { share, shared: saved.shared || share };
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
      // What it does and what it says only change together, and once it would still be so after a restart.
      saved = next;
      changed();
    },
  };
}

function read(file: string): Saved {
  try {
    const { share, shared } = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Saved>;
    return { share: typeof share === 'boolean' ? share : null, shared: shared === true };
  } catch { return { share: null, shared: false }; }
}

/** Whether a Home's sign-ins ever came to this computer, for one that isn't connected now. */
export const everShared = (file: string): boolean => read(file).shared;

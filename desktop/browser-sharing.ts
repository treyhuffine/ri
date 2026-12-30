/**
 * Whether this computer and a Home on another one share sign-ins, which is the
 * person's to say, once (docs/shared-home-browser.md, "Between two
 * computers"). It also holds the Home's key that they're locked with, and
 * makes sure it's still the same Home's.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DesktopBrowserSharing } from '../src/lib/client/desktop-browser';
import { fingerprintOf } from '../src/lib/browser/sign-ins/lock';

const KEY_MS = 30_000;
const KEY_ENDPOINT = '/api/browser/sign-ins/key';

export interface SharingHome {
  /** It runs on this computer, so there's nothing to ask and nothing to lock. */
  here: boolean;
  /** Its key as the pairing link had it. Null for a link from before they did. */
  fingerprint?: string | null;
  request: (path: string, init: RequestInit) => Promise<Response>;
}

interface Saved {
  /** What they said. Null until they have. */
  share: boolean | null;
  /** The key they said yes to. */
  fingerprint: string | null;
}

export type BrowserSharing = ReturnType<typeof createSharing>;

export function createSharing(options: { file: string; home: SharingHome; /** It turned on, off, or there's something to ask. */ changed: () => void }) {
  const { file, changed } = options;
  let { home } = options;
  let saved = read(file);
  let key: string | null = null;
  /** The Home answers with another key than the one it was known by. */
  let isOther = false;
  let asking: Promise<string> | null = null;

  const save = (next: Saved) => {
    saved = next;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  };

  const askForKey = () => (asking ??= fetchKey().finally(() => { asking = null; }));
  /** An older Home, or one with its browser turned off, has none. There's nothing to ask then. */
  async function fetchKey(): Promise<string> {
    const response = await home.request(KEY_ENDPOINT, { signal: AbortSignal.timeout(KEY_MS) });
    if (!response.ok) throw new Error(`The Home answered ${response.status}`);
    const { key: found } = await response.json() as { key: string };
    const fingerprint = fingerprintOf(found);
    const known = [saved.fingerprint, home.fingerprint].filter(Boolean);
    const [was, wasOther] = [key, isOther];
    key = found;
    isOther = known.length > 0 && !known.includes(fingerprint);
    // Connected again with a new link, which is as good as a yes to its key.
    if (saved.share && !isOther && saved.fingerprint !== fingerprint) save({ share: true, fingerprint });
    if (was === null || wasOther !== isOther) changed();
    return found;
  }

  const isOn = () => home.here || (saved.share === true && !isOther);

  return {
    isOn,
    state(): DesktopBrowserSharing {
      if (home.here) return { state: 'here' };
      if (isOn()) return { state: 'on' };
      if (key === null) return { state: saved.share === false ? 'off' : 'unknown' };
      return { state: saved.share === false ? 'off' : 'ask', ...(isOther ? { newKey: true } : {}) };
    },
    /** Hear from the Home whether it can, before anyone is asked. */
    look(): void { if (!home.here && key === null) void this.key().catch(() => { /* the next time it connects */ }); },
    /** The same Home, reached another way. */
    carryOn(next: SharingHome): void { home = next; this.look(); },
    /** What sign-ins for this Home are locked with. `again` once it said that wasn't its key. */
    async key(again = false): Promise<string> {
      if (key === null || again) await askForKey();
      if (isOther && saved.share) throw new Error('The Home has another key than before.');
      return key!;
    },
    async set(on: boolean): Promise<void> {
      if (home.here) return;
      if (on && key === null) {
        await askForKey();
        // Nobody told them yet that it isn't the one they said yes to.
        if (isOther) return;
      }
      if (on) { save({ share: true, fingerprint: fingerprintOf(key!) }); isOther = false; }
      else save({ share: false, fingerprint: saved.fingerprint });
      changed();
    },
  };
}

function read(file: string): Saved {
  try {
    const { share, fingerprint } = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Saved>;
    return { share: typeof share === 'boolean' ? share : null, fingerprint: typeof fingerprint === 'string' ? fingerprint : null };
  } catch { return { share: null, fingerprint: null }; }
}

/** Whether a Home's sign-ins ever came to this computer, for one that isn't connected now. */
export const everShared = (file: string): boolean => read(file).fingerprint !== null;

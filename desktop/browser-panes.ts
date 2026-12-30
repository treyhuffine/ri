/**
 * The person's browser profiles in the desktop app (docs/shared-home-browser.md,
 * "Profiles"). Each has its own pages, tabs and sign-ins, and is only made
 * once it's looked at. Their own is always there, since links open in it.
 */
import { session, shell, type BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { INCOGNITO, isNamedProfile } from '../src/lib/browser/agent-profile';
import { ImportProblem, readPicked, unlessStopped, type ReadOptions } from '../src/lib/browser/import/read';
import { listImportSources, type ImportAnswer } from '../src/lib/browser/import/sources';
import { createImports } from '../src/lib/browser/import/under-way';
import { desktopBrowserActionSchema, type DesktopBrowserEvent } from '../src/lib/client/desktop-browser';
import type { BrowserKey } from './browser-keys';
import { createBrowserPane, folderOf, partitionOf, type BrowserPane } from './browser-pane';
import { createBrowserSignIns, GONE, signInsEndpoint, type BrowserSignIns } from './browser-sign-ins';

export interface BrowserHome {
  id: string;
  /** The Home's address, whose own sign-in is never shared. */
  origin: string;
  /** It runs on this computer. Sign-ins never leave the one they were made on. */
  here: boolean;
  request: (path: string, init: RequestInit) => Promise<Response>;
}

export interface BrowserPanesOptions {
  window: () => BrowserWindow | undefined;
  /** Where this computer keeps each profile's tabs, what sites were allowed, and what it agreed on with the Home. */
  directory: string;
  downloads: () => string;
  /** `profile`: which one it's about. Null is their own. */
  tell: (event: DesktopBrowserEvent, profile: string | null) => void;
  find: () => void;
  moved: () => void;
  returned: (url: string) => void;
  /** The computer whose browsers can be brought in from. This one, except in a test. */
  importing?: Pick<ReadOptions, 'computer' | 'ask'>;
}

interface Own { pane: BrowserPane; signIns: BrowserSignIns | null }

export function createBrowserPanes(options: BrowserPanesOptions) {
  const { window, directory, downloads, find, moved, returned } = options;
  let home: BrowserHome | null = null;

  function make(profile: string | null): Own {
    const pane: BrowserPane = createBrowserPane({
      profile, window, directory, downloads, find, moved, returned,
      tell: event => options.tell(event, profile),
      visited: (url, title, from) => own.signIns?.visited(url, title, from),
      forget: async () => own.signIns?.forgetVisits(),
    });
    const own: Own = {
      pane,
      signIns: profile === INCOGNITO ? null : createBrowserSignIns({ profile, directory, front: () => pane.front(), open: () => pane.open(), gone: () => { if (profile) void forget(profile); } }),
    };
    return own;
  }

  function begin({ pane, signIns }: Own, on: BrowserHome): void {
    const { id, session } = pane.connect(on.id);
    if (signIns) pane.holdPages(signIns.start({ id, session, origin: on.origin, here: on.here, request: on.request }));
  }

  const theirs = make(null);
  const others = new Map<string, Own>();
  const all = () => [theirs, ...others.values()];
  const showing = () => all().find(({ pane }) => pane.bounds())?.pane;

  function of(profile: string | null): Own {
    if (profile === null) return theirs;
    let own = others.get(profile);
    if (!own) {
      own = make(profile);
      others.set(profile, own);
      if (home) begin(own, home);
    }
    return own;
  }

  const fileOf = (name: string, what = '') => path.join(directory, `${name}${what}.json`);

  /** A profile that was deleted. What's left of it on this computer goes too. */
  async function forget(profile: string): Promise<void> {
    if (!home) return;
    const name = `${folderOf(home.id)}-${profile}`;
    const own = others.get(profile);
    others.delete(profile);
    own?.pane.stopDownloads();
    own?.pane.close();
    own?.signIns?.stop();
    const left = session.fromPartition(partitionOf(name));
    await Promise.all([left.clearStorageData(), left.clearCache(), left.clearAuthCache()]).catch(() => {});
    for (const file of [fileOf(name), fileOf(name, '-sign-ins')]) fs.rmSync(file, { force: true });
    if (own) options.tell({ type: 'deleted' }, profile);
  }

  const imports = createImports();
  async function bringIn(profile: string | null, source: string, site?: string): Promise<ImportAnswer | { error: string }> {
    const { signIns } = of(profile);
    if (!signIns) return { error: 'Incognito starts signed out, so there\'s nothing to import into.' };
    try {
      return await imports.run(profile ?? '', async signal => {
        const found = await readPicked(source, { ...options.importing, site, signal });
        unlessStopped(signal);
        return 'cookies' in found ? { imported: await signIns.give(found.cookies, { browser: found.source.browser, site }) } : found;
      });
    } catch (error) {
      if (error instanceof ImportProblem) return { error: error.message };
      throw error;
    }
  }

  /** Any that was deleted while this app wasn't there to hear. */
  async function forgetDeleted(on: BrowserHome): Promise<void> {
    const prefix = `${folderOf(on.id)}-`;
    let files: string[] = [];
    try { files = fs.readdirSync(directory); } catch { /* the first time */ }
    const known = files.flatMap(file => { const id = file.startsWith(prefix) && file.endsWith('.json') ? file.slice(prefix.length, -'.json'.length) : ''; return isNamedProfile(id) && !others.has(id) ? [id] : []; });
    for (const id of known) {
      const answer = await on.request(signInsEndpoint(id), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ store: null, seen: 0, from: null, changes: [] }), signal: AbortSignal.timeout(30_000) }).catch(() => null);
      if (home !== on) return;
      if (answer?.status === GONE) await forget(id);
    }
  }

  return {
    keepsPages: (homeId: string) => theirs.pane.keepsPages(homeId),
    /** Start with a Home, or carry on with it after a reconnect. */
    connect(next: BrowserHome): void {
      if (home && home.id !== next.id) {
        for (const { pane, signIns } of others.values()) { pane.close(); signIns?.stop(); }
        others.clear();
      }
      home = next;
      for (const own of all()) begin(own, next);
      void forgetDeleted(next);
    },
    /** What Ri's page asked for, already known to come from Ri's page. */
    async handle(raw: unknown, profile: unknown = null): Promise<unknown> {
      if (profile !== null && profile !== INCOGNITO && !(typeof profile === 'string' && isNamedProfile(profile))) throw new Error('There is no such profile.');
      const action = desktopBrowserActionSchema.parse(raw);
      if (action.type === 'import-sources') return listImportSources(options.importing?.computer);
      if (action.type === 'import') return bringIn(profile, action.source, action.site);
      if (action.type === 'import-stop') return imports.stop(profile ?? '');
      if (action.type === 'disk-access') { await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'); return true; }
      return of(profile).pane.handle(action);
    },
    openLink: (url: string) => theirs.pane.openLink(url),
    linkWaits: () => all().some(({ pane }) => pane.linkWaits()),
    /** Pages holding something that isn't saved, asked before Ri quits. */
    unsaved: async () => (await Promise.all(all().map(({ pane }) => pane.unsaved()))).flat(),
    bringUp(id: string): void { all().find(({ pane }) => pane.has(id))?.pane.bringUp(id); },
    /** The page Find and the menus act on, while the person is in the browser. */
    page: () => showing()?.page() ?? null,
    bounds: () => showing()?.bounds() ?? null,
    /** The keyboard is in the browser, in a page or in its bar. */
    engaged: () => all().some(({ pane }) => pane.engaged()),
    act(key: BrowserKey): void { all().find(({ pane }) => pane.engaged())?.pane.act(key); },
    downloading: () => all().flatMap(({ pane }) => pane.downloading()),
    stopDownloads(): void { for (const { pane } of all()) pane.stopDownloads(); },
    /** Tell the Home what happened just now, while the pages are still there. */
    async settle(): Promise<void> { await Promise.all(all().map(({ signIns }) => signIns?.settle())); },
    async closeSignIns(): Promise<void> { await Promise.all(all().map(({ signIns }) => signIns?.close())); },
    close(): void { for (const { pane } of all()) pane.close(); },
  };
}

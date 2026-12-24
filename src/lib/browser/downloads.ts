/**
 * What a browser downloads, by the person or an agent.
 *
 * Followed over DevTools rather than through Playwright, which says only that
 * one started and finished. Chromium writes the file to disk itself, and once
 * it's all there it moves into Ri's attachments, so a big one is never held
 * in memory.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Browser } from 'playwright-core';
import type { Attachment } from '@/db/types';
import { saveAttachmentFile } from '@/lib/attachments/save';
import { getBrowserWorkDir } from '@/lib/config/paths';

export interface BrowserDownload {
  id: string;
  name: string;
  /** Where the file came from. */
  site: string;
  state: 'running' | 'done' | 'failed' | 'canceled';
  received: number;
  /** Zero when the site didn't say. */
  total: number;
  file: Attachment | null;
  /** The person started it, not an agent. */
  mine: boolean;
}

/** What was downloaded from one profile's tabs. */
export interface BrowserDownloads {
  /** Newest first. */
  list: BrowserDownload[];
  cancel: (id: string) => Promise<void>;
  /** Forget the ones that ended. The files stay. */
  clear: () => void;
}

/** Whoever's tab a download came from. */
export interface DownloadOwner {
  downloads: BrowserDownloads;
  /** Whether the person started it. */
  mine: () => boolean;
  started: (download: BrowserDownload) => void;
  /** It ended, and `file` is set if it's here. */
  ended: (download: BrowserDownload) => void;
  progress: () => void;
}

export interface DownloadWatch {
  /** Playwright says which page one came from, and the browser where it goes. */
  from: (url: string, name: string, owner: DownloadOwner) => void;
  /** A profile's own list, with what it had before. */
  listFor: (list: BrowserDownload[]) => BrowserDownloads;
}

const REMEMBERED = 30;
/** Bytes arrive far more often than anyone can read a number. */
const PROGRESS_MS = 250;
/** The page it came from is known at once. This is for one that came from none. */
const CLAIM_MS = 2_000;
const UNNAMED = 'download';

interface Known {
  download: BrowserDownload;
  url: string;
  owner: DownloadOwner | null;
  owned: Promise<DownloadOwner>;
  claim: (owner: DownloadOwner) => void;
}

/** Where Chromium writes a file until it's whole. */
function downloadsDir(profile: string): string {
  return path.join(/* turbopackIgnore: true */ getBrowserWorkDir(), 'downloads', profile);
}

/** `other`: who gets one that came from no page. */
export async function watchDownloads(browser: Browser, profile: string, other: () => DownloadOwner | null): Promise<DownloadWatch> {
  const dir = downloadsDir(profile);
  await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  const cdp = await browser.newBrowserCDPSession();
  const known = new Map<string, Known>();
  /** Pages that said so before the browser did. */
  let early: Array<{ url: string; name: string; owner: DownloadOwner; at: number }> = [];
  let toldAt = 0;

  const begin = (download: BrowserDownload, url: string): Known => {
    let claim!: (owner: DownloadOwner) => void;
    const owned = new Promise<DownloadOwner>(resolve => { claim = resolve; });
    const entry: Known = {
      download, url, owner: null, owned,
      claim: owner => {
        if (entry.owner) return;
        entry.owner = owner;
        const { list } = owner.downloads;
        download.mine = owner.mine();
        list.unshift(download);
        for (const old of list.slice(REMEMBERED)) if (old.state !== 'running') list.splice(list.indexOf(old), 1);
        owner.started(download);
        claim(owner);
      },
    };
    known.set(download.id, entry);
    return entry;
  };
  const end = async (id: string, state: 'done' | 'failed' | 'canceled') => {
    const entry = known.get(id);
    if (!entry) return;
    known.delete(id);
    const owner = await entry.owned;
    entry.download.state = state;
    if (state !== 'done') void fs.rm(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, id), { force: true }).catch(() => {});
    owner.ended(entry.download);
  };
  cdp.on('Browser.downloadWillBegin', ({ guid, url, suggestedFilename }) => {
    const name = suggestedFilename || UNNAMED;
    const entry = begin({ id: guid, name, site: siteOf(url), state: 'running', received: 0, total: 0, file: null, mine: false }, url);
    const said = early.find(page => page.url === url && page.name === name);
    if (said) { early = early.filter(page => page !== said); return entry.claim(said.owner); }
    setTimeout(() => { const owner = other(); if (owner) entry.claim(owner); }, CLAIM_MS).unref?.();
  });
  cdp.on('Browser.downloadProgress', ({ guid, receivedBytes, totalBytes, state }) => {
    const entry = known.get(guid);
    if (!entry) return;
    const { download } = entry;
    download.received = receivedBytes;
    download.total = totalBytes;
    if (state === 'canceled') return void end(guid, 'canceled');
    if (state === 'completed') {
      void saveAttachmentFile(path.join(/* turbopackIgnore: true */ dir, guid), download.name).then(
        file => { download.file = file; download.received = download.total = file.size; void end(guid, 'done'); },
        error => { console.warn(`[browser] ${download.name} could not be kept:`, error instanceof Error ? error.message : error); void end(guid, 'failed'); },
      );
      return;
    }
    if (Date.now() - toldAt < PROGRESS_MS) return;
    toldAt = Date.now();
    entry.owner?.progress();
  });
  browser.once('disconnected', () => { for (const id of [...known.keys()]) void end(id, 'failed'); });
  // The same as Playwright asks for, so both hear about it and agree on where it goes.
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: dir, eventsEnabled: true });

  return {
    from(url, suggested, owner) {
      const name = suggested || UNNAMED;
      const entry = [...known.values()].find(begun => !begun.owner && begun.url === url && begun.download.name === name);
      if (entry) return entry.claim(owner);
      const now = Date.now();
      early = [...early.filter(({ at }) => now - at < CLAIM_MS), { url, name, owner, at: now }];
    },
    listFor: list => ({
      list,
      cancel: async id => { if (list.some(download => download.id === id && download.state === 'running')) await cdp.send('Browser.cancelDownload', { guid: id }); },
      clear: () => { list.splice(0, list.length, ...list.filter(({ state }) => state === 'running')); },
    }),
  };
}

/** `blob:https://site/id` is that site's too. */
function siteOf(url: string): string {
  try { return new URL(url.replace(/^blob:/, '')).host.replace(/^www\./, ''); } catch { return ''; }
}

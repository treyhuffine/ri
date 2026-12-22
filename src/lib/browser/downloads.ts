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

export interface BrowserDownloads {
  /** Newest first. */
  list: BrowserDownload[];
  cancel: (id: string) => Promise<void>;
  /** Forget the ones that ended. The files stay. */
  clear: () => void;
}

const REMEMBERED = 30;
/** Bytes arrive far more often than anyone can read a number. */
const PROGRESS_MS = 250;

/** Where Chromium writes a file until it's whole. */
function downloadsDir(profile: string): string {
  return path.join(/* turbopackIgnore: true */ getBrowserWorkDir(), 'downloads', profile);
}

export async function watchDownloads(browser: Browser, profile: string, tell: {
  /** Whether the person started it. */
  mine: () => boolean;
  started: (download: BrowserDownload) => void;
  /** It ended, and `file` is set if it's here. */
  ended: (download: BrowserDownload) => void;
  progress: () => void;
}, earlier: BrowserDownload[] = []): Promise<BrowserDownloads> {
  const dir = downloadsDir(profile);
  await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  const cdp = await browser.newBrowserCDPSession();
  const list = [...earlier];
  let toldAt = 0;

  const end = (download: BrowserDownload, state: 'done' | 'failed' | 'canceled') => {
    if (download.state !== 'running') return;
    download.state = state;
    if (state !== 'done') void fs.rm(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, download.id), { force: true }).catch(() => {});
    tell.ended(download);
  };
  cdp.on('Browser.downloadWillBegin', ({ guid, url, suggestedFilename }) => {
    const download: BrowserDownload = { id: guid, name: suggestedFilename || 'download', site: siteOf(url), state: 'running', received: 0, total: 0, file: null, mine: tell.mine() };
    list.unshift(download);
    for (const old of list.slice(REMEMBERED)) if (old.state !== 'running') list.splice(list.indexOf(old), 1);
    tell.started(download);
  });
  cdp.on('Browser.downloadProgress', ({ guid, receivedBytes, totalBytes, state }) => {
    const download = list.find(({ id }) => id === guid);
    if (!download || download.state !== 'running') return;
    download.received = receivedBytes;
    download.total = totalBytes;
    if (state === 'canceled') return end(download, 'canceled');
    if (state === 'completed') {
      void saveAttachmentFile(path.join(/* turbopackIgnore: true */ dir, guid), download.name).then(
        file => { download.file = file; download.received = download.total = file.size; end(download, 'done'); },
        error => { console.warn(`[browser] ${download.name} could not be kept:`, error instanceof Error ? error.message : error); end(download, 'failed'); },
      );
      return;
    }
    if (Date.now() - toldAt < PROGRESS_MS) return;
    toldAt = Date.now();
    tell.progress();
  });
  browser.once('disconnected', () => { for (const download of list) end(download, 'failed'); });
  // The same as Playwright asks for, so both hear about it and agree on where it goes.
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: dir, eventsEnabled: true });

  return {
    list,
    cancel: async id => {
      const download = list.find(download => download.id === id);
      if (download?.state === 'running') await cdp.send('Browser.cancelDownload', { guid: id });
    },
    clear: () => { list.splice(0, list.length, ...list.filter(({ state }) => state === 'running')); },
  };
}

/** `blob:https://site/id` is that site's too. */
function siteOf(url: string): string {
  try { return new URL(url.replace(/^blob:/, '')).host.replace(/^www\./, ''); } catch { return ''; }
}

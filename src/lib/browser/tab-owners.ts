/**
 * Whose each tab is, in a browser that a person and their agents share. A
 * small file beside the profile (`ri-tabs.json`), so tabs go back to the
 * right one after Ri or the browser starts again, and an agent whose tabs were
 * put away gets them back.
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileAsync } from '@/lib/config/atomic-write';
import { getBrowserProfileDir } from '@/lib/config/paths';
import { untraced } from '@/lib/utils/untraced';

export interface KeptTab {
  /** DevTools' id for it, which it has until the browser closes. */
  id: string;
  url: string;
  /** The one last in front. */
  front?: boolean;
  /** The chats that are on it. */
  chats?: string[];
  /** The ones of them that only look at it, since it's someone else's. */
  borrowed?: string[];
  /** The person filled something in on the page that's there. */
  filled?: boolean;
}

/** By the profile whose tabs they are. */
export type KeptTabs = Record<string, KeptTab[]>;

const fileOf = (browser: string) => path.join(/* turbopackIgnore: true */ getBrowserProfileDir(browser), 'ri-tabs.json');

/** `alone`: everyone else's were closed before it was, so all it brings back is its own. */
export function readTabs(browser: string): { tabs: KeptTabs; alone: boolean } {
  try {
    const { tabs, alone } = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ fileOf(browser), 'utf8')) as { tabs?: KeptTabs; alone?: boolean };
    return {
      tabs: Object.fromEntries(Object.entries(tabs ?? {}).map(([owner, kept]) => [owner, kept.filter(tab => typeof tab?.id === 'string' && typeof tab.url === 'string')])),
      alone: alone === true,
    };
  } catch { return { tabs: {}, alone: false }; }
}

export const writeTabs = (browser: string, tabs: KeptTabs, alone = false): Promise<void> =>
  atomicWriteFileAsync(untraced(fileOf(browser)), JSON.stringify({ version: 1, tabs, ...(alone ? { alone } : {}) }));

/** The last few, and always the one in front. */
export const latest = <T>(tabs: T[], most: number, inFront: (tab: T) => boolean): T[] => tabs.filter((tab, index) => index >= tabs.length - most || inFront(tab));

/**
 * Finds whose the open tabs are. A browser that started again gave them all
 * new ids, so there it goes by the page. `loosely` goes by the site: one can
 * lead somewhere else on it than last time. Each kept tab is found once, and
 * `first`'s before anyone else's on the same page.
 */
export function tabFinder(kept: KeptTabs, started: boolean, first: string): (open: { id: string | null; url: string }, loosely?: boolean) => KeptTab & { owner: string } | null {
  const left = Object.entries(kept).sort(([a], [b]) => Number(b === first) - Number(a === first)).flatMap(([owner, tabs]) => tabs.map(tab => ({ owner, ...tab })));
  return ({ id, url }, loosely = false) => {
    const site = loosely ? siteOf(url) : null;
    const at = left.findIndex(tab => (started ? (loosely ? site !== null && siteOf(tab.url) === site : tab.url === url) : tab.id === id));
    return at < 0 ? null : left.splice(at, 1)[0];
  };
}

function siteOf(url: string): string | null {
  try { const { origin } = new URL(url); return origin === 'null' ? null : origin; } catch { return null; }
}

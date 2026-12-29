/**
 * How an agent asked to see a page: as a phone shows it, or in the dark.
 *
 * It's for the agent's steps alone. A page the person uses fits their own
 * screen, so theirs is put back whenever the page is theirs, and the agent's
 * comes back with its next step.
 */
import type { CDPSession, Page } from 'playwright-core';
import { processState } from '@/lib/process-state';
import type { BrowserSession } from './runtime';
import type { BrowserViewSize } from './viewer-contract';

export const PAGE_DEVICES = ['phone', 'tablet', 'computer'] as const;
export const PAGE_APPEARANCES = ['light', 'dark'] as const;
export type PageDevice = (typeof PAGE_DEVICES)[number];
export type PageAppearance = (typeof PAGE_APPEARANCES)[number];

/** Common ones, held upright. Twice as sharp is plenty to check a layout by. */
const SIZES: Record<PageDevice, BrowserViewSize | null> = {
  phone: { width: 390, height: 844, scale: 2 },
  tablet: { width: 820, height: 1180, scale: 2 },
  computer: null,
};

interface Looks { device: PageDevice; appearance: PageAppearance; worn: boolean; cdp: CDPSession }
const looks = processState('browser.looks', () => new WeakMap<Page, Looks>());

const isPlain = ({ device, appearance }: Pick<Looks, 'device' | 'appearance'>) => device === 'computer' && appearance === 'light';

/** What an agent's page is shown as, for its results. Nothing when it's as usual. */
export function looksOf(page: Page): { device: PageDevice; appearance: PageAppearance } | undefined {
  const own = looks.get(page);
  return own && { device: own.device, appearance: own.appearance };
}

/** The size an agent has it at. */
export const deviceSize = (page: Page): BrowserViewSize | null => SIZES[looks.get(page)?.device ?? 'computer'];

export async function setLooks({ agent, view }: BrowserSession, page: Page, change: { device?: PageDevice; appearance?: PageAppearance }): Promise<void> {
  const was = looks.get(page);
  const next = { device: change.device ?? was?.device ?? 'computer', appearance: change.appearance ?? was?.appearance ?? 'light' };
  if (!was && isPlain(next)) return;
  const own = was ?? { ...next, worn: false, cdp: await agent.context.newCDPSession(page) };
  Object.assign(own, next);
  looks.set(page, own);
  // A screen that shows the page holds it to a size, so it has to know first.
  await view?.refit(page);
  await wear(page, own);
  if (!isPlain(own)) return;
  looks.delete(page);
  void own.cdp.detach().catch(() => {});
}

/** Before an agent's step. Whoever looked at the page meanwhile had it their way. */
export async function putOnLooks(page: Page): Promise<void> {
  const own = looks.get(page);
  if (own) await wear(page, own);
}

async function wear(page: Page, own: Looks): Promise<void> {
  const size = deviceSize(page);
  const back = !own.worn;
  own.worn = true;
  await Promise.all([
    // Chromium takes no notice of a size it was given before, even when someone's screen has changed it since.
    size && back ? own.cdp.send('Emulation.clearDeviceMetricsOverride') : null,
    size ? own.cdp.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: size.scale, mobile: true })
      : own.cdp.send('Emulation.clearDeviceMetricsOverride'),
    own.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: !!size }),
    own.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: own.appearance === 'dark' ? 'dark' : '' }] }),
  ]);
}

/** A screen that showed the page is gone, and the size went with it. */
export function loseSize(page: Page): void {
  const own = looks.get(page);
  if (own) own.worn = false;
}

/** The person has the page. Its size is the view's to set (viewer-service.ts). */
export function takeOffLooks(page: Page): void {
  const own = looks.get(page);
  if (!own?.worn) return;
  own.worn = false;
  void own.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
  void own.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: '' }] }).catch(() => {});
}

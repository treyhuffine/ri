import type { Page } from 'playwright-core';

/** Points of the screen its hardware covers, as iOS reports them to an installed app. */
export const IPHONE_UPRIGHT = { top: 0, right: 0, bottom: 34, left: 0 };
export const IPHONE_SIDEWAYS = { top: 0, right: 62, bottom: 21, left: 62 };

/** Real `env(safe-area-inset-*)` values, which a desktop browser otherwise resolves to 0. */
export async function setSafeArea(page: Page, insets: typeof IPHONE_UPRIGHT) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets });
}

import type { Page } from 'playwright-core';
import { expect, it } from 'vitest';
import { targetIdOf, type BrowserSession } from './runtime';

it('names a tab without waiting for its page to let go', async () => {
  // A tab opened behind on a busy computer. The browser knows it, and its page answers seconds later.
  const cdp = { send: async () => ({ targetInfo: { targetId: 'the-tab' } }), detach: () => new Promise<void>(() => {}) };
  const session = { agent: { context: { newCDPSession: async () => cdp } } } as unknown as BrowserSession;
  const answer = await Promise.race([targetIdOf(session, {} as Page), new Promise(resolve => setTimeout(resolve, 1_000, 'still waiting'))]);
  expect(answer).toBe('the-tab');
});

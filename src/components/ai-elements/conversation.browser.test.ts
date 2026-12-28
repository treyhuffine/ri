/**
 * A chat follows a reply as it streams in, until you scroll up to read. The
 * library that does it only hears a wheel over a box with `overflow: auto`, so a
 * change to how the chat's box scrolls can break this without anything looking
 * different (docs/sideways-scrolling.md).
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { webkit, type Browser } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { BROWSER_SETUP_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
let safari: Browser;
beforeAll(async () => {
  [fixture, safari] = await Promise.all([
    browserFixture(`
      import { useEffect, useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { Conversation, ConversationContent } from './src/components/ai-elements/conversation';
      function Streaming() {
        const [lines, setLines] = useState(60);
        useEffect(() => { const timer = setInterval(() => setLines((n) => n + 1), 30); return () => clearInterval(timer); }, []);
        return <ConversationContent>{Array.from({ length: lines }, (_, i) => <p key={i}>Line {i} of a long reply</p>)}</ConversationContent>;
      }
      createRoot(document.getElementById('root')).render(
        <div className="flex h-[600px] flex-col"><Conversation initial="instant"><Streaming /></Conversation></div>);
    `, [], { css: true }),
    webkit.launch(),
  ]);
}, BROWSER_SETUP_MS);
afterAll(async () => { await Promise.all([fixture?.close(), safari?.close()]); });

for (const engine of ['chromium', 'webkit'] as const) {
  it(`stays where you scroll to while a reply streams in, in ${engine}`, async () => {
    const page = testTimeouts(await (engine === 'webkit' ? safari : fixture.browser).newPage({ viewport: { width: 900, height: 600 } }), 10_000);
    try {
      await page.goto(fixture.url);
      const box = page.locator('[role=log] > :first-child');
      const at = () => box.evaluate((element) => ({ top: element.scrollTop, height: element.scrollHeight }));
      const grown = async (by: number) => {
        const { height } = await at();
        await expect.poll(async () => (await at()).height, { timeout: 10_000 }).toBeGreaterThan(height + by);
        return at();
      };
      const opened = await at();
      expect((await grown(300)).top, 'follows the reply').toBeGreaterThan(opened.top);
      await page.mouse.move(450, 300);
      await page.mouse.wheel(0, -200);
      // Past the end of the wheel's own glide.
      const read = await grown(300);
      expect((await grown(600)).top, 'stays put').toBeLessThanOrEqual(read.top);
    } finally { await page.close(); }
  }, 60_000);
}

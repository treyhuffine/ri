import { afterAll, beforeAll, expect, it } from 'vitest';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { ResultRenderer } from './src/components/chat-ui/handoffs/result-renderer';
    const params = new URLSearchParams(location.search);
    document.documentElement.classList.toggle('dark', params.has('dark'));
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}>
        <main style={{ width: params.has('panel') ? 360 : '100%', maxWidth: '100%', padding: 12 }}>
          <ResultRenderer resultId="saved" sessionId="chat" placement={{ replaced: false, actionable: true, summarized: true, answerLength: 1000 }} />
        </main>
      </QueryClientProvider>
    );
  `, [{
    name: 'handoff-state',
    setup(build) {
      const stubs: Record<string, string> = {
        '@/hooks/use-results': `
          const params = new URLSearchParams(location.search);
          const long = params.has('long');
          const preview = params.has('preview');
          const decision = params.has('decision');
          const result = {
            id: 'saved', title: 'The mobile preview is ready', body: 'The mobile preview is ready to check.',
            createdAt: '2026-12-12T12:00:00Z', links: long ? [{ kind: 'url', label: 'Open the full mobile preview and check the shared link fallback on your phone', url: 'https://example.com/preview' }] : [],
            attachments: preview ? [{ fileName: 'saved.html', mimeType: 'text/plain', originalName: 'Calendar.html' }] : [],
            sourceChatSessionId: 'chat', codeRevision: { commitSha: 'abc123', workingTreeState: 'clean' },
            walkthrough: {
              tryIt: preview ? [{ kind: 'preview', previewTargetId: 'calendar', path: '/tasks?view=day#today', label: 'Open preview' }] : undefined,
              checked: ['Ran the preview checks', 'Read the report', 'Checked the fallback'],
              changes: params.has('changes') ? [{ repo: 'acme/planner', number: 80, branch: 'fix', base: 'main',
                headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), fileName: 'saved.patch', digest: 'd' }] : undefined,
              decision: decision ? { question: 'Publish the preview?', options: [
                { label: 'Publish now', detail: 'Use this preview.', message: 'Publish it.', recommended: true },
                { label: 'Wait', detail: 'Keep it private.', message: 'Wait.' },
              ] } : undefined,
              nextStep: preview ? undefined : { label: long ? 'Fix the temporary shared-link range and verify the fallback on a phone' : 'Fix the temporary shared-link range', message: 'Fix the shared-link range and check it again.' },
            },
          };
          const review = {
            id: 'review', createdAt: '2026-12-12T12:00:00Z', status: 'completed', provenance: { independence: 'reported' },
            report: { id: 'report', body: 'The prior reviewer passed the market-reference logic and requested screenshots and a manual fallback label.\\n\\nThe fallback label is missing on phones.', attachments: [], links: [] },
          };
          const mutation = { isPending: false, mutate() {}, async mutateAsync() {} };
          export const useResult = () => ({ data: { result, aiReviews: preview || long || decision ? [] : [review], reviews: [], successorId: null, reviewTargetId: null } });
          export const useCancelResultReview = () => mutation;
          export const useRetryResultFeedback = () => mutation;
        `,
        '@/hooks/use-execution': `export const useSendMessage = () => ({ isPending: false, mutate(message) { window.__sent = message; } });`,
        '@/hooks/use-execution-actions': `
          const params = new URLSearchParams(location.search);
          // ?changes: the chat's PR is the saved change. ?moved: it has a newer commit since.
          const pr = { url: 'https://github.com/acme/planner/pull/80', headSha: (params.has('moved') ? 'c' : 'a').repeat(40),
            checks: { state: 'passing', total: 2, passed: 2, failed: 0, pending: 0 } };
          export const useSessionPr = () => ({ data: params.has('changes') ? { pr } : undefined });
        `,
        '@/hooks/use-session-stream': `export const useSessionStream = () => {};`,
        '@/lib/api/fs': `export const clientIsHost = () => false;`,
        '@/components/home/home-link': `export const HomeLink = (props) => <a {...props} />;`,
        '@/components/chat-ui/member-attribution': `export const useSavedWorkAuthor = () => () => 'agent';`,
        '@/components/chat-ui/artifacts/message-file-chip': `export const MessageFileChip = () => null;`,
        '@/components/chat-ui/artifacts/message-file-strip': `export const MessageFileStrip = () => null;`,
        './result-body': `export const ResultBody = ({ result }) => <p>{result.body}</p>;`,
        '@/lib/api/client': `export const apiErrorText = error => error.message; export const syncSessionCookie = async () => {};`,
        '@/lib/api/results': `
          window.opened = [];
          const status = () => ({ serverStatus: window.stopped ? 'stopped' : 'running', port: 43210,
            localUrl: window.stopped ? null : 'http://localhost:43210', remoteUrl: null });
          export const workResultsApi = {
            async openPreview(id, targetId, remote) {
              window.opened.push({ id, targetId, remote });
              if (window.failNext) { window.failNext = false; throw new Error('App unavailable'); }
              window.stopped = false;
              return status();
            },
            async preview() { return status(); }
          };`,
        './result-ai-review': `export const ResultAiReview = () => null; export const ReviewerAttention = () => null;`,
        './result-github-checks': `export const ResultGithubChecks = () => null;`,
      };
      for (const [spec, contents] of Object.entries(stubs)) {
        build.onResolve({ filter: new RegExp('^' + spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') }, () => ({ path: spec, namespace: 'fixture' }));
        build.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => args.path === spec ? { contents, loader: 'tsx', resolveDir: process.cwd() } : undefined);
      }
    },
  }], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

async function open(width: number, query = '') {
  const page = testTimeouts(await fixture.browser.newPage({ viewport: { width, height: 900 } }), 8_000);
  await page.goto(`${fixture.url}/?${query}`);
  await page.getByRole('article', { name: 'Handoff' }).waitFor();
  return page;
}

async function expectContainedActions(page: Page) {
  const overflow = await page.getByRole('article', { name: 'Handoff' }).evaluate((card) => {
    const bounds = card.getBoundingClientRect();
    return [...card.querySelectorAll('button, a')].filter((el) => {
      const rect = el.getBoundingClientRect();
      return rect.left < bounds.left || rect.right > bounds.right || el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
    }).map((el) => el.textContent);
  });
  expect(overflow).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(await page.evaluate(() => innerWidth));
}

for (const { width, query } of [{ width: 320, query: '' }, { width: 393, query: '' }, { width: 430, query: '' }, { width: 1000, query: 'panel' }]) {
  it(`keeps a reported review readable above the next step at ${width}px ${query}`, async () => {
    const page = await open(width, query);
    try {
      const text = page.getByText(/^The agent reports another agent reviewed it:/);
      const review = await text.boundingBox();
      const next = page.getByRole('button', { name: 'Fix the temporary shared-link range', exact: true });
      const action = await next.boundingBox();
      // A readable paragraph, not the single-word column caused by a zero-basis flex item.
      expect(review!.width).toBeGreaterThan(180);
      expect(action!.y).toBeGreaterThanOrEqual(review!.y + review!.height);
      await expectContainedActions(page);
      if (process.env.RI_HANDOFF_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.RI_HANDOFF_SCREENSHOTS, `handoff-${query || 'phone'}-${width}.png`) });
      // The findings open on the card, whole, and fold away again.
      expect(await page.getByText('The fallback label is missing on phones.').count()).toBe(0);
      await page.getByRole('button', { name: 'Read findings', exact: true }).click();
      expect(await page.getByText('The fallback label is missing on phones.').isVisible()).toBe(true);
      await expectContainedActions(page);
      await page.getByRole('button', { name: 'Hide findings', exact: true }).click();
      expect(await page.getByText('The fallback label is missing on phones.').count()).toBe(0);
      await page.getByRole('button', { name: '3 checks', exact: true }).click();
      expect(await page.getByText('Ran the preview checks', { exact: true }).isVisible()).toBe(true);
      await next.click();
      expect(await page.evaluate(() => (window as unknown as { __sent: string }).__sent)).toBe('Fix the shared-link range and check it again.');
    } finally { await page.close(); }
  });
}

for (const width of [320, 393, 1000]) {
  it(`wraps long action and link labels inside the card at ${width}px`, async () => {
    const page = await open(width, 'long');
    try {
      await expectContainedActions(page);
      expect(await page.locator('footer').getByRole('button').count()).toBe(1);
      if (process.env.RI_HANDOFF_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.RI_HANDOFF_SCREENSHOTS, `handoff-long-labels-${width}.png`) });
      await page.getByRole('button', { name: 'Fix the temporary shared-link range and verify the fallback on a phone', exact: true }).click();
      expect(await page.evaluate(() => (window as unknown as { __sent: string }).__sent)).toBe('Fix the shared-link range and check it again.');
    } finally { await page.close(); }
  });
}

for (const theme of ['light', 'dark']) {
  it(`keeps a visible decision heading and a subtle fill until hover in ${theme} mode`, async () => {
    const page = await open(760, 'decision&' + theme);
    try {
      expect(await page.getByRole('heading', { name: 'Your decision' }).isVisible()).toBe(true);
      const choice = page.getByRole('button', { name: /^Publish now/ });
      const read = () => choice.evaluate(el => {
        const style = getComputedStyle(el);
        return {
          fill: style.backgroundColor, padding: style.paddingBlockStart,
          subtle: style.getPropertyValue('--track-subtle').trim(), hover: style.getPropertyValue('--selected').trim(),
        };
      });
      const rest = await read();
      expect(rest.padding).toBe('8px');
      expect(rest.fill).toBe(rest.subtle);
      expect(rest.subtle).not.toBe(rest.hover);
      await choice.hover();
      expect((await read()).fill).toBe(rest.hover);
      await page.mouse.move(0, 0);
      expect((await read()).fill).toBe(rest.fill);
      await choice.click();
      expect(await page.evaluate(() => (window as unknown as { __sent: string }).__sent)).toBe('Publish it.');
    } finally { await page.close(); }
  });
}

it('shows live checks on a saved change while its PR still points at the saved commit', async () => {
  for (const [query, shown] of [['changes', 1], ['changes&moved', 0]] as const) {
    const page = await open(1000, query);
    try {
      await page.getByRole('link', { name: /acme\/planner #80/ }).waitFor();
      expect(await page.getByText('· checks passed').count()).toBe(shown);
    } finally { await page.close(); }
  }
});

it('waits for a click, starts on the saved page, and can recover after a stop or failed open', async () => {
  const page = await open(393, 'preview');
  try {
    await page.route('http://localhost:43210/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>Today</h1>' }));
    expect(await page.evaluate('window.opened')).toEqual([]);
    await page.route('**/api/attachments/saved.html?handoff=saved&theme=*', route => route.fulfill({ contentType: 'text/html', body: '<button>Saved calendar</button>' }));
    const before = page.url();
    await page.getByRole('button', { name: 'Open Calendar.html' }).click();
    await page.frameLocator('iframe').getByText('Saved calendar').waitFor();
    expect(await page.locator('iframe').getAttribute('sandbox')).toBe('allow-scripts');
    expect(page.url()).toBe(before);
    await page.getByRole('button', { name: 'Close Calendar.html' }).click();
    expect(await page.getByRole('link', { name: 'Download Calendar.html' }).getAttribute('href')).toContain('?download=1&name=Calendar.html');
    await expectContainedActions(page);
    if (process.env.RI_HANDOFF_SCREENSHOTS) await page.getByRole('article').screenshot({ path: path.join(process.env.RI_HANDOFF_SCREENSHOTS, 'handoff-managed.png') });
    const openButton = page.getByRole('button', { name: 'Open preview' });
    await openButton.click();
    const frame = page.frameLocator('iframe').getByText('Today');
    await frame.waitFor();
    expect(await page.evaluate('window.opened')).toEqual([{ id: 'saved', targetId: 'calendar', remote: false }]);
    expect(await page.getByRole('link', { name: 'Open in new tab' }).getAttribute('href')).toBe('http://localhost:43210/tasks?view=day#today');
    await expectContainedActions(page);
    await page.evaluate('window.stopped = true');
    await page.getByRole('button', { name: 'Restart preview' }).click();
    await frame.waitFor();
    await page.getByRole('button', { name: 'Close preview' }).click();
    await page.evaluate('window.failNext = true');
    await openButton.click();
    await page.getByText('App unavailable').waitFor();
    expect(await page.locator('iframe').count()).toBe(0);
    await page.getByRole('button', { name: 'Try again' }).click();
    await frame.waitFor();
  } finally { await page.close(); }
}, 25_000);

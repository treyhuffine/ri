import { afterAll, beforeAll, expect, it } from 'vitest';
import { browserFixture } from '@/test/fixtures/browser-fixture';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { TipProvider } from '@/components/ui/tip';
    import { CodeReview } from '@/components/code-review/code-review';
    import { QueryClientProvider } from '@tanstack/react-query';
    import { getQueryClient } from '@/lib/query/client';
    import { refreshCodeReview } from '@/hooks/use-code-review';
    window.addEventListener('push', () => refreshCodeReview(getQueryClient()));
    document.documentElement.classList.toggle('dark',location.search.includes('dark'));
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={getQueryClient()}>
      <TipProvider><CodeReview /></TipProvider>
    </QueryClientProvider>);
  `, [{
    name: 'isolated-review',
    setup(build) {
      build.onResolve({ filter: /^@\/(contexts\/work-context|hooks\/use-(folder|execution)|lib\/trpc\/client)$/ },
        args => ({ path: args.path, namespace: 'review' }));
      build.onLoad({ filter: /.*/, namespace: 'review' }, () => ({
        resolveDir: process.cwd(),
        contents: `
          import { createTRPCOptionsProxy } from '@trpc/tanstack-react-query';
          import { createTRPCClient, httpLink } from '@trpc/client';
          import { getQueryClient } from '@/lib/query/client';
          export const trpc = createTRPCOptionsProxy({
            client: createTRPCClient({links:[httpLink({url:'/api/trpc'})]}), queryClient:getQueryClient,
          });
          export const useWorkNavigation = () => ({ openExecution: id => document.body.dataset.chat=id });
          export const useSendMessage = () => ({ mutateAsync: async text => { document.body.dataset.sent=text; } });
          export const useFolderBaseFile = () => ({});
          export const useFolderFile = () => ({});
        `,
      }));
    },
  }], { css: true });
});
afterAll(async () => { await fixture?.close(); });

const titles = ['Keep the selected day when switching calendar views', 'Retry failed downloads from the task list',
  'Preserve keyboard focus when closing a chat', 'Add search to the activity log', 'Keep offline edits in sync',
  'Move delivery receipts into the conversation', 'Fix the preview toolbar on narrow screens', 'Show the current time zone'];
const pr = (number: number) => ({
  repo: 'acme/planner', number, url: 'https://github.com/acme/planner/pull/' + number,
  title: titles[number - 1] ?? 'Review a pasted link', author: number > 2 ? 'sam' : 'riley', state: 'OPEN',
  draft: number === 3, head: 'fix/keep-selected-day', base: 'main', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40),
  updatedAt: new Date(Date.now() - number * 600000).toISOString(), createdAt: new Date(Date.now() - 3600000).toISOString(),
  additions: 84, deletions: 12, labels: ['Calendar', 'Bug'], reviewers: [{ name: 'sam', state: 'REQUESTED' }],
  runs: [{ name: 'Typecheck and lint', state: 'passed' }, { name: 'Browser tests', state: 'pending' }],
  mergeable: 'MERGEABLE', mergeMethods: ['squash', 'merge'], canUpdate: true,
  body: 'The calendar keeps the date you selected when you switch between **Day** and **Week**.\n\n## What changed\n\n- Remember the selected date when you change views.\n- Keep today visible when you first open the calendar.\n\n## How to check\n\nSelect Friday, switch to Week, then switch back to Day. Friday should still be selected.',
});

async function screen(width: number, theme: string) {
  const page = await fixture.browser.newPage({ viewport: { width, height: 820 }, hasTouch: width < 768 });
  page.setDefaultTimeout(4000);
  const submitted: unknown[] = [];
  const errors: string[] = [];
  let pushed = false;
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/api/trpc/**', async route => {
    const url = new URL(route.request().url());
    const op = url.pathname.split('.').at(-1);
    const input = JSON.parse(url.searchParams.get('input') ?? '{}');
    const viewer = 'sam';
    if (op === 'submit') submitted.push(route.request().postDataJSON());
    const data = op === 'inbox' ? { viewer, authored: [3,4,5,6,7,8].map(pr), requested: [pr(1),pr(2)] } :
      op === 'pull' ? { viewer, pull: pushed ?
        { ...pr(input.number), headSha: 'c'.repeat(40), title: 'Updated title' } : pr(input.number), chats: input.number === 1 ? [{
        sessionId: 'chat', type: 'execution', status: 'active', source: 'created', label: 'Keep the selected day',
        resultId: 'r1', resultTitle: 'Calendar handoff',
      }] : [] } :
      op === 'files' ? { local: true, files: ['calendar.ts', 'dates.ts'].map(path => ({ path, status: 'modified', additions: 1, deletions: 1 })) } :
      op === 'file' ? { kind: 'split', base: 'const day = today;', current: 'const day = selected;' } : { ok: true };
    await route.fulfill({ json: { result: { data } } });
  });
  await page.goto(fixture.url + '/?' + theme);
  return { page, submitted, errors, push: async () => {
    pushed = true;
    await page.evaluate(() => window.dispatchEvent(new Event('push')));
  } };
}

for (const [width, theme] of [[1360, 'light'], [850, 'dark'], [375, 'dark']] as const) {
  it(`navigates the real inbox, tabs and confirmation at ${width}px`, async () => {
    const { page, submitted, errors } = await screen(width, theme);
    try {
      await page.getByRole('button', { name: titles[0] }).click();
      await page.getByRole('heading', { name: titles[0] }).waitFor();
      if (process.env.REVIEW_SCREENSHOTS) await page.screenshot({ path: process.env.REVIEW_SCREENSHOTS + '/review-' + width + '.png' });
      const dialog = page.getByRole('dialog');
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.getByRole('tab', { name: 'Changes' }).click();
      await page.locator('.cm-mergeView').waitFor();
      if (process.env.REVIEW_SCREENSHOTS && width === 1360) {
        await page.screenshot({ path: process.env.REVIEW_SCREENSHOTS + '/comparison.png' });
      }
      await page.getByRole('button', { name: 'Next file' }).click();
      expect(await page.getByRole('combobox', { name: 'Changed file' }).inputValue()).toBe('1');
      await page.getByRole('button', { name: 'Approve' }).click();
      expect(submitted).toHaveLength(0);
      await page.getByRole('dialog', { name: 'Review on GitHub' }).getByRole('button', { name: 'Approve' }).click();
      await expect.poll(() => submitted).toMatchObject([{ action: 'APPROVE', number: 1, headSha: 'a'.repeat(40) }]);
      if (width < 768) await page.getByRole('button', { name: 'Back to pull requests' }).click();
      const field = page.getByRole('searchbox');
      await field.fill('downloads');
      expect(await page.getByRole('button', { name: titles[0] }).count()).toBe(0);
      await field.fill('https://github.com/acme/planner/pull/25/files');
      await field.press('Enter');
      await page.getByRole('heading', { name: 'Review a pasted link' }).waitFor();
      expect(await page.getByRole('button', { name: 'Approve' }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  });
}

it('sends a question and URL to the linked chat', async () => {
  const { page } = await screen(1280, 'dark');
  try {
    await page.getByRole('textbox', { name: 'Question for the chat' }).fill('What did you test?');
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect.poll(() => page.locator('body').getAttribute('data-chat')).toBe('chat');
    expect(await page.locator('body').getAttribute('data-sent')).toContain(pr(1).url);
  } finally { await page.close(); }
});

it('keeps a pending review bound to the version the person saw before a push', async () => {
  const { page, submitted, push } = await screen(1280, 'light');
  try {
    await page.getByRole('button', { name: 'Review', exact: true }).click();
    const form = page.getByRole('dialog', { name: 'Review on GitHub' });
    await form.getByLabel('Review decision').selectOption('REQUEST_CHANGES');
    const submit = form.getByRole('button', { name: 'Request changes' });
    expect(await submit.isDisabled()).toBe(true);
    await form.getByRole('textbox').fill('Please add a test for Friday.');
    await push();
    await page.getByText('Updated title', { exact: true }).waitFor();
    await submit.click();
    await expect.poll(() => submitted).toMatchObject([{ action: 'REQUEST_CHANGES', headSha: 'a'.repeat(40) }]);
  } finally { await page.close(); }
});

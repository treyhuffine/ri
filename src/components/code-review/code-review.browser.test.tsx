import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { TipProvider } from '@/components/ui/tip';
    import { changeAttributes, changeUrl } from '@/lib/client/pull-navigation';
    import { CodeReview } from '@/components/code-review/code-review';
    import { QueryClientProvider } from '@tanstack/react-query';
    import { getQueryClient } from '@/lib/query/client';
    import { refreshCodeReview } from '@/hooks/use-code-review';
    import { chatPullLink, setPullLinks, requestPull } from '@/lib/client/pull-navigation';
    window.setPullLinks = setPullLinks;
    window.requestPull = requestPull;
    document.addEventListener('click', e => {
      const ref = chatPullLink(e);
      if (ref) requestPull('home', ref);
      if (e.target.closest('[data-chat-links] a, [data-handoff="links"] a, a[data-handoff="action"]')) e.preventDefault();
    }, true);
    window.addEventListener('push', () => refreshCodeReview(getQueryClient()));
    document.documentElement.classList.toggle('dark',location.search.includes('dark'));
    const attached = location.search.includes('attached');
    const changes = [
      {repo:'acme/planner', number:1, snapshot:{headSha:'a'.repeat(40),baseSha:'b'.repeat(40),base:'main',number:1}},
      {repo:'acme/tool', snapshot:{branch:'local',fileName:'123.patch',headSha:'a'.repeat(40),baseSha:'b'.repeat(40)}},
    ];
    // ?pending: open as a chat whose own PR is still being looked up.
    function Harness() {
      const [chat, setChat] = React.useState(location.search.includes('pending') ? { pending: true } : {});
      React.useEffect(() => {
        const found = () => setChat({ url: 'https://github.com/acme/planner/pull/5' });
        window.addEventListener('chat-pr', found);
        return () => window.removeEventListener('chat-pr', found);
      }, []);
      // ?beside: beside a chat, which can be left and come back to.
      const [here, setHere] = React.useState(true);
      React.useEffect(() => { window.setHere = setHere; }, []);
      if (location.search.includes('beside')) return here && <CodeReview active scope="chat-1" place="chat-1" owner={{ sessionId: 'chat-1' }}
        onAddToChat={() => {}} />;
      return <CodeReview active initialUrl={chat.url} initialPending={chat.pending} onAddToChat={pull => document.body.dataset.draft=pull.url} />;
    }
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={getQueryClient()}>
      <TipProvider>
        {attached && <div data-chat-links="">{changes.map(({repo,snapshot}) => {
          const change = {repo,...snapshot};
          return <a key={repo} href={changeUrl(change)} {...changeAttributes(change)}>{repo}</a>;
        })}</div>}
        <div style={{height:attached?'80vh':'100vh'}}><Harness /></div></TipProvider>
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
  // Every other author has a picture, so both the picture and the initial show.
  avatar: number % 2 ? 'https://avatars.githubusercontent.com/u/' + number + '?v=4' : null,
  draft: number === 3, head: 'fix/keep-selected-day', base: 'main', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40),
  updatedAt: new Date(Date.now() - number * 600000).toISOString(), createdAt: new Date(Date.now() - 3600000).toISOString(),
  additions: 84, deletions: 12, labels: ['Calendar', 'Bug'],
  // Robin was asked on GitHub but isn't among the people GitHub suggests here.
  reviewers: [{ name: 'sam', state: 'REQUESTED' }, { name: 'robin', state: 'REQUESTED' }],
  runs: [{ name: 'Typecheck and lint', state: 'passed' }, { name: 'Browser tests', state: 'pending' }],
  mergeable: 'MERGEABLE', mergeMethods: ['squash', 'merge'], canUpdate: true,
  body: 'The calendar keeps the date you selected when you switch between **Day** and **Week**.\n\n## What changed\n\n- Remember the selected date when you change views.\n- Keep today visible when you first open the calendar.\n\n## How to check\n\nSelect Friday, switch to Week, then switch back to Day. Friday should still be selected.',
});

type ChangedFile = { path: string; status: string; additions: number; deletions: number };
// Sixty changed lines, so each file is taller than the screen in either view.
const tallLines = Array.from({ length: 60 }, (_, i) => i);
const tallFile = {
  kind: 'split', base: tallLines.map(i => `const before${i} = ${i};`).join('\n'), current: tallLines.map(i => `const after${i} = ${i};`).join('\n'),
  patch: '@@ -1,60 +1,60 @@\n' + tallLines.map(i => `-const before${i} = ${i};`).join('\n') + '\n' + tallLines.map(i => `+const after${i} = ${i};`).join('\n'),
};
const twoFiles: ChangedFile[] = ['calendar.ts', 'dates.ts'].map(path => ({ path, status: 'modified', additions: 1, deletions: 1 }));

let manyLabels = false;

async function screen(width: number, theme: string, changed: ChangedFile[] = twoFiles, tall: boolean | typeof tallFile = false) {
  const page = await fixture.browser.newPage({ viewport: { width, height: 820 }, hasTouch: width < 768 });
  testTimeouts(page, 4000);
  const submitted: unknown[] = [];
  const loaded: string[] = [];
  const edits: unknown[] = [];
  const errors: string[] = [];
  let pushed = false;
  // What GitHub says about the pull request besides its code, and how it answers a submission.
  const github: { status: Record<string, unknown>; answer: Promise<string | void> | null } = { status: {}, answer: null };
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/api/trpc/**', async route => {
    const url = new URL(route.request().url());
    const op = url.pathname.split('.').at(-1);
    const input = JSON.parse(url.searchParams.get('input') ?? '{}');
    const viewer = 'sam';
    if (op === 'submit') {
      submitted.push(route.request().postDataJSON());
      const refused = await github.answer;
      if (refused) return route.fulfill({ status: 500, json: { error: { message: refused, code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } } });
    }
    if (op === 'file') loaded.push(input.path);
    if (op === 'edit') edits.push(route.request().postDataJSON());
    const data = op === 'inbox' ? { viewer, authored: [3,4,5,6,7,8].map(pr), requested: [pr(1),pr(2)] } :
      op === 'own' ? [
        { repo: 'acme/site', number: 12, url: 'https://github.com/acme/site/pull/12', state: 'UNKNOWN' },
        { ...pr(9), repo: 'acme/tool', url: 'https://github.com/acme/tool/pull/9', title: 'Ship the reminder', state: 'MERGED' },
        // Saved before it was reopened. The person's own list has it open.
        { ...pr(5), state: 'UNKNOWN' },
      ] :
      op === 'pull' ? { viewer, pull: pushed ?
        { ...pr(input.number), headSha: 'c'.repeat(40), title: 'Updated title' } : { ...pr(input.number), ...github.status }, chats: input.number === 1 ? [{
        sessionId: 'chat', type: 'execution', status: 'active', source: 'created', label: 'Keep the selected day',
        resultId: 'r1', resultTitle: 'Calendar handoff',
      }] : [] } :
      op === 'files' ? { local: true, files: changed } :
      op === 'comments' ? [{
        kind: 'line', id: 14, author: 'riley', createdAt: pr(1).createdAt, body: 'Can we also test Friday?',
        anchor: { path: 'calendar.ts', side: 'RIGHT', line: 1 }, url: pr(1).url, replies: [],
      }] :
      op === 'file' && tall ? (tall === true ? tallFile : tall) :
      op === 'options' ? { reviewers: ['riley', 'jordan', 'sam'], labels: manyLabels
        ? Array.from({ length: 650 }, (_, i) => ({ name: `area-${String(i + 1).padStart(3, '0')}`, color: null }))
        : [{ name: 'Bug', color: '#d73a4a' }, { name: 'Calendar', color: null }, { name: 'Needs design', color: '#0e8a16' }] } :
      op === 'file' ? { kind: 'split', base: 'const day = today;', current: 'const day = selected;',
        patch: '@@ -1 +1 @@\n-const day = today;\n+const day = selected;' } : { ok: true };
    await route.fulfill({ json: { result: { data } } });
  });
  // A one-pixel picture for every GitHub avatar, so the test never reaches the network.
  await page.route('https://avatars.githubusercontent.com/**', route => route.fulfill({ contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') }));
  await page.route('**/api/attachments/123.patch', route => route.fulfill({body:'diff --git a/task b/task\n+Saved local change'}));
  await page.goto(fixture.url + '/?' + theme);
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('push')));
  return { page, submitted, edits, errors, loaded, github, refresh, push: async () => {
    pushed = true;
    await refresh();
  } };
}

for (const [width, theme] of [[1360, 'light'], [850, 'dark'], [375, 'dark']] as const) {
  it(`navigates the real inbox, tabs and confirmation at ${width}px`, async () => {
    const { page, submitted, errors } = await screen(width, theme);
    try {
      await page.getByRole('button', { name: titles[0] }).click();
      await page.getByRole('heading', { name: titles[0] }).waitFor();
      if (process.env.REVIEW_SCREENSHOTS) await page.screenshot({ path: process.env.REVIEW_SCREENSHOTS + '/review-' + width + '.png' });
      expect(await page.getByRole('dialog').count()).toBe(0);
      const panel = page.locator('[data-code-review]');
      expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.getByRole('tab', { name: 'Changes' }).click();
      const first = page.getByRole('region', { name: 'calendar.ts' });
      if (width >= 720) await first.locator('.cm-mergeView').waitFor();
      else await first.getByRole('button', { name: 'Comment on new line 1' }).waitFor();
      // Every file in one scroll, each under its own header.
      await page.getByRole('region', { name: 'dates.ts' }).getByRole('button', { name: 'Comment on new line 1' }).waitFor();
      if (process.env.REVIEW_SCREENSHOTS && width === 1360) {
        await page.screenshot({ path: process.env.REVIEW_SCREENSHOTS + '/comparison.png' });
      }
      if (width >= 720) {
        await first.getByRole('button', { name: 'Comment on new line 1' }).click();
        await page.getByRole('textbox', { name: 'Line comment' }).waitFor();
        await page.getByRole('button', { name: 'Cancel' }).click();
      }
      await page.getByRole('button', { name: 'Next file' }).click();
      // A wide panel lists the files beside the diffs, a narrow one in a picker.
      if (width >= 1000) {
        await expect.poll(() => page.getByRole('navigation', { name: 'Changed files' })
          .locator('[aria-current="true"]').textContent()).toContain('dates.ts');
      } else expect(await page.getByRole('combobox', { name: 'Changed file' }).inputValue()).toBe('dates.ts');
      if (width < 768) {
        await page.getByRole('button', { name: 'Review', exact: true }).click();
        await page.getByRole('combobox', { name: 'Review decision' }).selectOption('APPROVE');
      } else await page.getByRole('button', { name: 'Approve' }).click();
      expect(submitted).toHaveLength(0);
      await page.getByRole('dialog', { name: 'Review on GitHub' }).getByRole('button', { name: 'Approve' }).click();
      await expect.poll(() => submitted).toMatchObject([{ action: 'APPROVE', number: 1, headSha: 'a'.repeat(40) }]);
      if (width < 900) await page.getByRole('button', { name: 'Back to pull requests' }).click();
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

it('waits for the chat\'s own PR instead of selecting the first in the list', async () => {
  const { page, errors } = await screen(1360, 'light&pending');
  try {
    await page.getByRole('button', { name: titles[0] }).waitFor();
    expect(await page.getByRole('heading', { name: titles[0] }).count()).toBe(0);
    await page.evaluate(() => window.dispatchEvent(new Event('chat-pr')));
    await page.getByRole('heading', { name: titles[4] }).waitFor();
    expect(errors).toEqual([]);
  } finally { await page.close(); }
});

it('lists the pull requests of the chat it is beside, and everyone else\'s only when asked', async () => {
  const { page, errors } = await screen(510, 'dark&beside');
  try {
    const rows = () => page.locator('[data-code-review] section button[aria-current], [data-code-review] section button').allTextContents();
    await page.getByRole('heading', { name: 'This chat' }).waitFor();
    // Open first, then the latest. One Ri has never read goes by its number.
    await expect.poll(rows).toEqual([expect.stringContaining(titles[4]), expect.stringContaining('Ship the reminder'), 'site #12']);
    await page.getByRole('img', { name: 'Merged' }).waitFor();
    expect(await page.getByRole('heading', { name: 'Needs my review' }).count()).toBe(0);
    if (process.env.REVIEW_SCREENSHOTS) await page.screenshot({ path: process.env.REVIEW_SCREENSHOTS + '/this-chat.png' });
    // Search looks through everything.
    await page.getByRole('searchbox').fill('failed downloads');
    await expect.poll(rows).toEqual([expect.stringContaining(titles[1])]);
    await page.getByRole('searchbox').fill('');
    await page.getByRole('button', { name: 'Show all pull requests' }).click();
    await page.getByRole('heading', { name: 'Needs my review' }).waitFor();
    // The chat's own is there once, not again under Authored by me.
    expect(await page.getByRole('button', { name: titles[4] }).count()).toBe(1);
    await page.getByRole('button', { name: 'Show only this chat' }).click();
    await expect.poll(() => page.getByRole('heading', { name: 'Needs my review' }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
});

it('comes back to the pull request you had open beside a chat, or to its list after Back', async () => {
  const { page } = await screen(510, 'light&beside');
  const leave = async () => { await page.evaluate('window.setHere(false)'); await page.evaluate('window.setHere(true)'); };
  try {
    await page.evaluate('window.requestPull("chat-1", { repo: "acme/planner", number: 2, url: "https://github.com/acme/planner/pull/2" })');
    await page.getByRole('heading', { name: titles[1] }).waitFor();
    await leave();
    await page.getByRole('heading', { name: titles[1] }).waitFor();
    await page.getByRole('button', { name: 'Back to pull requests' }).click();
    await page.getByRole('heading', { name: 'This chat' }).waitFor();
    await leave();
    await page.getByRole('button', { name: 'Ship the reminder' }).waitFor();
    // The sidebar asks for the whole list, even over an open pull request.
    await page.getByRole('button', { name: titles[4] }).click();
    await page.getByRole('heading', { name: titles[4] }).waitFor();
    await page.evaluate('window.requestPull("chat-1", null)');
    await page.getByRole('heading', { name: 'Needs my review' }).waitFor();
    await page.getByRole('heading', { name: 'Authored by me' }).waitFor();
  } finally { await page.close(); }
});

it('opens the chat\'s own pull request in a wide panel, not the first one waiting for a review', async () => {
  const { page } = await screen(1360, 'light&beside');
  try {
    await page.getByRole('heading', { name: titles[4] }).waitFor();
    // The whole list has room beside it, so asking for it leaves the pull request open.
    await page.evaluate('window.requestPull("chat-1", null)');
    await page.getByRole('heading', { name: 'Needs my review' }).waitFor();
    expect(await page.getByRole('heading', { name: titles[4] }).count()).toBe(1);
  } finally { await page.close(); }
});

it('puts the URL in the current chat draft without sending or navigating to the author', async () => {
  const { page } = await screen(1280, 'dark');
  try {
    await page.getByRole('button', { name: 'Add to chat' }).click();
    expect(await page.locator('body').getAttribute('data-chat')).toBeNull();
    expect(await page.locator('body').getAttribute('data-draft')).toBe(pr(1).url);
    expect(await page.getByText('Ask in Keep the selected day').count()).toBe(0);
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

it('warns in the merge confirmation when checks or reviews change while it is open', async () => {
  const { page, submitted, github, refresh, errors } = await screen(1280, 'light');
  try {
    github.status = { checks: 'SUCCESS', runs: [{ name: 'Tests', state: 'passed' }] };
    await page.getByRole('button', { name: titles[1] }).click();
    await page.getByRole('heading', { name: titles[1] }).waitFor();
    await page.getByLabel('Passed').waitFor();
    await page.getByRole('button', { name: 'Merge', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Merge' });
    const merge = dialog.getByRole('button', { name: 'Merge', exact: true });
    await merge.waitFor();
    expect(await dialog.getByRole('status').count()).toBe(0);
    github.status = { checks: 'FAILURE', decision: 'changes_requested', runs: [{ name: 'Tests', state: 'failed' }] };
    await refresh();
    await dialog.getByText('Some checks failed. A reviewer asked for changes.').waitFor();
    if (process.env.REVIEW_SCREENSHOTS) await page.screenshot({ path: process.env.REVIEW_SCREENSHOTS + '/merge-warning.png' });
    // Merging anyway is still the person's choice, and says what they were shown.
    await merge.click();
    await expect.poll(() => submitted).toMatchObject([{ action: 'MERGE', seen: ['failed', 'changes'] }]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
});

it('shows what changed when the Home refuses a merge the person confirmed on an old status', async () => {
  const { page, submitted, github } = await screen(1280, 'light');
  try {
    github.status = { checks: 'SUCCESS' };
    await page.getByRole('button', { name: titles[1] }).click();
    await page.getByRole('heading', { name: titles[1] }).waitFor();
    await page.getByRole('button', { name: 'Merge', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Merge' });
    github.status = { checks: 'FAILURE' };
    github.answer = Promise.resolve('Some checks failed. That’s new since you opened this. Merge again if you still want to.');
    await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
    await dialog.getByRole('alert').getByText('since you opened this', { exact: false }).waitFor();
    await dialog.getByRole('status').getByText('Some checks failed.', { exact: false }).waitFor();
    github.answer = null;
    await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    expect(submitted).toMatchObject([{ seen: [] }, { seen: ['failed'] }]);
  } finally { await page.close(); }
});

it('keeps a line comment on the version you picked the line in, even before you type', async () => {
  const { page, submitted, push } = await screen(1280, 'light');
  try {
    await page.getByRole('tab', { name: 'Changes' }).click();
    await page.getByRole('region', { name: 'calendar.ts' }).getByRole('button', { name: 'Comment on new line 1' }).click();
    const box = page.getByRole('textbox', { name: 'Line comment' });
    await box.waitFor();
    await push();
    const warning = page.getByText('This pull request changed.', { exact: false });
    await warning.waitFor();
    await box.fill('Should this be Friday?');
    const post = page.locator('form').filter({ has: box }).getByRole('button', { name: 'Post on GitHub' });
    expect(await post.isDisabled()).toBe(true);
    await page.getByRole('button', { name: 'Use current version' }).click();
    // Accepting it stands, even after the words are cleared.
    await box.fill('');
    expect(await warning.count()).toBe(0);
    await box.fill('Should this be Friday?');
    await post.click();
    await expect.poll(() => submitted).toMatchObject([{ action: 'LINE', headSha: 'c'.repeat(40) }]);
  } finally { await page.close(); }
});

it('never offers a comment again while it is being posted, or once it has been', async () => {
  const { page, submitted, github, errors } = await screen(1280, 'light');
  const box = page.getByRole('textbox', { name: 'Comment on GitHub' });
  const post = page.getByRole('button', { name: 'Post on GitHub' });
  const visit = async (n: number) => {
    await page.getByRole('button', { name: titles[n] }).click();
    await page.getByRole('heading', { name: titles[n] }).waitFor();
    await page.getByRole('tab', { name: 'Comments' }).click();
    await box.waitFor();
  };
  try {
    await visit(0);
    for (const refused of ['GitHub could not be reached.', undefined]) {
      let answer: (refused?: string) => void = () => {};
      github.answer = new Promise(resolve => { answer = resolve; });
      await box.fill('Looks good.');
      await post.click();
      await visit(1);
      expect(await box.inputValue()).toBe('');
      await visit(0);
      // Still on its way, so there's nothing to press.
      expect(await box.inputValue()).toBe('Looks good.');
      expect(await box.isDisabled()).toBe(true);
      expect(await page.getByRole('button', { name: 'Posting…' }).isDisabled()).toBe(true);
      answer(refused);
      if (refused) {
        // It didn't go, so the words and the reason are both here.
        await page.getByRole('alert').getByText(refused).waitFor();
        expect(await box.inputValue()).toBe('Looks good.');
        expect(await post.isEnabled()).toBe(true);
      } else await expect.poll(() => box.inputValue()).toBe('');
    }
    expect(submitted.length).toBe(2);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20_000);

it('leaves the next line comment open when the one before it finishes posting', async () => {
  const { page, submitted, github } = await screen(1280, 'light');
  try {
    await page.getByRole('tab', { name: 'Changes' }).click();
    const file = page.getByRole('region', { name: 'calendar.ts' });
    const box = page.getByRole('textbox', { name: 'Line comment' });
    let answer = () => {};
    github.answer = new Promise(resolve => { answer = resolve; });
    await file.getByRole('button', { name: 'Comment on new line 1' }).click();
    await box.fill('First');
    await page.locator('form').filter({ has: box }).getByRole('button', { name: 'Post on GitHub' }).click();
    await expect.poll(() => submitted.length).toBe(1);
    await file.getByRole('button', { name: 'Comment on old line 1' }).click();
    await box.fill('Second, half writ');
    const settled = page.waitForResponse(response => response.url().includes('codeReview.comments'));
    answer();
    await settled;
    await page.waitForTimeout(200);
    expect(await box.inputValue()).toBe('Second, half writ');
  } finally { await page.close(); }
});

it('posts general comments, replies to existing threads and targets the deleted side of a unified diff', async () => {
  const { page, submitted, errors } = await screen(510, 'light');
  try {
    await page.getByRole('button', { name: titles[0] }).click();
    await page.getByRole('tab', { name: 'Comments' }).click();
    await page.getByText('Can we also test Friday?').waitFor();
    const post = page.getByRole('button', { name: 'Post on GitHub' });
    expect(await post.isDisabled()).toBe(true);
    await page.getByRole('textbox', { name: 'Comment on GitHub' }).fill('Looks good.');
    await post.click();
    await expect.poll(() => submitted.length).toBe(1);
    await page.getByRole('button', { name: 'Reply', exact: true }).click();
    await page.getByRole('textbox', { name: 'Reply on GitHub' }).fill('Yes.');
    await post.first().click();
    await expect.poll(() => submitted.length).toBe(2);
    await page.getByRole('tab', { name: 'Changes' }).click();
    await page.getByRole('region', { name: 'calendar.ts' }).getByRole('button', { name: 'Comment on old line 1' }).click();
    await page.getByRole('textbox', { name: 'Line comment' }).fill('What about today?');
    await post.click();
    await expect.poll(() => submitted).toMatchObject([
      { action: 'DISCUSS', body: 'Looks good.' },
      { action: 'REPLY', replyTo: 14, body: 'Yes.' },
      { action: 'LINE', anchor: { line: 1, path: 'calendar.ts', side: 'LEFT' }, headSha: 'a'.repeat(40) },
    ]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
});

it('opens chat permalinks in the active panel and keeps drafts separate across PRs', async () => {
  const { page } = await screen(510, 'light');
  try {
    await page.evaluate(() => {
      const links = document.createElement('div');
      links.dataset.handoff = 'links';
      for (const path of ['1', '2', '2/files', '2#discussion_r10', '2?foo=1']) {
        const link = document.createElement('a');
        if (path === '1') link.dataset.handoff = 'action';
        link.textContent = 'PR ' + path;
        link.href = 'https://github.com/acme/planner/pull/' + path;
        (path === '1' ? document.body : links).append(link);
      }
      document.body.append(links);
    });
    const click = (path: string, ctrlKey = false) => page.getByRole('link', { name: 'PR ' + path, exact: true }).dispatchEvent('click', { ctrlKey });
    const comments = page.getByRole('tab', { name: 'Comments' });
    const draft = page.getByRole('textbox', { name: 'Comment on GitHub' });
    await click('1');
    await comments.click();
    await draft.fill('Keep my draft');
    for (const path of ['2/files', '2#discussion_r10', '2?foo=1']) await click(path);
    await click('2', true);
    await page.evaluate('window.setPullLinks("github")');
    await click('2');
    expect(await draft.inputValue()).toBe('Keep my draft');
    await page.evaluate('window.setPullLinks("panel")');
    await click('2');
    await page.getByRole('heading', { name: titles[1] }).waitFor();
    await comments.click();
    expect(await draft.inputValue()).toBe('');
    await click('1');
    await page.getByRole('heading', { name: titles[0] }).waitFor();
    await comments.click();
    expect(await draft.inputValue()).toBe('Keep my draft');
  } finally { await page.close(); }
});

for (const width of [375, 1180]) {
  it('opens local changes and guards a moved handoff at ' + width, async () => {
    const { page, push, errors, submitted } = await screen(width, 'attached');
    try {
      await page.getByRole('link', { name: 'acme/planner', exact: true }).click();
      await page.getByRole('heading', { name: titles[0] }).waitFor();
      await push();
      await page.getByText('The changes differ from the handoff', { exact: false }).waitFor();
      const merge = page.getByRole('button', { name: 'Merge', exact: true });
      expect(await merge.isDisabled()).toBe(true);
      await page.getByText('Review current changes').click();
      expect(await merge.isEnabled()).toBe(true);
      await page.getByRole('link', { name: 'acme/tool', exact: true }).click();
      await page.getByText('+Saved local change').waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
      expect(submitted).toEqual([]);
    } finally { await page.close(); }
  });
}

it('folds a large file, hides any file, and loads diffs only as they come near', async () => {
  const many: ChangedFile[] = Array.from({ length: 40 }, (_, i) => ({
    path: `src/feature/file-${String(i + 1).padStart(2, '0')}.ts`, status: 'modified', additions: 20, deletions: 5,
  }));
  many.splice(1, 0, { path: 'pnpm-lock.yaml', status: 'modified', additions: 1400, deletions: 300 });
  const { page, loaded, errors } = await screen(1360, 'dark', many);
  // Forty-one files build a dozen editors as they come near. On a busy test
  // machine that can hold a click for seconds, which says nothing about order.
  page.setDefaultTimeout(15_000);
  try {
    await page.getByRole('button', { name: titles[0] }).click();
    await page.getByRole('tab', { name: 'Changes' }).click();
    const lockfile = page.getByRole('region', { name: 'pnpm-lock.yaml' });
    await lockfile.getByRole('button', { name: 'Show 1,700 changed lines' }).waitFor();
    await expect.poll(() => loaded.includes('src/feature/file-01.ts')).toBe(true);
    expect(loaded).not.toContain('pnpm-lock.yaml');
    expect(loaded).not.toContain('src/feature/file-40.ts');
    if (process.env.REVIEW_SCREENSHOTS) await page.screenshot({ path: process.env.REVIEW_SCREENSHOTS + '/changes-many.png' });
    await lockfile.getByRole('button', { name: 'Show 1,700 changed lines' }).click();
    await expect.poll(() => loaded.includes('pnpm-lock.yaml')).toBe(true);
    const first = page.getByRole('region', { name: 'src/feature/file-01.ts' });
    await first.getByRole('button', { name: 'Hide changes' }).click();
    expect(await first.locator('.cm-mergeView').count()).toBe(0);
    await first.getByRole('button', { name: 'Show changes' }).click();
    await first.locator('.cm-mergeView').waitFor();
    // Picking a file from the list scrolls to it and loads its diff.
    await page.getByRole('navigation', { name: 'Changed files' }).getByRole('button', { name: /file-40\.ts/ }).click();
    await expect.poll(() => loaded.includes('src/feature/file-40.ts')).toBe(true);
    await page.getByRole('region', { name: 'src/feature/file-40.ts' }).locator('.cm-mergeView').waitFor();
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60_000);

it('keeps only nearby diffs built, so switching views after reading many files stays light', async () => {
  const many: ChangedFile[] = Array.from({ length: 30 }, (_, i) => ({
    path: `src/feature/file-${String(i + 1).padStart(2, '0')}.ts`, status: 'modified', additions: 60, deletions: 60,
  }));
  const { page, errors } = await screen(1360, 'dark', many, true);
  page.setDefaultTimeout(15_000);
  try {
    await page.getByRole('button', { name: titles[0] }).click();
    await page.getByRole('tab', { name: 'Changes' }).click();
    await page.getByRole('button', { name: 'Show unified diff' }).click();
    const scroll = page.locator('[data-changes-scroll]');
    const line = { name: 'Comment on new line 1', exact: true };
    const first = page.getByRole('region', { name: 'src/feature/file-01.ts' });
    await first.getByRole('button', line).waitFor();
    // Read down through twenty files, a screen at a time.
    const twentieth = await page.getByRole('region', { name: 'src/feature/file-20.ts' }).elementHandle();
    for (let step = 0; step < 200; step++) {
      if (await scroll.evaluate((el, target) => (target as HTMLElement).offsetTop <= el.scrollTop + 1, twentieth)) break;
      await scroll.evaluate(el => el.scrollBy(0, 700));
      await page.waitForTimeout(30);
    }
    // The file at the top of the view is the one being read.
    const reading = await scroll.evaluate(el => [...el.querySelectorAll('section')]
      .filter(section => section.offsetTop <= el.scrollTop + 8).at(-1)!.getAttribute('aria-label')!);
    const read = page.getByRole('region', { name: reading, exact: true });
    await read.getByRole('button', line).waitFor();
    // Files well behind are dropped.
    await expect.poll(() => first.getByRole('button', line).count()).toBe(0);
    const built = () => page.locator('[data-changes-scroll] section:has(button[aria-label="Comment on new line 1"])').count();
    expect(await built()).toBeLessThanOrEqual(6);
    // The first line showing under the file's header, named the same way in both views.
    const seen = await read.evaluate(section => {
      const under = section.querySelector('header')!.getBoundingClientRect().bottom;
      const row = [...section.querySelectorAll<HTMLElement>('[data-line]')].find(el => el.getBoundingClientRect().bottom > under)!;
      return row.querySelector('button')!.getAttribute('aria-label')!;
    });
    const seenLine = read.getByRole('button', { name: seen, exact: true });
    const place = async () => (await seenLine.boundingBox())!.y - (await scroll.boundingBox())!.y;
    const before = await place();
    // Switch to split: the files near you rebuild, one per frame, and no others.
    await page.getByRole('button', { name: 'Show split diff' }).click();
    let most = 0;
    for (let sample = 0; sample < 20; sample++) {
      most = Math.max(most, await page.locator('.cm-mergeView').count());
      await page.waitForTimeout(50);
    }
    await read.locator('.cm-mergeView').waitFor();
    expect(most).toBeLessThanOrEqual(6);
    // Everything around it changed height, but the line you're reading stays where it was on screen.
    await expect.poll(async () => Math.abs(await place() - before)).toBeLessThan(12);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60_000);

for (const width of [1360, 850]) {
  it(`keeps the line you're reading in place when you switch views halfway through a file at ${width}px`, async () => {
    const many: ChangedFile[] = Array.from({ length: 12 }, (_, i) => ({
      path: `src/feature/file-${String(i + 1).padStart(2, '0')}.ts`, status: 'modified', additions: 60, deletions: 60,
    }));
    const { page, errors } = await screen(width, 'dark', many, true);
    page.setDefaultTimeout(15_000);
    try {
      await page.getByRole('button', { name: titles[0] }).click();
      await page.getByRole('tab', { name: 'Changes' }).click();
      await page.getByRole('button', { name: 'Show unified diff' }).click();
      const scroll = page.locator('[data-changes-scroll]');
      const file = page.getByRole('region', { name: 'src/feature/file-05.ts', exact: true });
      // Both views name a line the same way, so its button marks its place in either.
      const line = file.getByRole('button', { name: 'Comment on new line 30', exact: true });
      const place = async () => (await line.boundingBox())!.y - (await scroll.boundingBox())!.y;
      const settled = async () => {
        let last = NaN;
        await expect.poll(async () => {
          const now = await line.count() ? await place() : NaN;
          const still = Math.abs(now - last) < 1;
          last = now;
          return still;
        }, { timeout: 15_000, interval: 250 }).toBe(true);
        return last;
      };
      // Go to the file straight after the switch, which must not pull you back,
      // then bring line 30 up under the file's header, three quarters of the way through it.
      if (width >= 1000) await page.getByRole('navigation', { name: 'Changed files' }).getByRole('button', { name: /file-05\.ts/ }).click();
      else await page.getByRole('combobox', { name: 'Changed file' }).selectOption('src/feature/file-05.ts');
      await line.waitFor();
      await expect.poll(async () => {
        const off = await place() - 44;
        if (Math.abs(off) > 1) await scroll.evaluate((el, by) => { el.scrollTop += by; }, off);
        return Math.abs(off);
      }, { timeout: 15_000, interval: 250 }).toBeLessThan(2);
      const before = await place();
      const reading = () => width >= 1000
        ? page.getByRole('navigation', { name: 'Changed files' }).locator('[aria-current="true"]').textContent()
        : page.getByRole('combobox', { name: 'Changed file' }).inputValue();
      for (const view of ['split', 'unified']) {
        await page.getByRole('button', { name: `Show ${view} diff` }).click();
        await (view === 'split' ? file.locator('.cm-mergeView') : file.locator('[data-line="RIGHT30"]')).waitFor();
        expect(Math.abs(await settled() - before)).toBeLessThan(12);
        expect(await reading()).toContain('file-05.ts');
      }
      // Scrolling while files rebuild is yours: nothing pulls you back.
      await page.getByRole('button', { name: 'Show split diff' }).click();
      const mine = await scroll.evaluate(el => { el.scrollTop = 0; return el.scrollTop; });
      await page.getByRole('region', { name: 'src/feature/file-01.ts', exact: true }).locator('.cm-mergeView').waitFor();
      expect(await scroll.evaluate(el => el.scrollTop)).toBe(mine);
      // Even a pixel a frame, straight after a switch.
      await page.getByRole('button', { name: 'Show unified diff' }).click();
      await page.locator('[data-line]').first().waitFor();
      expect(await scroll.evaluate(async el => {
        const from = el.scrollTop;
        for (let i = 0; i < 20; i++) { el.scrollTop += 1; await new Promise(requestAnimationFrame); }
        return el.scrollTop - from;
      })).toBe(20);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 60_000);
}

it('shows a file you left and came back to before the browser reported either', async () => {
  const many: ChangedFile[] = Array.from({ length: 12 }, (_, i) => ({
    path: `src/feature/file-${String(i + 1).padStart(2, '0')}.ts`, status: 'modified', additions: 60, deletions: 60,
  }));
  const { page, errors } = await screen(1360, 'dark', many, true);
  page.setDefaultTimeout(15_000);
  try {
    await page.getByRole('button', { name: titles[0] }).click();
    // A busy page reports several crossings of one file together, oldest first.
    await page.evaluate(() => {
      const Native = window.IntersectionObserver;
      window.IntersectionObserver = class extends Native {
        constructor(report: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          let held: IntersectionObserverEntry[] = [];
          super((entries, self) => {
            if (!held.length) setTimeout(() => { const all = held; held = []; report(all, self); }, 400);
            held.push(...entries);
          }, options);
        }
      };
    });
    await page.getByRole('tab', { name: 'Changes' }).click();
    const first = page.getByRole('region', { name: 'src/feature/file-01.ts', exact: true });
    await first.locator('.cm-mergeView').waitFor();
    await page.locator('[data-changes-scroll]').evaluate(async el => {
      const frames = async () => { for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame); };
      el.scrollTop = 4000;
      await frames();
      el.scrollTop = 0;
      await frames();
    });
    await page.waitForTimeout(600);
    await first.locator('.cm-mergeView').waitFor();
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60_000);

it('shows avatars, requests reviewers, changes labels and converts to a draft', async () => {
  const { page, submitted, edits, errors } = await screen(1360, 'light');
  try {
    await page.getByRole('heading', { name: titles[0] }).waitFor();
    const list = page.locator('aside').first();
    expect(await list.locator('img[src^="https://avatars.githubusercontent.com/"]').count()).toBeGreaterThan(0);
    expect(await page.locator('article img[src="https://avatars.githubusercontent.com/u/1?v=4"]').count()).toBe(1);
    if (process.env.REVIEW_SCREENSHOTS) await page.screenshot({ path: process.env.REVIEW_SCREENSHOTS + '/details.png' });
    await page.getByRole('button', { name: 'Request a review' }).click();
    // The author can't be asked, and someone already asked shows as chosen.
    expect(await page.getByRole('button', { name: 'riley', exact: true }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'sam', exact: true }).getAttribute('aria-pressed')).toBe('true');
    if (process.env.REVIEW_SCREENSHOTS) await page.screenshot({ path: process.env.REVIEW_SCREENSHOTS + '/reviewers.png' });
    await page.getByRole('button', { name: 'jordan', exact: true }).click();
    await expect.poll(() => edits).toMatchObject([{ kind: 'reviewer', op: 'add', name: 'jordan', number: 1, viewer: 'sam' }]);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Remove the review request for sam' }).click();
    await expect.poll(() => edits.at(-1)).toMatchObject({ kind: 'reviewer', op: 'remove', name: 'sam' });
    await page.getByRole('button', { name: 'Add a label' }).click();
    await page.getByRole('searchbox', { name: 'Find a label' }).fill('design');
    await page.getByRole('button', { name: 'Needs design' }).click();
    await expect.poll(() => edits.at(-1)).toMatchObject({ kind: 'label', op: 'add', name: 'Needs design' });
    await page.getByRole('searchbox', { name: 'Find a label' }).fill('');
    await page.getByRole('button', { name: 'Bug' }).click();
    await expect.poll(() => edits.at(-1)).toMatchObject({ kind: 'label', op: 'remove', name: 'Bug' });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Pull request options' }).click();
    await page.getByRole('menuitem', { name: 'Convert to draft' }).click();
    const dialog = page.getByRole('dialog', { name: 'Convert to draft' });
    await dialog.getByRole('button', { name: 'Convert to draft' }).click();
    await expect.poll(() => submitted).toMatchObject([{ action: 'DRAFT', number: 1, headSha: 'a'.repeat(40) }]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
});

it('never takes back a review request from the row that says Request', async () => {
  const { page, edits, errors } = await screen(1360, 'light');
  try {
    await page.getByRole('heading', { name: titles[0] }).waitFor();
    await page.getByRole('button', { name: 'Request a review' }).click();
    // Someone already asked is listed and checked, even when GitHub doesn't suggest them.
    expect(await page.getByRole('button', { name: 'robin', exact: true }).getAttribute('aria-pressed')).toBe('true');
    await page.getByRole('searchbox', { name: 'Find a person' }).fill('robin');
    expect(await page.getByRole('button', { name: 'Request robin' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'robin', exact: true }).count()).toBe(1);
    // Anyone not listed can be typed, and that row only ever asks.
    await page.getByRole('searchbox', { name: 'Find a person' }).fill('casey');
    await page.getByRole('button', { name: 'Request casey' }).click();
    await expect.poll(() => edits).toMatchObject([{ kind: 'reviewer', op: 'add', name: 'casey' }]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
});

it('searches every label, showing the first hundred matches with a count', async () => {
  manyLabels = true;
  const { page, edits, errors } = await screen(1360, 'light');
  try {
    await page.getByRole('heading', { name: titles[0] }).waitFor();
    await page.getByRole('button', { name: 'Add a label' }).click();
    await page.getByText('Showing 100 of 650. Type to narrow them.').waitFor();
    await page.getByRole('searchbox', { name: 'Find a label' }).fill('area-640');
    await page.getByRole('button', { name: 'area-640' }).click();
    await expect.poll(() => edits).toMatchObject([{ kind: 'label', op: 'add', name: 'area-640' }]);
    expect(errors).toEqual([]);
  } finally { manyLabels = false; await page.close(); }
});

function longChange(kind: 'replacement' | 'deletion' | 'removed file') {
  const lines = (name: string, count: number) =>
    Array.from({ length: count }, (_, i) => 'const ' + name + (i + 1) + ' = ' + (i + 1) + ';');
  const before = lines('before', 200);
  const after = lines('after', kind === 'replacement' ? 200 : 0);
  const kept = lines('kept', kind === 'deletion' ? 3 : 0);
  const start = kind === 'removed file' ? 0 : 1;
  const patch = [
    '@@ -1,' + (before.length + kept.length) + ' +' + start + ',' + (after.length + kept.length) + ' @@',
    ...before.map(x => '-' + x), ...after.map(x => '+' + x), ...kept.map(x => ' ' + x),
  ].join('\n');
  const files = Array.from({ length: 6 }, (_, i) => ({
    path: 'src/long-' + i + '.ts', status: start ? 'modified' : 'removed', additions: after.length, deletions: before.length,
  }));
  return { files, diff: { kind: 'split', base: before.concat(kept).join('\n'), current: after.concat(kept).join('\n'), patch } };
}

for (const kind of ['replacement', 'deletion', 'removed file'] as const) {
  it('keeps line 150 visible when switching to unified in a long ' + kind, async () => {
    const { files, diff } = longChange(kind);
    const { page, errors } = await screen(1360, 'light', files, diff);
    page.setDefaultTimeout(15_000);
    try {
      await page.getByRole('button', { name: titles[0] }).click();
      await page.getByRole('tab', { name: 'Changes' }).click();
      const box = page.locator('[data-changes-scroll]');
      const file = page.getByRole('region', { name: files[0].path, exact: true });
      const side = kind === 'replacement' ? 'new' : 'old';
      const line = file.getByRole('button', { name: 'Comment on ' + side + ' line 150', exact: true });
      await file.locator('.cm-mergeView').waitFor();
      const offset = async () => {
        if (!await line.count()) return Infinity;
        const bounds = await line.boundingBox();
        return bounds ? bounds.y - (await box.boundingBox())!.y - 43 : Infinity;
      };
      // Bring the line into the editor's visible range, then up under the sticky header.
      await box.evaluate(el => { el.scrollTop = el.querySelector('section')!.offsetHeight * 0.73; });
      await expect.poll(async () => {
        const by = await offset();
        if (Number.isFinite(by) && Math.abs(by) > 1) await box.evaluate((el, n) => { el.scrollTop += n; }, by);
        return Math.abs(by);
      }, { timeout: 10_000, interval: 200 }).toBeLessThan(2);
      await page.getByRole('button', { name: 'Show unified diff' }).click();
      await file.locator('[data-line]').first().waitFor();
      await expect.poll(async () => Math.abs(await offset()), { timeout: 5000, interval: 200 }).toBeLessThan(12);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 45_000);
}

it('shows every line of a long file, in the same place when you leave and come back', async () => {
  const { files, diff } = longChange('replacement');
  const { page, errors } = await screen(610, 'light', files, diff);
  page.setDefaultTimeout(15_000);
  try {
    await page.getByRole('button', { name: titles[0] }).click();
    await page.getByRole('tab', { name: 'Changes' }).click();
    const box = page.locator('[data-changes-scroll]');
    const file = page.getByRole('region', { name: files[0].path, exact: true });
    const line = file.locator('[data-line="RIGHT150"]');
    // Row 350 of 401: reached by scrolling, with nothing to click first.
    await file.locator('[data-line]').first().waitFor();
    expect(await page.getByRole('button', { name: 'Show more lines' }).count()).toBe(0);
    await box.evaluate(el => { el.scrollTop = 350 * 24; });
    await line.waitFor();
    const place = async () => { const bounds = await line.boundingBox(); return bounds ? bounds.y : Infinity; };
    const [before, top] = [await place(), await box.evaluate(el => el.scrollTop)];
    await box.evaluate(el => { el.scrollTop = el.querySelector('section')!.offsetHeight + 1200; });
    await file.locator('[data-line]').first().waitFor({ state: 'detached' });
    await box.evaluate((el, n) => { el.scrollTop = n; }, top);
    await expect.poll(async () => Math.abs(await line.count() ? await place() - before : Infinity)).toBeLessThan(2);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45_000);

it('holds a line just below deleted code, where split leaves a gap above it', async () => {
  const { files, diff } = longChange('deletion');
  const { page, errors } = await screen(1360, 'light', files, diff);
  page.setDefaultTimeout(15_000);
  try {
    await page.getByRole('button', { name: titles[0] }).click();
    await page.getByRole('tab', { name: 'Changes' }).click();
    await page.getByRole('button', { name: 'Show unified diff' }).click();
    const box = page.locator('[data-changes-scroll]');
    const file = page.getByRole('region', { name: files[0].path, exact: true });
    const line = file.getByRole('button', { name: 'Comment on new line 2', exact: true });
    const offset = async () => {
      if (!await line.count()) return Infinity;
      const bounds = await line.boundingBox();
      return bounds ? bounds.y - (await box.boundingBox())!.y - 43 : Infinity;
    };
    await file.locator('[data-line]').first().waitFor();
    await box.evaluate(el => { el.scrollTop = 200 * 24; });
    await expect.poll(async () => {
      const by = await offset();
      if (Number.isFinite(by) && Math.abs(by) > 1) await box.evaluate((el, n) => { el.scrollTop += n; }, by);
      return Math.abs(by);
    }, { interval: 200, timeout: 10_000 }).toBeLessThan(2);
    for (const view of ['split', 'unified']) {
      await page.getByRole('button', { name: `Show ${view} diff` }).click();
      await file.locator(view === 'split' ? '.cm-mergeView' : '[data-line]').first().waitFor();
      await expect.poll(async () => Math.abs(await offset()), { interval: 200, timeout: 5000 }).toBeLessThan(12);
    }
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45_000);

it('draws only the rows near you in a 12,000-row file, and holds a line deep inside it', async () => {
  const before = Array.from({ length: 6000 }, (_, i) => `const before${i + 1} = ${i + 1};`);
  const after = before.map(text => text.replace('before', 'after'));
  const diff = { kind: 'split', base: before.join('\n'), current: after.join('\n'),
    patch: ['@@ -1,6000 +1,6000 @@', ...before.map(x => '-' + x), ...after.map(x => '+' + x)].join('\n') };
  const { page, errors } = await screen(1360, 'light', [{ path: 'src/huge.ts', status: 'modified', additions: 100, deletions: 100 }], diff);
  page.setDefaultTimeout(15_000);
  try {
    await page.getByRole('button', { name: titles[0] }).click();
    await page.getByRole('tab', { name: 'Changes' }).click();
    const box = page.locator('[data-changes-scroll]');
    const line = page.getByRole('button', { name: 'Comment on new line 4000', exact: true });
    await page.locator('.cm-mergeView').waitFor();
    const offset = async () => {
      if (!await line.count()) return Infinity;
      const bounds = await line.boundingBox();
      return bounds ? bounds.y - (await box.boundingBox())!.y - 43 : Infinity;
    };
    await box.evaluate(el => { el.scrollTop = el.querySelector('section')!.offsetHeight * (3999 / 6000); });
    await expect.poll(async () => {
      const by = await offset();
      if (Number.isFinite(by) && Math.abs(by) > 1) await box.evaluate((el, n) => { el.scrollTop += n; }, by);
      return Math.abs(by);
    }, { interval: 200, timeout: 10_000 }).toBeLessThan(2);
    await page.getByRole('button', { name: 'Show unified diff' }).click();
    await page.locator('[data-line]').first().waitFor();
    await expect.poll(async () => Math.abs(await offset()), { interval: 200, timeout: 5000 }).toBeLessThan(12);
    expect(await page.locator('[data-line]').count()).toBeLessThanOrEqual(500);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60_000);

/** A line under the file's header, by its own text: how far down that text you are, and the height on screen that's at. */
type Seen = { text: string; share: number; y: number };

/**
 * What you're reading in the file at the top: the line half a row below its
 * header, on the new side, or the old one where that's blank. It looks a pixel
 * above and below, since that height can fall between two lines and either is
 * right. Given what you saw `before`, says how far the nearest of it is from
 * where it was. `press` clicks a button in the same moment, so nothing can
 * move between looking and switching. Which view is on comes from the button
 * that leaves it, since a slow computer may not have `drawn` the file yet.
 */
const look = (page: Page, { before, press }: { before?: Seen[]; press?: string } = {}) => page.evaluate(({ before, press }) => {
  const box = document.querySelector('[data-changes-scroll]')!, top = box.getBoundingClientRect().top;
  const sections = [...box.querySelectorAll('section')];
  const section = sections.filter(x => x.getBoundingClientRect().top <= top + 8).at(-1) ?? sections[0];
  const editors = [...section.querySelectorAll('.cm-mergeView .cm-editor')];
  const split = !!document.querySelector('button[aria-label="Show unified diff"]');
  const drawn = split ? editors.length === 2 : !!section.querySelector('[data-line]');
  const lines = (root: Element) => [...root.querySelectorAll<HTMLElement>(split ? '.cm-line' : '[data-line]')].map(el => {
    const { top, height } = el.getBoundingClientRect();
    return { text: split ? el.textContent! : el.querySelector('code')!.textContent!.slice(1), top, height };
  });
  const sides = !drawn ? [] : split ? [lines(editors[1]), lines(editors[0])] : [lines(section)];
  const reading = section.querySelector('header')!.getBoundingClientRect().bottom + 10;
  const seen = [reading - 1, reading + 1].flatMap(y => {
    const line = sides.map(side => side.find(l => l.top <= y && l.top + l.height > y)).find(Boolean);
    return line ? [{ text: line.text, share: (y - line.top) / line.height, y }] : [];
  });
  const off = Math.min(Infinity, ...(before ?? []).flatMap(was => sides.flat().filter(l => l.text === was.text)
    .map(l => Math.abs(l.top + was.share * l.height - was.y))));
  if (press) document.querySelector<HTMLElement>(`button[aria-label="${press}"]`)!.click();
  return { file: section.getAttribute('aria-label')!, split, drawn, seen, off };
}, { before, press });

/** Switch views, and wait until what you were reading is back where it was and stays there. */
async function switchInPlace(page: Page, before: Awaited<ReturnType<typeof look>>) {
  const offs: number[] = [];
  await expect.poll(async () => {
    const now = await look(page, { before: before.seen });
    offs.push(now.split !== before.split && now.file === before.file ? now.off : Infinity);
    return offs.length < 5 ? Infinity : Math.max(...offs.slice(-5));
  }, { timeout: 8000, interval: 150, message: `${before.file}: ${before.seen.map(line => line.text).join(' | ')}` }).toBeLessThan(12);
}

/** One file that replaces `before` with `after`, below `kept` unchanged lines. */
function replacement(kept: string[], before: string[], after: string[]) {
  const patch = [`@@ -1,${kept.length + before.length} +1,${kept.length + after.length} @@`,
    ...kept.map(x => ' ' + x), ...before.map(x => '-' + x), ...after.map(x => '+' + x)].join('\n');
  return { files: [{ path: 'src/one.ts', status: 'modified', additions: after.length, deletions: before.length }],
    diff: { kind: 'split', base: kept.concat(before).join('\n'), current: kept.concat(after).join('\n'), patch } };
}

/** Scroll until new line `n` starts this far below the file's header. */
async function bring(page: Page, n: number, below: number) {
  const line = page.getByRole('button', { name: 'Comment on new line ' + n, exact: true });
  await expect.poll(async () => {
    if (!await line.count()) return Infinity;
    const by = await line.evaluate((el, below) => el.getBoundingClientRect().top - below
      - el.closest('section')!.querySelector('header')!.getBoundingClientRect().bottom, below);
    if (Math.abs(by) >= 1) await page.locator('[data-changes-scroll]').evaluate((el, by) => { el.scrollTop += by; }, by);
    return Math.abs(by);
  }, { timeout: 10_000, interval: 200 }).toBeLessThan(1);
}

it('holds the line you can read, not the one with a pixel left showing under the header', async () => {
  const lines = (name: string, count: number) => Array.from({ length: count }, (_, i) => `const ${name}${i + 1} = ${i + 1};`);
  // Split shows new line 41 straight under line 40. Unified puts all sixty deleted lines between them.
  const { files, diff } = replacement(lines('kept', 40), lines('before', 60), lines('after', 60));
  const { page, errors } = await screen(1360, 'light', files, diff);
  page.setDefaultTimeout(15_000);
  try {
    await page.getByRole('button', { name: titles[0] }).click();
    await page.getByRole('tab', { name: 'Changes' }).click();
    await page.locator('.cm-mergeView').waitFor();
    await bring(page, 41, 1);
    const before = await look(page, { press: 'Show unified diff' });
    expect(before.seen.map(line => line.text)).toEqual(['const after1 = 1;', 'const after1 = 1;']);
    await switchInPlace(page, before);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45_000);

it('holds your line when the ones above it turn out taller than the editor guessed', async () => {
  // Each new line wraps a word at a time, onto more rows than its length
  // suggests, which the editor finds out once it has drawn them. The rows come
  // out of the blank space beside the longer old side, so nothing changes size.
  const word = 'w'.repeat(45);
  const after = Array.from({ length: 130 }, (_, i) => `const after${i + 1} = '${Array(5).fill(word).join(' ')}';`);
  const { files, diff } = replacement([], Array.from({ length: 850 }, (_, i) => `const before${i + 1} = ${i + 1};`), after);
  const { page, errors } = await screen(1360, 'light', files, diff);
  page.setDefaultTimeout(15_000);
  try {
    await page.getByRole('button', { name: titles[0] }).click();
    await page.getByRole('tab', { name: 'Changes' }).click();
    await page.getByRole('button', { name: 'Show unified diff' }).click();
    await page.locator('[data-line]').first().waitFor();
    await page.locator('[data-changes-scroll]').evaluate(el => { el.scrollTop = 850 * 24 + 90 * 40; });
    await bring(page, 90, 0);
    await switchInPlace(page, await look(page, { press: 'Show split diff' }));
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45_000);

/** A long file with edits, insertions, deletions and wrapped lines scattered through it, the same every run. */
function messyDiff(random: () => number) {
  const text = (name: string, i: number) => `const ${name}${i} = ${random() < 0.12 ? "'" + 'long words that wrap '.repeat(3 + Math.floor(random() * 12)) + "'" : i};`;
  const base = Array.from({ length: 700 }, (_, i) => text('keep', i));
  const current: string[] = [];
  for (let i = 0; i < base.length;) {
    const kind = random();
    const size = 1 + Math.floor(random() * (random() < 0.2 ? 90 : 12));
    if (kind < 0.1) i += size;
    else if (kind < 0.2) {
      for (let k = 0; k < size; k++) current.push(text('add', i * 100 + k));
      current.push(base[i++]);
    } else if (kind < 0.32) {
      for (let k = 0; k < Math.ceil(size * (0.3 + random())); k++) current.push(text('new', i * 100 + k));
      i += size;
    } else for (let k = 0; k < size + 4 && i < base.length; k++) current.push(base[i++]);
  }
  const folder = mkdtempSync(join(tmpdir(), 'ri-messy-diff-'));
  let out = '';
  try {
    writeFileSync(join(folder, 'a'), base.join('\n'));
    writeFileSync(join(folder, 'b'), current.join('\n'));
    execFileSync('git', ['diff', '--no-index', '-U3', 'a', 'b'], { cwd: folder, encoding: 'utf8' });
  } catch (error) {
    // Git exits 1 when the files differ.
    out = (error as { stdout: string }).stdout;
  } finally { rmSync(folder, { recursive: true, force: true }); }
  return { kind: 'split', base: base.join('\n'), current: current.join('\n'), patch: out.slice(out.indexOf('\n@@ ') + 1) };
}

it('keeps your place wherever you switch views in a messy diff', async () => {
  let seed = 11;
  const random = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const diff = messyDiff(random);
  const inPatch = new Set(diff.patch.split('\n').map(line => line.slice(1)));
  const files = Array.from({ length: 4 }, (_, i) => ({ path: `src/messy-${i}.ts`, status: 'modified', additions: 300, deletions: 300 }));
  const { page, errors } = await screen(1360, 'light', files, diff);
  page.setDefaultTimeout(15_000);
  try {
    await page.getByRole('button', { name: titles[0] }).click();
    await page.getByRole('tab', { name: 'Changes' }).click();
    await page.locator('.cm-mergeView').first().waitFor();
    const still = async () => {
      let last = await look(page);
      for (let same = 0; same < 2;) {
        await page.waitForTimeout(120);
        const now = await look(page);
        same = now.drawn && JSON.stringify(now) === JSON.stringify(last) ? same + 1 : 0;
        last = now;
      }
      return last;
    };
    let switches = 0;
    // Stay clear of the very end, where the page can't scroll far enough to keep a line up.
    for (let i = 0; i < 24 && switches < 10; i++) {
      await page.evaluate(part => {
        const box = document.querySelector('[data-changes-scroll]')!;
        box.scrollTop = part * (box.scrollHeight - box.clientHeight);
      }, 0.05 + random() * 0.7);
      const { split } = await still();
      const before = await look(page, { press: split ? 'Show unified diff' : 'Show split diff' });
      // Split also shows a few unchanged lines the patch leaves out, which unified has no row for.
      if (!before.seen.length || before.seen.some(line => !inPatch.has(line.text))) {
        await expect.poll(async () => (await look(page)).split, { timeout: 8000 }).toBe(!split);
        continue;
      }
      switches++;
      await switchInPlace(page, before);
    }
    expect(switches).toBe(10);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 90_000);

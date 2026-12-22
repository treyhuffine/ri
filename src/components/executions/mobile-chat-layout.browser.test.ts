/**
 * Phone chat layout: one top bar with a title chat switcher, one horizontal
 * status pill shelf above the message box (git, Up next, collaboration,
 * linked tasks), muted mic popover when voice is unavailable,
 * flush bottom navigation, and both status pills + bottom nav hiding while
 * typing so the transcript keeps its vertical budget.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

let fixture: Awaited<ReturnType<typeof browserFixture>>;

beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { TipProvider } from './src/components/ui/tip';
    import { ConfirmProvider } from './src/components/ui/confirm-dialog';
    import { WorkContext } from './src/contexts/work-context';
    import { trpc } from './src/lib/trpc/client';
    import { coordinationKey } from './src/hooks/use-coordination';
    import { ExecutionHeader } from './src/components/executions/execution-header';
    import { ExecutionComposer } from './src/components/executions/execution-composer';
    import { MobileGitPill } from './src/components/executions/mobile-git-pill';
    import { ExecutionTaskChips } from './src/components/executions/execution-task-chips';
    import { HomePhoneBar } from './src/components/mobile/mobile-tab-bar';
    import { MessageSquare, Bot, Plus, Layers3, MoreHorizontal } from 'lucide-react';

    const params = new URLSearchParams(location.search);
    document.documentElement.classList.toggle('dark', params.get('theme') === 'dark');

    const now = Date.now();
    const at = (mins) => new Date(now + mins * 60_000).toISOString();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

    const session = {
      id: 'chat-1',
      executionId: 'exec-1',
      workspaceId: 'ws-1',
      label: 'API Release Blockers',
      status: 'active',
      harness: 'claude',
      model: 'opus',
      effort: 'medium',
      permissionMode: 'auto_all',
      worktreePath: '/repo/api-infra',
      branchName: 'main',
      prNumber: null,
      startedAt: at(-60),
      lastActivityAt: at(-8),
      lastOutcomeEventAt: at(-8),
      execution: { label: 'API Infrastructure / GEX', pinnedAt: null },
    };
    const workspace = {
      id: 'ws-1',
      name: 'API Infrastructure',
      cwd: '/repo/api-infra',
      isGit: true,
      baseBranch: 'main',
      emoji: null,
      status: 'active',
    };

    client.setQueryData(['execution', 'exec-1', 'chats'], {
      sessions: [
        { id: 'chat-1', label: 'API Release Blockers', status: 'active', isCurrent: true, running: false, background: false, startedAt: at(-60), lastActivityAt: at(-8), lastOutcomeEventAt: at(-8), lastViewedAt: at(-1), unreadMarkerAt: null, tabSortKey: 'a0' },
        { id: 'chat-2', label: 'Ball-coach-gex-handover', status: 'active', isCurrent: false, running: true, background: false, startedAt: at(-120), lastActivityAt: at(-2), lastOutcomeEventAt: at(-2), lastViewedAt: at(-10), unreadMarkerAt: null, tabSortKey: 'a1' },
        { id: 'chat-3', label: 'Legacy SDK audit', status: 'archived', isCurrent: false, running: false, background: false, startedAt: at(-300), lastActivityAt: at(-200), lastOutcomeEventAt: at(-200), lastViewedAt: at(-190), unreadMarkerAt: null, tabSortKey: null },
      ],
    });
    client.setQueryData(['session', 'chat-1', 'events'], []);
    client.setQueryData(trpc.messageQueue.list.queryKey({ sessionId: 'chat-1' }), { messages: [], limit: null });
    client.setQueryData(['triggers', { targetKind: 'session' }], [
      { id: 't-1', name: 'Morning check', prompt: 'Tracker chat morning check (Dec 8)', targetKind: 'session', targetSessionId: 'chat-1', kind: 'at', intervalSeconds: null, cronExpression: null, runAt: at(1200), timezone: null, nextRunAt: at(1200), enabled: true },
      { id: 't-2', name: 'Afternoon refresh', prompt: 'Tue Dec 8, 2:30 PM ET: refresh release status', targetKind: 'session', targetSessionId: 'chat-1', kind: 'at', intervalSeconds: null, cronExpression: null, runAt: at(1560), timezone: null, nextRunAt: at(1560), enabled: true },
      { id: 't-3', name: 'Readiness sweep', prompt: 'Pre-launch API readiness sweep', targetKind: 'session', targetSessionId: 'chat-1', kind: 'at', intervalSeconds: null, cronExpression: null, runAt: at(3000), timezone: null, nextRunAt: at(3000), enabled: true },
    ]);
    client.setQueryData(coordinationKey('chat-1'), {
      unrestricted: false,
      policy: 'allow',
      source: 'global',
      levels: [{ source: 'chat', value: null }],
      scopes: { chat: 'chat-1', execution: 'exec-1', agent: 'ws-1', global: '1' },
      heldAt: null,
      active: { starting: false, chatIds: ['chat-a', 'chat-b', 'chat-c'], assignmentsWaiting: 0 },
      pending: 0,
      approvals: [],
    });
    client.setQueryData(trpc.executions.tasksGet.queryOptions({ params: { id: 'exec-1' } }).queryKey, [
      { id: 'task-1', title: 'Ship 0DTE glossary', status: 'in_progress' },
    ]);

    window.__events = [];
    const navigation = {
      openAgent(id) { window.__events.push(['openAgent', id]); },
      openExecution(id) { window.__events.push(['openExecution', id]); },
      openTask(id) { window.__events.push(['openTask', id]); },
      openNote(id) { window.__events.push(['openNote', id]); },
      goHome() { window.__events.push(['goHome']); },
    };
    const activity = {
      activeSessionId: 'chat-1',
      streamingSessionIds: new Set(),
      backgroundSessionIds: new Set(),
      pendingInputSessionIds: new Set(),
      setActiveExecutionId() {},
      setSessionStreaming() {},
    };

    const tabs = [
      { id: 'chat', label: 'Chat', icon: MessageSquare, active: false, onClick: () => {} },
      { id: 'agents', label: 'Agents', icon: Bot, active: true, onClick: () => {}, badge: { count: 5, kind: 'working' } },
      { id: 'create', label: '', icon: Plus, active: false, onClick: () => {} },
      { id: 'deck', label: 'Deck', icon: Layers3, active: false, onClick: () => {} },
      { id: 'more', label: 'More', icon: MoreHorizontal, active: false, onClick: () => {} },
    ];

    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}>
        <TipProvider>
          <ConfirmProvider>
            <WorkContext navigation={navigation} activity={activity}>
              <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
                <ExecutionHeader
                  session={session}
                  workspace={workspace}
                  onClose={() => navigation.goHome()}
                  isRunning={false}
                  hasBackgroundTasks
                  onOpenTools={() => window.__events.push(['openTools'])}
                  onNewChat={() => window.__events.push(['newChat'])}
                />
                <main data-testid="transcript" className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3 text-[14px] leading-relaxed">
                  <p className="mb-3">The agent will also check enum values, preset names, MCP tools and error messages for anything my scan missed.</p>
                  <p className="mb-3"><strong>Docs:</strong> a "Names and terms" page next to Getting started, with the naming rules and a glossary of trading terms. It includes 0DTE as a worked example (<code>maxDaysToExpiration=0</code>). The MCP tool descriptions get the same hint, so AI assistants find it.</p>
                  <p><strong>Still queued:</strong> the follow-up agent is checking legacy query aliases so we do not break existing clients before cutting the release.</p>
                </main>
                <ExecutionComposer
                  sessionId="chat-1"
                  autoFocus={false}
                  permissionMode="auto_all"
                  harness="claude"
                  model="opus"
                  effort="medium"
                  onSend={() => {}}
                  mobileShelfStart={<MobileGitPill session={session} workspace={workspace} onOpenChanges={() => window.__events.push(['openChanges'])} />}
                  mobileShelfEnd={<ExecutionTaskChips executionId="exec-1" presentation="pill" />}
                />
                <HomePhoneBar tabs={tabs} />
              </div>
            </WorkContext>
          </ConfirmProvider>
        </TipProvider>
      </QueryClientProvider>,
    );
  `, [
    {
      name: 'mobile-layout-stubs',
      setup(build) {
        const stubs: Record<string, string> = {
          '@/hooks/use-voice-input': `
            export const useVoiceInput = () => ({
              isSupported: false,
              isRecording: false,
              isTranscribing: false,
              transcript: '',
              clearTranscript() {},
              toggleRecording() {},
              cancelRecording() {},
              stream: null,
              error: null,
              provider: null,
              captureMode: null,
              unsupportedReason: 'Local speech is unavailable. Start or repair Parakeet, or explicitly choose another provider in Voice settings.',
            });
          `,
          '@/hooks/use-execution-actions': `
            export const useOpenablePr = () => null;
            export const useSessionPr = () => ({ data: null });
            export const useHelpWithError = () => ({ mutate() {}, isPending: false });
            export const useMergePr = () => ({ mutate() {}, isPending: false });
            export const useSetAutoMerge = () => ({ mutate() {}, isPending: false });
            export const useOpenPr = () => ({ mutate() {}, isPending: false });
            export const useExecutionActions = () => ({
              state: new URLSearchParams(location.search).get('watching') === 'other' ? { kind: 'cleanNoBranch' } : { kind: 'dirty', staged: 1, unstaged: 1, untracked: 0 },
              base: null,
              openablePr: null,
              push: { mutate() {}, reset() {}, isPending: false },
              pullBase: { mutate() {}, isPending: false },
              pullUpstream: { mutate() {}, isPending: false },
              retrySetup: { mutate() {}, isPending: false },
              resolveConflicts: { mutate() {}, isPending: false },
            });
          `,
          '@/hooks/use-code-review': `
            const watch = { id: 'w', repo: 'o/r', number: 402, goal: 'ready', fix: false, stage: 'waiting', names: [], outcome: null, unreadable: null, checkedAt: new Date().toISOString() };
            export const usePullWatches = () => ({ data: new URLSearchParams(location.search).has('watching') ? [watch] : [] });
            export const useAttachedChanges = () => ({ data: undefined });
            export const useStopWatching = () => ({ mutate(input) { window.__events.push(['stopWatching', input.number]); } });
          `,
          '@/hooks/use-pr-suggestions': `
            export const usePrSuggestions = () => ({ prs: [], link() {}, dismiss() {}, pending: false, error: null });
          `,
          '@/components/settings/settings-store': `
            export const openSettings = (section) => { window.__events?.push(['openSettings', section]); };
          `,
        };
        for (const [spec, contents] of Object.entries(stubs)) {
          build.onResolve({ filter: new RegExp('^' + spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') }, () => ({ path: spec, namespace: 'fixture' }));
          build.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => (args.path === spec ? { contents, loader: 'tsx', resolveDir: process.cwd() } : undefined));
        }
      },
    },
  ], { css: true });
}, 120_000);

afterAll(async () => {
  await fixture?.close();
});

async function openPhone(theme: 'light' | 'dark' = 'light', query = ''): Promise<Page> {
  const page = await fixture.browser.newPage({
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: process.env.RI_SAVE_SHOTS ? 3 : 1,
    hasTouch: true,
    isMobile: true,
  });
  testTimeouts(page, 8_000);
  // A visual viewport the test can shrink, the way an on-screen keyboard does
  // (mobile-new-chat.browser.test.ts).
  await page.addInitScript(() => {
    let keyboard = 0;
    const viewport = new EventTarget();
    Object.defineProperties(viewport, {
      height: { get: () => window.innerHeight - keyboard },
      width: { get: () => window.innerWidth },
      offsetTop: { get: () => 0 },
      offsetLeft: { get: () => 0 },
      scale: { get: () => 1 },
    });
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => viewport });
    (window as unknown as { setKeyboard: (px: number) => void }).setKeyboard = (px) => { keyboard = px; viewport.dispatchEvent(new Event('resize')); };
  });
  await page.goto(`${fixture.url}/?theme=${theme}${query}`);
  await page.locator('[data-slot="mobile-status-shelf"]').waitFor();
  return page;
}

it('keeps phone chat chrome compact with ~60%+ transcript height and zero horizontal overflow', async () => {
  const page = await openPhone('light');
  try {
    // No permanent Voice unavailable text line below the composer.
    expect(await page.getByText(/Voice unavailable: Local speech/).count()).toBe(0);
    // No expanded desktop Up next card inline.
    expect(await page.locator('[data-slot="message-queue"]').count()).toBe(0);
    // No horizontal scroll on the document itself.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(393);

    const metrics = await page.evaluate(() => {
      const transcript = document.querySelector('[data-testid="transcript"]')!.getBoundingClientRect();
      const shelf = document.querySelector('[data-slot="mobile-status-shelf"]')!.getBoundingClientRect();
      const nav = document.querySelector('nav[aria-label="Home"]')!.getBoundingClientRect();
      const createBtn = document.querySelector('button[aria-label="Create"]')!.getBoundingClientRect();
      const status = document.querySelector('[aria-label^="Status:"]')!.getBoundingClientRect();
      const live = [...document.querySelectorAll('span')].find((el) => el.textContent?.trim() === 'Live')!.getBoundingClientRect();
      return {
        transcriptHeight: transcript.height,
        transcriptShare: transcript.height / window.innerHeight,
        shelfHeight: shelf.height,
        navHeight: nav.height,
        createTopAboveNav: nav.top - createBtn.top,
        statusRight: status.right,
        liveLeft: live.left,
      };
    });

    // Even with git, 3 up next, 3 collaborating chats, task, and bottom nav:
    // the transcript keeps >60% of the viewport and the status shelf stays one compact row.
    expect(metrics.transcriptShare).toBeGreaterThan(0.6);
    expect(metrics.shelfHeight).toBeLessThanOrEqual(42);
    // Flush + button never protrudes above the bottom nav border into the composer.
    expect(metrics.createTopAboveNav).toBeLessThanOrEqual(0);
    // Status text and Live badge never collide on line 2 of the compact phone header.
    expect(metrics.statusRight).toBeLessThanOrEqual(metrics.liveLeft + 0.5);
    if (process.env.RI_SAVE_SHOTS) {
      await page.screenshot({ path: `${process.env.RI_SAVE_SHOTS}/real-phone-resting.png` });
    }
  } finally {
    await page.close();
  }
});

it('keeps every control accessible through the title switcher, status pill sheets, and muted mic popover', async () => {
  const page = await openPhone('light');
  try {
    // 1. The title is the chat's name, as every list shows it and Rename edits it. With
    //    two tabs open, line two names the open tab. The title opens the switcher sheet
    //    with New chat, open chats, and archived chats.
    const switcher = page.getByRole('button', { name: /^Switch chat: API Infrastructure \/ GEX, API Release Blockers/ });
    expect(await switcher.textContent()).toContain('API Infrastructure / GEX');
    expect(await page.locator('header, div').filter({ has: switcher }).last().textContent()).toContain('API Release Blockers');
    await switcher.click();
    await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
    expect(await page.getByText('Ball-coach-gex-handover').isVisible()).toBe(true);
    expect(await page.getByText('Legacy SDK audit').isVisible()).toBe(true);
    if (process.env.RI_SAVE_SHOTS) {
      await page.waitForTimeout(350);
      await page.screenshot({ path: `${process.env.RI_SAVE_SHOTS}/real-phone-switcher.png` });
    }
    await page.keyboard.press('Escape');

    // 2. Up next pill opens sheet with all 3 scheduled items (no redundant subtitle).
    await page.getByRole('button', { name: 'Up next: 3 up next', exact: true }).click();
    await page.getByText('Tracker chat morning check (Dec 8)').waitFor();
    expect(await page.getByText('Pre-launch API readiness sweep').isVisible()).toBe(true);
    expect(await page.getByText('A scheduled check-in').count()).toBe(0);
    if (process.env.RI_SAVE_SHOTS) {
      await page.waitForTimeout(350);
      await page.screenshot({ path: `${process.env.RI_SAVE_SHOTS}/real-phone-upnext.png` });
    }
    await page.keyboard.press('Escape');

    // 3. Git pill opens sheet with Commit & push and Review changed files.
    await page.getByRole('button', { name: 'Git status: 2 uncommitted', exact: true }).click();
    await page.getByText('Review changed files').waitFor();
    await page.keyboard.press('Escape');

    // 4. Collaboration pill opens sheet with Pause incoming.
    await page.getByRole('button', { name: 'Chat collaboration: 3 chats', exact: true }).click();
    await page.getByRole('button', { name: 'Pause incoming', exact: true }).waitFor();
    await page.keyboard.press('Escape');

    // 5. Muted mic button opens Voice unavailable popover with Voice settings link.
    const micOff = page.getByRole('button', { name: 'Voice unavailable', exact: true });
    await micOff.click();
    await page.getByText(/Local speech is unavailable/).waitFor();
    await page.getByRole('button', { name: 'Voice settings', exact: true }).click();
    expect(await page.evaluate(() => (window as unknown as { __events: unknown[] }).__events))
      .toContainEqual(['openSettings', 'voice']);
  } finally {
    await page.close();
  }
});

it('tucks away status pills and bottom nav while the keyboard is up, and only then', async () => {
  const page = await openPhone('light');
  const setKeyboard = (px: number) => page.evaluate((h) => (window as unknown as { setKeyboard: (px: number) => void }).setKeyboard(h), px);
  try {
    const shelf = page.locator('[data-slot="mobile-status-shelf"]');
    const nav = page.locator('nav[aria-label="Home"]');
    await shelf.waitFor();
    await nav.waitFor();

    // The composer focuses itself when a chat opens, and a phone shows no
    // keyboard for that. Focus with no keyboard keeps both.
    await page.locator('.ProseMirror').click();
    await page.waitForTimeout(150);
    expect(await shelf.count()).toBe(1);
    expect(await nav.count()).toBe(1);

    // The keyboard comes up: pills and bottom nav step aside.
    await setKeyboard(336);
    await expect.poll(() => shelf.count()).toBe(0);
    await expect.poll(() => nav.count()).toBe(0);

    // The keyboard goes down: both come back, even while the box keeps focus.
    await setKeyboard(0);
    await expect.poll(() => shelf.count()).toBe(1);
    await expect.poll(() => nav.count()).toBe(1);

    // A pinch zoom shrinks the visual viewport too, with nothing to type in.
    await page.locator('[data-testid="transcript"]').click();
    await setKeyboard(336);
    await page.waitForTimeout(150);
    expect(await shelf.count()).toBe(1);
    expect(await nav.count()).toBe(1);
  } finally {
    await page.close();
  }
});

it.each([
  { what: 'its own pull request', query: '&watching=own', pill: 'Git status: 2 uncommitted, watching' },
  { what: 'one that isn’t its own, with no changes to show', query: '&watching=other', pill: 'Git status: Watching #402' },
])('says that a chat is watching $what, and stops it from the sheet', async ({ query, pill }) => {
  const page = await openPhone('light', query);
  try {
    await page.getByRole('button', { name: pill, exact: true }).click();
    await page.getByRole('button', { name: 'Watching #402', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Stop watching' }).click();
    expect(await page.evaluate(() => (window as unknown as { __events: unknown[] }).__events)).toContainEqual(['stopWatching', 402]);
  } finally {
    await page.close();
  }
});

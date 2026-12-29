/**
 * The chat's bar holds which chat this is, Terminal and Tools, and where its
 * code stands, at every width a chat can have. The title and the ⋯ menu are
 * always there, and nothing ever prints over anything else.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';
import { agentInitials } from '@/lib/client/agent-initials';

let fixture: Awaited<ReturnType<typeof browserFixture>>;

const TITLE = 'Build and roll out the production research exporter';
const FIRST_MESSAGE = 'When we start a chat, once a message is sent but before we…';

/** What a chat can have on its bar. */
interface Case {
  width: number;
  tier?: 'desktop' | 'tablet' | 'phone';
  live?: boolean;
  running?: boolean;
  background?: boolean;
  needsInput?: boolean;
  /** The worktree couldn't be made: true of the whole chat, every tab. */
  setupFailed?: boolean;
  started?: boolean;
  prs?: boolean;
  git?: 'behind' | 'dirty' | 'pr' | 'clean';
  watching?: boolean;
  /** What the agent's icon is made of (an emoji by default). */
  picture?: 'image' | 'emoji' | 'none';
  /** No title yet: its first message, or nothing sent. */
  untitled?: 'sent' | 'empty';
  /** Ri is making its title. */
  naming?: boolean;
}

beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { TipProvider } from './src/components/ui/tip';
    import { ConfirmProvider } from './src/components/ui/confirm-dialog';
    import { WorkContext } from './src/contexts/work-context';
    import { ExecutionHeader } from './src/components/executions/execution-header';
    const C = JSON.parse(new URLSearchParams(location.search).get('case') ?? '{}');
    window.__events = [];
    const at = (mins) => new Date(Date.now() + mins * 60_000).toISOString();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(['execution', 'exec-1', 'chats'], { sessions: [] });
    const session = {
      id: 'chat-1', executionId: 'exec-1', workspaceId: 'ws-1', label: C.untitled ? null : ${JSON.stringify(TITLE)}, standInTitle: C.untitled === 'sent' ? ${JSON.stringify(FIRST_MESSAGE)} : null, titleOnItsWay: !!C.naming, status: 'active', harness: 'claude',
      worktreePath: C.setupFailed ? null : C.live ? '/repo' : '/worktree', branchName: C.live ? 'main' : 'exporter', prNumber: null,
      startedAt: at(-60), lastActivityAt: at(-4), lastOutcomeEventAt: at(-4), lastViewedAt: at(-1),
      execution: { label: C.untitled ? null : ${JSON.stringify(TITLE)}, pinnedAt: null },
      setupError: C.setupFailed ? 'Could not create the worktree' : null,
      startedBy: C.started ? { requestId: 'r', sessionId: 'parent', address: 'session:parent', kind: 'chat', label: 'Release checks', workspaceId: 'ws-2', workspaceName: 'App', requestStatus: 'completed' } : null,
    };
    const image = { fileName: 'agent-icon.png', originalName: 'icon.png', mimeType: 'image/png', size: 68, uploadedAt: at(-600) };
    const workspace = { id: 'ws-1', name: 'insiderfinance-tradedata', cwd: '/repo', isGit: true, baseBranch: 'main', status: 'active', areaId: null,
      emoji: (C.picture ?? 'emoji') === 'emoji' ? '🏦' : null, attachments: C.picture === 'image' ? [image] : [] };
    const navigation = { openAgent() {}, openExecution(id) { window.__events.push(['openExecution', id]); }, openTask() {}, openNote() {}, goHome() {} };
    const activity = { activeSessionId: 'chat-1', streamingSessionIds: new Set(), backgroundSessionIds: new Set(), pendingInputSessionIds: new Set(C.needsInput ? ['chat-1'] : []), setActiveExecutionId() {}, setSessionStreaming() {} };
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}><TipProvider><ConfirmProvider><WorkContext navigation={navigation} activity={activity}>
        <div className={(C.tier && C.tier !== 'desktop' ? '' : '@container/exec ') + 'bg-background text-foreground'} style={{ width: C.width }}>
          <ExecutionHeader session={session} workspace={workspace} onClose={() => {}} isRunning={!!C.running} hasBackgroundTasks={!!C.background}
            {...(C.tier && C.tier !== 'desktop' ? { onOpenTools: () => {} } : { workbench: { terminalOpen: false, onToggleTerminal: () => window.__events.push(['terminal']), panelOpen: false, onTogglePanel: () => window.__events.push(['tools']), panelLabel: 'Run' } })} />
        </div>
      </WorkContext></ConfirmProvider></TipProvider></QueryClientProvider>,
    );
  `, [{
    name: 'header-stubs',
    setup(build) {
      const read = `const C = JSON.parse(new URLSearchParams(location.search).get('case') ?? '{}');`;
      const stubs: Record<string, string> = {
        '@/hooks/use-viewport-tier': `${read} export const useViewportTier = () => C.tier ?? 'desktop';`,
        '@/hooks/use-areas': `export const useAreas = () => ({ data: [] });`,
        '@/hooks/use-live-background-tasks': `export const useLiveBackgroundTasks = () => ({ tasks: [], subagents: [], commands: [] });`,
        '@/hooks/use-pr-suggestions': `${read} export const usePrSuggestions = () => ({ prs: C.prs ? [{ number: 214, title: 'Retry archive reads', url: 'https://github.com/o/r/pull/214' }] : [], link(pr) { window.__events.push(['link', pr.number]); }, dismiss() {}, pending: false, error: null });`,
        '@/hooks/use-devices': `export const useRunsOnSeveralDevices = () => false; export const useDevice = () => null; export const useDevices = () => ({ data: [] }); export const useThisDevice = () => null;`,
        '@/hooks/use-code-review': `${read}
          import { useState } from 'react';
          const watch = { id: 'w', repo: 'o/r', number: 402, goal: 'merged', fix: true, stage: 'waiting', names: [], outcome: null, unreadable: null, checkedAt: new Date(Date.now() - 120_000).toISOString() };
          let stopped = false; const listeners = new Set();
          export const usePullWatches = () => { const [, draw] = useState(0); listeners.add(() => draw(n => n + 1)); return { data: C.watching && !stopped ? [watch] : [] }; };
          export const useStopWatching = () => ({ mutate(input) { window.__events.push(['stop', input]); stopped = true; for (const draw of listeners) draw(); } });`,
        '@/hooks/use-execution-actions': `${read}
          const STATES = { behind: { kind: 'behindBase', behind: 57 }, dirty: { kind: 'dirty', staged: 1, unstaged: 2, untracked: 0 }, clean: { kind: 'cleanNoBranch' }, pr: { kind: 'prOpenInSync', prNumber: 402, prUrl: '#', signal: 'changesRequested' } };
          const pr = C.git === 'pr' ? { number: 402, url: '#', closed: false } : null;
          const mutation = () => ({ mutate() {}, reset() {}, isPending: false });
          export const useOpenablePr = () => pr;
          export const useSessionPr = () => ({ data: pr ? { pr: { state: 'OPEN', checks: { state: 'passing', total: 6, passed: 6, failed: 0, pending: 0 }, reviewDecision: 'changes_requested' } } : null });
          export const useHelpWithError = mutation, useMergePr = mutation, useSetAutoMerge = mutation, useOpenPr = mutation;
          export const useExecutionActions = () => ({ state: STATES[C.git ?? 'behind'], base: { name: 'main', behind: 57 }, openablePr: pr, push: mutation(), pullBase: mutation(), pullUpstream: mutation(), retrySetup: mutation(), resolveConflicts: mutation() });`,
      };
      for (const [spec, contents] of Object.entries(stubs)) {
        build.onResolve({ filter: new RegExp('^' + spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') }, () => ({ path: spec, namespace: 'fixture' }));
        build.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => (args.path === spec ? { contents, loader: 'tsx', resolveDir: process.cwd() } : undefined));
      }
    },
  }], { css: true });
}, 120_000);

afterAll(async () => { await fixture?.close(); });

async function open(c: Case): Promise<Page> {
  // The viewport picks the layout, the pane's own width what fits in it.
  const viewport = c.tier === 'phone' || c.tier === 'tablet' ? c.width : 1600;
  const page = testTimeouts(await fixture.browser.newPage({ viewport: { width: viewport, height: 700 } }), 8_000);
  await page.goto(`${fixture.url}/?case=${encodeURIComponent(JSON.stringify(c))}`);
  await page.getByRole('button', { name: 'Chat menu', exact: true }).waitFor();
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  return page;
}

/** Everything drawn on the bar, left to right, by where its ink really ends. */
async function measure(page: Page) {
  return page.evaluate((title) => {
    const bar = document.querySelector('[data-slot="chat-bar"]')!;
    const name = (el: Element) => el.getAttribute('aria-label') || (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim();
    const parts = [...bar.querySelectorAll('button, a, [aria-label^="Status:"], .ri-status-badge, [data-slot="status-strip"]')]
      .filter((el) => el.getBoundingClientRect().width > 0 && !el.parentElement!.closest('button, a, [data-slot="status-strip"]'))
      .map((el) => { const r = el.getBoundingClientRect(); return { name: name(el), left: r.left, right: r.right }; })
      .sort((a, b) => a.left - b.left);
    const menu = bar.querySelector('[aria-label="Chat menu"]')!.getBoundingClientRect();
    const top = document.elementFromPoint(menu.left + menu.width / 2, menu.top + menu.height / 2);
    const heading = [...bar.querySelectorAll('button')].find((b) => b.innerText === title)!;
    return {
      parts,
      over: bar.scrollWidth - bar.clientWidth,
      menuReachable: !!top?.closest('[aria-label="Chat menu"]'),
      title: heading.getBoundingClientRect().width,
      titleWhole: heading.scrollWidth <= heading.clientWidth,
    };
  }, TITLE);
}

const BUSIEST = { live: true, background: true, started: true, prs: true, git: 'pr', watching: true } as const;

describe('before the title arrives', () => {
  const sizes = [{ width: 1512 }, { width: 800, tier: 'tablet' }] as Case[];
  const shownTitle = (page: Page) => page.getByRole('button', { name: FIRST_MESSAGE, exact: true }).locator('visible=true');
  const field = (page: Page) => page.getByRole('textbox', { name: 'Chat title' }).locator('visible=true');

  it.each(sizes)('shows the first message, disabled, while the title is on its way (%o)', async (c) => {
    const page = await open({ ...c, untitled: 'sent', naming: true, running: true });
    try {
      const title = shownTitle(page);
      expect(await title.getAttribute('aria-disabled')).toBe('true');
      expect(await title.evaluate((el) => getComputedStyle(el).opacity)).toBe('0.5');
      const box = (await title.boundingBox())!;
      await page.mouse.move(box.x + 20, box.y + box.height / 2, { steps: 8 });
      await page.getByRole('tooltip').filter({ hasText: 'You can rename it once it has a title' }).waitFor();
      await title.click({ force: true });
      expect(await field(page).count()).toBe(0);
      await page.getByRole('button', { name: 'Chat menu', exact: true }).locator('visible=true').click();
      expect(await page.getByRole('button', { name: 'Rename', exact: true }).isDisabled()).toBe(true);
    } finally { await page.close(); }
  });

  it('stays disabled when a quick answer finishes before the title', async () => {
    const page = await open({ width: 1512, untitled: 'sent', naming: true });
    try {
      expect(await shownTitle(page).getAttribute('aria-disabled')).toBe('true');
    } finally { await page.close(); }
  });

  it.each([{ setupFailed: true }, { running: true }])('can be renamed once no title is coming, whatever the chat is doing (%o)', async (c) => {
    const page = await open({ width: 1512, untitled: 'sent', ...c });
    try {
      expect(await shownTitle(page).getAttribute('aria-disabled')).toBeNull();
    } finally { await page.close(); }
  });

  it('can be renamed when no title came, with the message still in view', async () => {
    const page = await open({ width: 1512, untitled: 'sent' });
    try {
      const title = shownTitle(page);
      expect(await title.getAttribute('aria-disabled')).toBeNull();
      await title.click();
      expect(await field(page).inputValue()).toBe('');
      expect(await field(page).getAttribute('placeholder')).toBe(FIRST_MESSAGE);
    } finally { await page.close(); }
  });

  it('says Untitled, and can be named, before anything is sent', async () => {
    const page = await open({ width: 1512, untitled: 'empty' });
    try {
      await page.getByRole('button', { name: 'Untitled', exact: true }).locator('visible=true').click();
      expect(await field(page).count()).toBe(1);
    } finally { await page.close(); }
  });
});

describe('a pull request being watched', () => {
  it.each([{ width: 1512, git: 'pr' }, { width: 900, git: 'pr' }, { width: 1512, git: 'clean' }] as Case[])('says so beside its PR, and can be stopped there (%o)', async (c) => {
    const page = await open({ ...c, watching: true });
    try {
      const chip = page.getByRole('button', { name: 'Watching #402' });
      await chip.click();
      const menu = page.getByRole('menu');
      expect(await menu.innerText()).toMatch(/o\/r#402\s+Until it’s merged, fixing what fails\s+Waiting on GitHub · Checked 2m ago\s+Stop watching/);
      await page.getByRole('menuitem', { name: 'Stop watching' }).click();
      await chip.waitFor({ state: 'detached' });
      expect(await page.evaluate(() => (window as unknown as { __events: unknown[] }).__events)).toEqual([['stop', { sessionId: 'chat-1', repo: 'o/r', number: 402 }]]);
    } finally { await page.close(); }
  });
});

describe('the chat bar on a desktop', () => {
  it.each([1512, 1256, 1120, 1000, 900, 860, 760, 700, 640])('fits everything a chat can have, side by side, in a %i px pane', async (width) => {
    for (const c of [{ width }, { width, ...BUSIEST }, { width, live: true, running: true, git: 'dirty' }, { width, needsInput: true, started: true }] as Case[]) {
      const page = await open(c);
      try {
        const m = await measure(page);
        expect(m.over, JSON.stringify(c)).toBeLessThanOrEqual(0);
        expect(m.menuReachable).toBe(true);
        expect(m.title).toBeGreaterThanOrEqual(56);
        for (let i = 1; i < m.parts.length; i++) {
          expect(m.parts[i].left, `${m.parts[i - 1].name} runs into ${m.parts[i].name} (${JSON.stringify(c)})`).toBeGreaterThanOrEqual(m.parts[i - 1].right - 0.5);
        }
        expect(await page.getByRole('button', { name: 'Terminal', exact: true }).isVisible()).toBe(true);
        expect(await page.getByRole('button', { name: 'Tools', exact: true }).isVisible()).toBe(true);
      } finally { await page.close(); }
    }
  }, 60_000);

  it('shows the whole title where it used to lose it', async () => {
    const page = await open({ width: 1256, started: true, prs: true, git: 'behind' });
    try {
      expect((await measure(page)).titleWhole).toBe(true);
      const bar = (await page.locator('[data-slot="chat-bar"]').innerText()).replace(/\s+/g, ' ');
      for (const gone of ['Results', 'Link', 'from', 'Finished']) expect(bar).not.toContain(gone);
    } finally { await page.close(); }
  });

  it('speaks for the whole chat, and leaves what one tab is doing to its tab', async () => {
    const status = async (c: Partial<Case>) => {
      const page = await open({ width: 1256, ...c });
      try {
        const el = page.locator('[data-slot="chat-bar"] [aria-label^="Status:"]');
        return await el.count() ? await el.innerText() : null;
      } finally { await page.close(); }
    };
    expect(await status({})).toBeNull();
    // The tab strip below says these, for the tab they belong to.
    expect(await status({ running: true })).toBeNull();
    expect(await status({ needsInput: true })).toBeNull();
    expect(await status({ background: true })).toBeNull();
    expect(await status({ setupFailed: true })).toBe('Setup failed');
  });

  it('folds the status to its dot rather than cutting its words', async () => {
    for (const [c, whole] of [[{ width: 1256, setupFailed: true }, true], [{ width: 640, ...BUSIEST, setupFailed: true }, false]] as [Case, boolean][]) {
      const page = await open(c);
      try {
        const { words, box } = await page.locator('[data-slot="chat-bar"] [aria-label^="Status:"]').evaluate((el) => {
          const range = document.createRange(); range.selectNodeContents([...el.querySelectorAll('span')].find((s) => s.textContent === 'Setup failed')!);
          const w = range.getBoundingClientRect(); const b = el.getBoundingClientRect();
          return { words: { top: w.top, right: w.right }, box: { bottom: b.bottom, right: b.right } };
        });
        // On the line and inside it, or on the line below, out of sight.
        if (whole) expect(words.right).toBeLessThanOrEqual(box.right + 0.5);
        else expect(words.top).toBeGreaterThanOrEqual(box.bottom - 0.5);
      } finally { await page.close(); }
    }
  });

  it('keeps Live beside the code it qualifies, and drops the divider when there is none', async () => {
    let page = await open({ width: 1256, live: true, git: 'dirty' });
    try {
      const m = await measure(page);
      const names = m.parts.map((p) => p.name);
      expect(names.indexOf('Live')).toBeGreaterThan(names.indexOf('Tools'));
    } finally { await page.close(); }
    page = await open({ width: 1256, git: 'clean' });
    try {
      expect(await page.locator('[data-slot="chat-code"]').evaluate((el) => getComputedStyle(el).display)).toBe('none');
    } finally { await page.close(); }
  });

  it("leads with the agent's own icon, the one the rail shows, even when its name folds away", async () => {
    const icon = async (c: Case) => {
      const page = await open(c);
      try {
        const agent = page.locator('[data-slot="chat-bar"]').getByRole('button', { name: 'insiderfinance-tradedata', exact: true });
        const box = (await agent.boundingBox())!;
        return {
          image: await agent.evaluate((el) => { const img = el.querySelector('img'); return img ? new URL(img.src).pathname : null; }),
          text: (await agent.innerText()).trim(),
          width: box.width,
        };
      } finally { await page.close(); }
    };
    expect(await icon({ width: 1256, picture: 'image' })).toMatchObject({ image: '/api/attachments/agent-icon.png', text: 'insiderfinance-tradedata' });
    expect(await icon({ width: 1256 })).toMatchObject({ image: null, text: '🏦\ninsiderfinance-tradedata' });
    expect(await icon({ width: 1256, picture: 'none' })).toMatchObject({ image: null, text: `${agentInitials('insiderfinance-tradedata')}\ninsiderfinance-tradedata` });
    // Narrower, the name gives way and the icon alone stays, never an empty pill.
    for (const picture of ['image', 'emoji', 'none'] as const) {
      const narrow = await icon({ width: 900, picture });
      expect(narrow.text).not.toContain('insiderfinance-tradedata');
      expect(narrow.width).toBeGreaterThan(16);
    }
  });

  it('keeps what left the bar in the menu: the chat that started it, and PRs it mentions', async () => {
    const page = await open({ width: 1256, started: true, prs: true });
    try {
      await page.getByRole('button', { name: 'Chat menu', exact: true }).click();
      await page.getByRole('button', { name: 'Link PR #214', exact: true }).click();
      await page.getByRole('button', { name: 'From Release checks', exact: true }).click();
      await page.locator('[data-slot="chat-bar"] [data-started-from]').click();
      expect(await page.evaluate(() => (window as unknown as { __events: unknown[] }).__events)).toEqual([['link', 214], ['openExecution', 'parent'], ['openExecution', 'parent']]);
      // Going there puts the menu away.
      expect(await page.getByRole('button', { name: 'From Release checks', exact: true }).count()).toBe(0);
    } finally { await page.close(); }
  });
});

describe('the chat bar on a phone or tablet', () => {
  it('keeps what the chat is doing under the title on a phone, which has no tab strip', async () => {
    const status = async (c: Partial<Case>) => {
      const page = await open({ tier: 'phone', width: 393, ...c });
      try {
        const el = page.locator('[aria-label^="Status:"]').filter({ visible: true });
        return await el.count() ? await el.innerText() : null;
      } finally { await page.close(); }
    };
    expect(await status({})).toBeNull();
    expect(await status({ running: true })).toBe('Working');
    expect(await status({ needsInput: true })).toBe('Needs input');
    expect(await status({ background: true })).toBe('Background task running');
  });

  it('leaves what one tab is doing to the tab strip on a tablet', async () => {
    const page = await open({ tier: 'tablet', width: 768, running: true });
    try {
      expect(await page.locator('[aria-label^="Status:"]').filter({ visible: true }).count()).toBe(0);
    } finally { await page.close(); }
  });

  it.each([['phone', 393], ['tablet', 768]] as const)("shows the agent's image before the title (%s)", async (tier, width) => {
    const page = await open({ tier, width, picture: 'image' });
    try {
      const img = page.locator('img').filter({ visible: true });
      expect(await img.count()).toBe(1);
      expect(await img.evaluate((el) => new URL((el as HTMLImageElement).src).pathname)).toBe('/api/attachments/agent-icon.png');
      const title = (await page.getByText(TITLE, { exact: true }).filter({ visible: true }).boundingBox())!;
      const pic = (await img.boundingBox())!;
      expect(pic.x + pic.width).toBeLessThanOrEqual(title.x);
    } finally { await page.close(); }
  });


  it.each([['phone', 360], ['phone', 393], ['phone', 430], ['tablet', 768], ['tablet', 1000]] as const)('keeps Live off Tools and the menu (%s, %i px)', async (tier, width) => {
    for (const c of [{ background: true }, { running: true }, {}]) {
      const page = await open({ tier, width, live: true, started: true, ...c });
      try {
        const box = async (locator: ReturnType<Page['locator']>) => (await locator.filter({ visible: true }).first().boundingBox())!;
        const live = await box(page.locator('.ri-status-badge', { hasText: 'Live' }));
        const tools = await box(page.getByRole('button', { name: 'Tools', exact: true }));
        const menu = await box(page.getByRole('button', { name: 'Chat menu', exact: true }));
        expect(live.x + live.width).toBeLessThanOrEqual(Math.min(tools.x, menu.x));
        expect(live.width).toBeGreaterThan(30);
        // Reachable: what's under the middle of the dots is the dots.
        await page.getByRole('button', { name: 'Chat menu', exact: true }).filter({ visible: true }).click({ timeout: 3_000 });
        await page.getByText('Link PR', { exact: true }).waitFor();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      } finally { await page.close(); }
    }
  }, 30_000);
});

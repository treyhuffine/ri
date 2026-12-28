/**
 * `provisionWorktreeForSession` runs once per execution at a time.
 *
 * Creating a session starts a provision in the background, and the first
 * message's self-heal (`ensureWorktreeReady`) finds no worktree yet and asks
 * for one too. Both used to build a worktree and a branch. The later one was
 * recorded and the other was left on disk with nothing pointing at it (seen
 * as `-2` worktree paths in real homes). These tests run real git so the
 * evidence is the repo itself: one worktree, one branch.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

vi.mock('@agentex/agent', () => ({
  getProvider: () => ({ capabilities: { concurrentSend: true }, createSession: vi.fn() }),
  listInstalledSkills: vi.fn(async () => ({})),
  commandInventoryFromEvent: () => null,
}));
vi.mock('@/lib/executor/adapter', () => ({
  dispatch: vi.fn(async () => {}),
  abort: vi.fn(async () => {}),
  invalidateHarnessSession: vi.fn(),
  close: vi.fn(async () => ({ closed: true })),
  ExecutorError: class extends Error {},
}));

/** Holds the copy of env files into a new worktree until a test lets it go. */
const copy = vi.hoisted(() => ({ held: null as Promise<void> | null }));
vi.mock('@/lib/workspaces/files-to-copy', async (original) => {
  const actual = await original<typeof import('@/lib/workspaces/files-to-copy')>();
  return { ...actual, copyFilesToWorktree: async (...args: Parameters<typeof actual.copyFilesToWorktree>) => { await copy.held; return actual.copyFilesToWorktree(...args); } };
});

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-provision-')));
const TEST_DB = path.join(ROOT, 'data.db');

const sh = (cwd: string, cmd: string) =>
  execSync(cmd, {
    cwd,
    env: { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b' },
  }).toString().trim();

type Q = typeof import('@/lib/db/queries');
let q: Q;

/** A committed repo with no remote, and a workspace on it whose worktrees land under ROOT. */
async function makeGitWorkspace(name: string) {
  const repo = path.join(ROOT, name);
  fs.mkdirSync(repo);
  sh(repo, 'git init -q -b main');
  fs.writeFileSync(path.join(repo, 'README.md'), '# hi\n');
  sh(repo, 'git add -A && git commit -qm init');

  const { getDb } = await import('@/lib/db');
  const { uuidv7 } = await import('uuidv7');
  const { workspaces } = await import('@/lib/db/schema');
  const id = uuidv7();
  getDb()
    .insert(workspaces)
    .values({
      id, name, slug: name, cwd: repo, isGit: true, baseBranch: 'main', status: 'active',
      worktreeRoot: path.join(ROOT, 'worktrees', name),
      filesToCopy: [], collapsed: false, skipLiveConfirm: false, browserEnabled: true,
    })
    .run();
  return { repo, ws: q.getWorkspace(id)! };
}

function worktrees(repo: string): string[] {
  return sh(repo, 'git worktree list --porcelain')
    .split('\n')
    .filter((l) => l.startsWith('worktree '))
    .map((l) => l.slice('worktree '.length))
    .filter((p) => p !== repo);
}

function branches(repo: string): string[] {
  return sh(repo, "git for-each-ref --format='%(refname:short)' refs/heads").split('\n').filter((b) => b !== 'main');
}

beforeAll(async () => {
  process.env.RI_DB_PATH = TEST_DB;
  const { resetDb } = await import('@/lib/db');
  resetDb();
  q = await import('@/lib/db/queries');
});

afterAll(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('provisionWorktreeForSession', () => {
  it('persists a launcher-selected PR in Live without fetching it or changing the checkout', async () => {
    const { repo, ws } = await makeGitWorkspace('live-pr');
    const beforeSha = sh(repo, 'git rev-parse HEAD');
    const { applyPick, resolveBase } = await import('@/lib/executions/launch-draft');
    const { dispatchExecutionSession } = await import('./dispatch');
    const chips = applyPick([], { kind: 'pr', key: '1352', number: 1352, title: 'Track signups' });

    // No remote exists. Attempting to fetch the selected PR would fail.
    const session = await dispatchExecutionSession({
      workspaceId: ws.id, harness: 'claude', liveMode: true,
      ...resolveBase(chips, 'live'),
    });

    expect(session).toMatchObject({ prNumber: 1352, branchName: 'main', baseSha: beforeSha, worktreePath: repo, setupStartedAt: null });
    expect(q.getExecution(session.executionId!)?.prNumber).toBe(1352);
    expect(q.getChatSessionWithExecution(session.id)?.prNumber).toBe(1352);
    expect(worktrees(repo)).toEqual([]);
    expect(branches(repo)).toEqual([]);
    expect(sh(repo, 'git rev-parse HEAD')).toBe(beforeSha);
  });

  it('joins a provision already running for the execution instead of building a second worktree', async () => {
    const { repo, ws } = await makeGitWorkspace('joins');
    const { execution, session: chatSession } = q.createExecutionWithChat({
      workspaceId: ws.id, harness: 'claude', label: 'Create HELLO.md', worktreePath: null,
      setupStartedAt: new Date().toISOString(),
    });
    const { provisionWorktreeForSession } = await import('./dispatch');
    const args = {
      ws, executionId: execution.id, sessionId: chatSession.id, label: 'Create HELLO.md',
      baseBranchOverride: null, prNumber: null,
    };

    const first = provisionWorktreeForSession(args);
    const second = provisionWorktreeForSession(args);
    expect(second).toBe(first);
    await Promise.all([first, second]);

    const recorded = q.getExecution(execution.id)!;
    expect(recorded.setupError).toBeNull();
    expect(worktrees(repo)).toEqual([recorded.worktreePath]);
    expect(branches(repo)).toEqual([recorded.branchName]);
  });

  it('the first message racing session create leaves one worktree (ensureWorktreeReady joins)', async () => {
    const { repo, ws } = await makeGitWorkspace('races');
    const { execution, session: chatSession } = q.createExecutionWithChat({
      workspaceId: ws.id, harness: 'claude', label: null, worktreePath: null,
      setupStartedAt: new Date().toISOString(),
    });
    const { provisionWorktreeForSession } = await import('./dispatch');
    const { ensureWorktreeReady } = await import('@/lib/runs/dispatch');

    const errors = vi.spyOn(console, 'error');

    // What dispatchExecutionSession fires in the background ...
    const background = provisionWorktreeForSession({
      ws, executionId: execution.id, sessionId: chatSession.id, label: null,
      baseBranchOverride: null, prNumber: null,
    });
    // ... and what the first POST /messages runs before the worktree lands.
    const ready = await ensureWorktreeReady(chatSession.id, q.getExecution(execution.id)!);
    await background;

    expect(ready).toEqual({ ok: true });
    const recorded = q.getExecution(execution.id)!;
    // Unjoined, the loser either leaves a second worktree behind or fails
    // and marks a working execution's setup as failed until the winner lands.
    expect(recorded.setupError).toBeNull();
    expect(errors.mock.calls.flat().join('\n')).not.toContain('worktree provisioning failed');
    errors.mockRestore();
    expect(worktrees(repo)).toEqual([recorded.worktreePath]);
    expect(branches(repo)).toEqual([recorded.branchName]);
  });

  it('two executions starting at once with the same label each get a worktree', async () => {
    const { repo, ws } = await makeGitWorkspace('same-label');
    const make = () => q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'Fix bug', worktreePath: null });
    const [a, b] = [make(), make()];
    const { provisionWorktreeForSession } = await import('./dispatch');
    const argsFor = (x: typeof a) => ({
      ws, executionId: x.execution.id, sessionId: x.session.id, label: 'Fix bug',
      baseBranchOverride: null, prNumber: null,
    });

    // Different executions never share a provision. Both ask for
    // `same-label/fix-bug` at the same moment, so one loses the ref lock
    // inside git and moves on to `-2` instead of failing.
    const [pa, pb] = [provisionWorktreeForSession(argsFor(a)), provisionWorktreeForSession(argsFor(b))];
    expect(pb).not.toBe(pa);
    await Promise.all([pa, pb]);

    const [ra, rb] = [q.getExecution(a.execution.id)!, q.getExecution(b.execution.id)!];
    expect([ra.setupError, rb.setupError]).toEqual([null, null]);
    expect(new Set(worktrees(repo))).toEqual(new Set([ra.worktreePath, rb.worktreePath]));
    expect(new Set(branches(repo))).toEqual(new Set(['same-label/fix-bug', 'same-label/fix-bug-2']));
    // No half-made directory from the losing attempt.
    expect(fs.readdirSync(ws.worktreeRoot!).map((d) => path.join(ws.worktreeRoot!, d)).sort())
      .toEqual([ra.worktreePath, rb.worktreePath].sort());

    // The map entry clears on settle, so a later retry for the same
    // execution runs rather than returning the finished promise.
    const again = provisionWorktreeForSession(argsFor(a));
    expect(again).not.toBe(pa);
    await again;
  });

  it('names an unlabeled branch from the random half of the id, not the timestamp', async () => {
    const { deriveSessionLabelSlug } = await import('@/lib/workspaces');
    // Two UUIDv7s a few ms apart share their first 8 chars.
    const one = '01a0cc1d-2eeb-7d42-9e6e-4c46cba371b8';
    const two = '01a0cc1d-2ef0-7a11-8c3d-9f02e5d4c7a1';
    expect(deriveSessionLabelSlug(null, one)).toBe('session-4c46cb');
    expect(deriveSessionLabelSlug(null, two)).not.toBe(deriveSessionLabelSlug(null, one));
    expect(deriveSessionLabelSlug('Fix the login bug', one)).toBe('fix-the-login-bug');
  });
});

describe('a chat whose worktree is on a drive that is not connected', () => {
  const restoreFolder = async () => (await import('@/lib/workspaces/worktrees-folder')).setWorktreesFolder(null);
  afterEach(restoreFolder);

  /** One agent, and a pretend drive with the worktrees folder on it (or the agent's own Worktree root). */
  async function agentOnDrive(name: string, where: 'settings' | 'agent' = 'settings') {
    const { setWorktreesFolder } = await import('@/lib/workspaces/worktrees-folder');
    const { provisionWorktreeForSession } = await import('./dispatch');
    const drive = path.join(ROOT, `${name}-drive`);
    const folder = path.join(drive, 'worktrees');
    const made = await makeGitWorkspace(name);
    q.updateWorkspace(made.ws.id, { worktreeRoot: where === 'agent' ? folder : null });
    const useDrive = async () => { fs.mkdirSync(folder, { recursive: true }); if (where === 'settings') await setWorktreesFolder(folder); };
    const provision = (chat: { execution: { id: string }; session: { id: string } }) => provisionWorktreeForSession({
      ws: q.getWorkspace(made.ws.id)!, executionId: chat.execution.id, sessionId: chat.session.id, label: 'Fix it', baseBranchOverride: null, prNumber: null,
    });
    /** A chat with a commit and a file that isn't committed. */
    const startChat = async () => {
      const chat = q.createExecutionWithChat({ workspaceId: made.ws.id, harness: 'claude', label: 'Fix it', setupStartedAt: new Date().toISOString() });
      await provision(chat);
      expect(q.getExecution(chat.execution.id)!.setupError).toBeNull();
      const wt = q.getExecution(chat.execution.id)!.worktreePath!;
      fs.writeFileSync(path.join(wt, 'done.txt'), 'committed');
      sh(wt, 'git add -A && git commit -qm done');
      fs.writeFileSync(path.join(wt, 'unsaved.txt'), 'not committed');
      return { ...chat, wt, unsaved: path.join(wt, 'unsaved.txt') };
    };
    return {
      ...made, folder, useDrive, startChat,
      // Joins a provision the reopen started in the background, so a test can wait for it.
      settled: provision,
      unplug: () => fs.renameSync(drive, `${drive}-away`),
      plugIn: () => fs.renameSync(`${drive}-away`, drive),
    };
  }
  const identity = (id: string) => {
    const { worktreePath, branchName, baseSha, status, setupError } = q.getExecution(id)!;
    return { worktreePath, branchName, baseSha, status, setupError };
  };
  const reopen = async (sessionId: string) => (await import('./dispatch')).continueExecutionSession({ sessionId });
  const archive = async (sessionId: string) => (await import('./dispatch')).archiveExecutionSession({ sessionId });
  /** Archived the usual way, so its worktree is removed and its branch isn't. */
  async function archivedChat(agent: Awaited<ReturnType<typeof agentOnDrive>>) {
    const chat = await agent.startChat();
    fs.rmSync(chat.unsaved);
    await archive(chat.session.id);
    expect(fs.existsSync(chat.wt)).toBe(false);
    expect(identity(chat.execution.id).status).toBe('archived');
    return chat;
  }

  it('leaves an open chat pointing at its worktree, with its uncommitted work', async () => {
    const agent = await agentOnDrive('drive-open');
    await agent.useDrive();
    const chat = await agent.startChat();
    const before = identity(chat.execution.id);
    agent.unplug();
    await expect(reopen(chat.session.id)).rejects.toThrow('Connect the drive');
    expect(identity(chat.execution.id)).toEqual(before);

    agent.plugIn();
    expect((await reopen(chat.session.id))?.worktreePath).toBe(chat.wt);
    expect(identity(chat.execution.id)).toEqual(before);
    expect(fs.readFileSync(chat.unsaved, 'utf8')).toBe('not committed');
    expect(worktrees(agent.repo)).toHaveLength(1);
  });

  it('still works in git after another chat is archived meanwhile', async () => {
    const agent = await agentOnDrive('drive-other');
    // From before the worktrees folder was on the drive.
    q.updateWorkspace(agent.ws.id, { worktreeRoot: path.join(ROOT, 'drive-other-here') });
    const other = await agent.startChat();
    fs.rmSync(other.unsaved);
    q.updateWorkspace(agent.ws.id, { worktreeRoot: null });
    await agent.useDrive();
    const chat = await agent.startChat();

    agent.unplug();
    await archive(other.session.id);
    expect(fs.existsSync(other.wt)).toBe(false);
    agent.plugIn();
    expect(sh(chat.wt, 'git status --short --branch')).toBe(`## ${identity(chat.execution.id).branchName}\n?? unsaved.txt`);
  });

  it('archived then, reopens on its worktree once the drive is back, and not before', async () => {
    const agent = await agentOnDrive('drive-late');
    await agent.useDrive();
    const chat = await agent.startChat();
    const before = identity(chat.execution.id);
    agent.unplug();
    await archive(chat.session.id);
    // Even with somewhere else for it to go: its uncommitted work is on the drive.
    q.updateWorkspace(agent.ws.id, { worktreeRoot: path.join(ROOT, 'drive-late-elsewhere') });
    await expect(reopen(chat.session.id)).rejects.toThrow('Connect the drive');
    expect(identity(chat.execution.id)).toEqual({ ...before, status: 'archived' });

    agent.plugIn();
    expect((await reopen(chat.session.id))?.worktreePath).toBe(chat.wt);
    expect(identity(chat.execution.id)).toEqual(before);
    expect(q.getChatSession(chat.session.id)?.status).toBe('active');
    expect(fs.readFileSync(chat.unsaved, 'utf8')).toBe('not committed');
    expect(worktrees(agent.repo)).toEqual([chat.wt]);
    expect(branches(agent.repo)).toEqual([before.branchName]);
  });

  it.each(['settings', 'agent'] as const)('archived before, stays archived until there is somewhere for it (%s)', async (where) => {
    const agent = await agentOnDrive(`drive-archived-${where}`, where);
    await agent.useDrive();
    const chat = await archivedChat(agent);
    const before = identity(chat.execution.id);
    agent.unplug();
    await expect(reopen(chat.session.id)).rejects.toThrow(where === 'settings' ? 'worktrees folder' : 'Connect the drive');
    expect(identity(chat.execution.id)).toEqual(before);

    agent.plugIn();
    await reopen(chat.session.id);
    await agent.settled(chat);
    expect(identity(chat.execution.id)).toMatchObject({ worktreePath: chat.wt, branchName: before.branchName, status: 'active', setupError: null });
    expect(fs.readFileSync(path.join(chat.wt, 'done.txt'), 'utf8')).toBe('committed');
  });

  it.each(['the agent has a root of its own now', 'the worktrees folder changed since'])('archived before, reopens on its own branch when %s', async (how) => {
    const own = how.startsWith('the agent');
    const agent = await agentOnDrive(own ? 'drive-root' : 'drive-moved');
    await agent.useDrive();
    const chat = await archivedChat(agent);
    const { branchName } = identity(chat.execution.id);
    agent.unplug();
    const elsewhere = path.join(ROOT, own ? 'drive-root-elsewhere' : 'drive-moved-elsewhere');
    if (own) q.updateWorkspace(agent.ws.id, { worktreeRoot: elsewhere });
    else {
      // Where it was can't be made here, and nothing says it was a drive.
      fs.writeFileSync(path.dirname(agent.folder), 'in the way');
      await (await import('@/lib/workspaces/worktrees-folder')).setWorktreesFolder(elsewhere);
    }

    await reopen(chat.session.id);
    await agent.settled(chat);
    const now = identity(chat.execution.id);
    expect(now).toMatchObject({ branchName, status: 'active', setupError: null });
    expect(now.worktreePath?.startsWith(elsewhere)).toBe(true);
    expect(fs.readFileSync(path.join(now.worktreePath!, 'done.txt'), 'utf8')).toBe('committed');
    expect(branches(agent.repo)).toEqual([branchName]);
    // Nothing is made where the drive goes.
    if (own) expect(fs.existsSync(path.dirname(agent.folder))).toBe(false);
  });
});

describe('reopening an archived chat', () => {
  async function archived(name: string) {
    const { archiveExecutionSession, provisionWorktreeForSession, continueExecutionSession, retryProvisionWorktree } = await import('./dispatch');
    const made = await makeGitWorkspace(name);
    const chat = q.createExecutionWithChat({ workspaceId: made.ws.id, harness: 'claude', label: 'Fix it', setupStartedAt: new Date().toISOString() });
    const provision = () => provisionWorktreeForSession({ ws: made.ws, executionId: chat.execution.id, sessionId: chat.session.id, label: 'Fix it', baseBranchOverride: null, prNumber: null });
    await provision();
    const { worktreePath, branchName } = q.getExecution(chat.execution.id)!;
    fs.writeFileSync(path.join(worktreePath!, 'done.txt'), 'committed');
    sh(worktreePath!, 'git add -A && git commit -qm done');
    return {
      ...made, id: chat.execution.id, wt: worktreePath!, branch: branchName!,
      archive: () => archiveExecutionSession({ sessionId: chat.session.id }),
      reopen: async () => { await continueExecutionSession({ sessionId: chat.session.id }); await provision(); },
      retry: () => retryProvisionWorktree(chat.session.id),
    };
  }

  it('keeps its branch when it is checked out elsewhere, and reopens on it once it is free', async () => {
    const chat = await archived('branch-in-use');
    await chat.archive();
    sh(chat.repo, `git checkout -q ${chat.branch}`);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await chat.reopen();
    errors.mockRestore();
    const failed = q.getExecution(chat.id)!;
    expect(failed).toMatchObject({ worktreePath: null, branchName: chat.branch });
    expect(failed.setupError).toMatch(/^Ri couldn't reopen this chat on its branch, branch-in-use\/fix-it\. Git says: .*already/);
    expect(branches(chat.repo)).toEqual([chat.branch]);

    sh(chat.repo, 'git checkout -q main');
    await chat.retry();
    expect(q.getExecution(chat.id)).toMatchObject({ worktreePath: chat.wt, branchName: chat.branch, setupError: null });
    expect(fs.readFileSync(path.join(chat.wt, 'done.txt'), 'utf8')).toBe('committed');
  });

  it('reopens on its branch when its worktree was deleted by hand', async () => {
    const chat = await archived('deleted-by-hand');
    fs.rmSync(chat.wt, { recursive: true });
    await chat.archive();
    await chat.reopen();
    expect(q.getExecution(chat.id)).toMatchObject({ worktreePath: chat.wt, branchName: chat.branch, setupError: null });
    expect(fs.readFileSync(path.join(chat.wt, 'done.txt'), 'utf8')).toBe('committed');
  });

  it('starts over when its branch was deleted', async () => {
    const chat = await archived('branch-gone');
    await chat.archive();
    sh(chat.repo, `git branch -qD ${chat.branch}`);
    await chat.reopen();
    expect(q.getExecution(chat.id)).toMatchObject({ worktreePath: chat.wt, setupError: null });
    expect(fs.existsSync(path.join(chat.wt, 'done.txt'))).toBe(false);
  });
});

describe('archiving a chat whose setup script is still running', () => {
  // A chat reopened and archived seconds later, while `yarn install` ran, kept
  // its folder, lost its git record, and refused every archive after that.
  it('stops the script, removes the worktree and archives', async () => {
    const { archiveExecutionSession, provisionWorktreeForSession, continueExecutionSession } = await import('./dispatch');
    const { repo, ws: made } = await makeGitWorkspace('mid-setup');
    fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), 'node_modules\n');
    const install = 'i=0; while [ $i -lt 5000 ]; do mkdir -p node_modules/p$((i % 40)) && echo x > node_modules/p$((i % 40))/$i; i=$((i + 1)); done';
    const ws = q.updateWorkspace(made.id, { setupCommand: install })!;
    const chat = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'Fix it', setupStartedAt: new Date().toISOString() });
    const provision = () => provisionWorktreeForSession({ ws, executionId: chat.execution.id, sessionId: chat.session.id, label: 'Fix it', baseBranchOverride: null, prNumber: null });
    const installing = async () => {
      const { worktreePath } = q.getExecution(chat.execution.id)!;
      await vi.waitFor(() => expect(fs.existsSync(path.join(worktreePath!, 'node_modules', 'p39'))).toBe(true), { timeout: 5_000 });
      return worktreePath!;
    };

    await provision();
    const first = await installing();
    expect((await archiveExecutionSession({ sessionId: chat.session.id }))?.status).toBe('archived');
    expect(fs.existsSync(first)).toBe(false);
    expect(worktrees(repo)).toEqual([]);

    // Reopened and archived again before setup is done: the order it happened in.
    await continueExecutionSession({ sessionId: chat.session.id });
    await provision();
    const again = await installing();
    expect(again).toBe(first);
    expect((await archiveExecutionSession({ sessionId: chat.session.id }))?.status).toBe('archived');
    await vi.waitFor(() => expect(q.getExecution(chat.execution.id)?.setupScriptError).toMatch(/^Setup was stopped because this chat was being archived/));
    expect(fs.existsSync(first)).toBe(false);
    expect(worktrees(repo)).toEqual([]);
    expect(branches(repo)).toEqual([q.getExecution(chat.execution.id)!.branchName]);
  });

  it('waits for files still being copied in, and never starts setup after them', async () => {
    const { archiveExecutionSession, provisionWorktreeForSession } = await import('./dispatch');
    const { repo, ws: made } = await makeGitWorkspace('mid-copy');
    fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), '.env\n');
    fs.writeFileSync(path.join(repo, '.env'), 'KEY=1\n');
    const marker = path.join(ROOT, 'setup-ran');
    const ws = q.updateWorkspace(made.id, { filesToCopy: ['.env'], setupCommand: `touch ${JSON.stringify(marker)}` })!;
    const chat = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'Fix it', setupStartedAt: new Date().toISOString() });
    const gate = Promise.withResolvers<void>();
    copy.held = gate.promise;
    try {
      await provisionWorktreeForSession({ ws, executionId: chat.execution.id, sessionId: chat.session.id, label: 'Fix it', baseBranchOverride: null, prNumber: null });
      const { worktreePath } = q.getExecution(chat.execution.id)!;
      const archived = archiveExecutionSession({ sessionId: chat.session.id });
      setTimeout(gate.resolve, 1_000);
      expect((await archived)?.status).toBe('archived');
      await vi.waitFor(() => expect(q.getExecution(chat.execution.id)?.setupScriptError).toMatch(/^Setup was stopped/));
      expect(fs.existsSync(worktreePath!)).toBe(false);
      expect(fs.existsSync(marker)).toBe(false);
    } finally {
      gate.resolve();
      copy.held = null;
    }
  });
});

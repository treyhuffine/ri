/**
 * Chats that ran in worktrees of one repository come in as one project, in
 * one agent, and each stays in the folder it ran in: Claude Code finds a
 * session by that folder, so moving the chat would end its conversation.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const IN_REPO = '33333333-3333-4333-8333-333333333331';
const IN_FIRST = '33333333-3333-4333-8333-333333333332';
const IN_SECOND = '33333333-3333-4333-8333-333333333333';

describe('importing chats from worktrees', () => {
  // Real git, a real scan and a real home, as in the sibling import tests.
  vi.setConfig({ testTimeout: 30_000 });

  let root: string;
  let repo: string;
  let first: string;
  let second: string;
  const savedEnv: Record<string, string | undefined> = {};

  function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, encoding: 'utf8' });
  }

  function transcript(id: string, cwd: string, day: number): void {
    const file = path.join(root, 'claude', 'projects', `-${path.basename(cwd)}`, `${id}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const at = (second: number) => `2026-03-0${day}T10:00:0${second}.000Z`;
    fs.writeFileSync(file, [
      { type: 'user', uuid: `${id}-u`, sessionId: id, cwd, gitBranch: path.basename(cwd), timestamp: at(0), isSidechain: false, message: { role: 'user', content: `Work in ${path.basename(cwd)}` } },
      { type: 'assistant', uuid: `${id}-a`, sessionId: id, cwd, timestamp: at(1), message: { id: `msg_${id}`, role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } },
    ].map((record) => JSON.stringify(record)).join('\n') + '\n');
    // A chat was last used when its file last changed.
    fs.utimesSync(file, new Date(at(1)), new Date(at(1)));
  }

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-import-worktrees-')));
    repo = path.join(root, 'shop');
    first = path.join(root, 'worktrees', 'fix-login');
    second = path.join(root, 'worktrees', 'new-cart');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'readme.md'), 'Shop\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'start');
    git(repo, 'worktree', 'add', '-q', first);
    git(repo, 'worktree', 'add', '-q', second);
    transcript(IN_REPO, repo, 1);
    transcript(IN_FIRST, first, 2);
    transcript(IN_SECOND, second, 3);
    const env = {
      CLAUDE_CONFIG_DIR: path.join(root, 'claude'),
      CODEX_HOME: path.join(root, 'codex'),
      RI_ROOT: path.join(root, 'ri-root'),
      RI_DB_PATH: path.join(root, 'ri.db'),
      RI_MIRROR_DISABLED: '1',
    };
    for (const [key, value] of Object.entries(env)) {
      savedEnv[key] = process.env[key];
      process.env[key] = value;
    }
    vi.resetModules();
  });

  afterEach(async () => {
    (await import('@/lib/db')).resetDb();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
    vi.resetModules();
  });

  async function scan() {
    const importer = await import('./external-agents');
    return (await importer.discoverExternalAgentSessions()).projects.filter((project) => project.cwd.startsWith(root));
  }

  /** Import every chat found here, and return each one's id by its Claude session. */
  async function importAll(): Promise<Record<string, string>> {
    const importer = await import('./external-agents');
    const sessions = (await scan()).flatMap((project) => project.sessions);
    const result = await importer.importExternalAgentSessions(sessions.map((session) => session.key));
    expect(result.failures).toEqual([]);
    return Object.fromEntries(sessions.map((session) => [
      session.externalSessionId,
      result.sessions.find((imported) => imported.key === session.key)!.chatSessionId,
    ]));
  }

  it('lists the repository once, with every chat', async () => {
    const projects = await scan();
    expect(projects.map((project) => [project.name, project.cwd, project.sessions.length])).toEqual([['shop', repo, 3]]);
    // Each still says where it ran.
    expect(projects[0]!.sessions.map((session) => session.cwd)).toEqual([second, first, repo]);
  });

  it('brings them into one agent, each in the folder it ran in, and continues there', async () => {
    const chats = await importAll();
    const q = await import('@/lib/db/queries');
    expect(q.listWorkspaces({ status: 'active' }).map((agent) => [agent.name, agent.cwd, agent.isGit])).toEqual([['shop', repo, true]]);
    const session = q.getChatSessionWithExecution(chats[IN_FIRST]!)!;
    expect(session.worktreePath).toBe(first);
    expect(q.getChatSessionWithExecution(chats[IN_REPO]!)!.worktreePath).toBe(repo);

    const importer = await import('./external-agents');
    expect(importer.takeOverImportedSession(chats[IN_FIRST]!)).toEqual({ externalSessionId: IN_FIRST, cwd: first });
    expect(q.getChatSessionWithExecution(chats[IN_FIRST]!)!.worktreePath).toBe(first);
  });

  it("shows what changed in a worktree Ri didn't make", async () => {
    const chats = await importAll();
    fs.writeFileSync(path.join(first, 'login.md'), 'Fixed\n');
    git(first, 'add', '.');
    git(first, 'commit', '-q', '-m', 'fix the login');
    fs.writeFileSync(path.join(first, 'readme.md'), 'Shop, with a login\n');
    const q = await import('@/lib/db/queries');
    const session = q.getChatSessionWithExecution(chats[IN_FIRST]!)!;
    const { openWorktreeHandle } = await import('@/lib/workspaces');
    const handle = await openWorktreeHandle(session, q.getWorkspace(session.workspaceId!)!);
    expect(handle?.kind).toBe('git');
    if (handle?.kind !== 'git') return;
    expect(handle.git.base).toBe('main');
    expect((await handle.git.status()).modified).toEqual(['readme.md']);
    expect(handle.git.baseSha).toBe(git(repo, 'rev-parse', 'main').trim());
  });

  it("leaves the person's worktree on disk when its chat is archived", async () => {
    const chats = await importAll();
    const { archiveExecutionSession } = await import('@/lib/sessions/dispatch');
    await archiveExecutionSession({ sessionId: chats[IN_FIRST]!, force: true });
    const q = await import('@/lib/db/queries');
    expect(q.getChatSession(chats[IN_FIRST]!)?.status).toBe('archived');
    expect(fs.existsSync(path.join(first, 'readme.md'))).toBe(true);
  });

  // The new tab isn't an import itself, but it works in the same folder.
  it("leaves it there when it's archived from another tab beside that chat", async () => {
    const chats = await importAll();
    const q = await import('@/lib/db/queries');
    const { executionId } = q.getChatSession(chats[IN_FIRST]!)!;
    const beside = q.createExecutionChat({ executionId: executionId!, harness: 'claude', model: 'opus' })!;
    expect(q.getChatSessionWithExecution(beside.id)).toMatchObject({ surfaceKind: null, worktreePath: first });
    const { archiveExecutionSession } = await import('@/lib/sessions/dispatch');
    await archiveExecutionSession({ sessionId: beside.id });
    expect(q.getExecution(executionId!)?.status).toBe('archived');
    expect(fs.existsSync(path.join(first, 'readme.md'))).toBe(true);
    expect(git(repo, 'worktree', 'list')).toContain(path.basename(first));
  });

  it("doesn't pretend to continue a chat whose worktree is gone", async () => {
    const chats = await importAll();
    git(repo, 'worktree', 'remove', '--force', first);
    const importer = await import('./external-agents');
    expect(() => importer.takeOverImportedSession(chats[IN_FIRST]!)).toThrow(/folder this chat ran in is gone/);
    const q = await import('@/lib/db/queries');
    expect(q.getChatSession(chats[IN_FIRST]!)?.externalSessionId).toBeNull();
  });

  it('keeps an agent someone already set up in a worktree', async () => {
    const q = await import('@/lib/db/queries');
    const { getDb } = await import('@/lib/db');
    getDb();
    const agent = q.createWorkspace({ name: 'Login', cwd: first, emoji: null, attachments: [], isGit: true, baseBranch: 'main', remoteName: 'origin', worktreeRoot: null, areaId: null, status: 'active', archivedAt: null });
    expect((await scan()).map((project) => [project.cwd, project.sessions.length])).toEqual([[repo, 2], [first, 1]]);
    const chats = await importAll();
    expect(q.getChatSession(chats[IN_FIRST]!)?.workspaceId).toBe(agent.id);
    expect(q.getChatSession(chats[IN_SECOND]!)?.workspaceId).not.toBe(agent.id);
  });
});

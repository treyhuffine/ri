/**
 * Which folders a worker opens for chats it didn't prepare itself
 * (docs/multi-device-spec.md, item 2). The home says where each chat's folder
 * is, and the worker takes its word only for the agent's own folder and
 * folders in the same repository. And whatever the home says, archiving a
 * chat removes only a worktree this worker made.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkerCommand } from '@/lib/workers/protocol';
import { _resetAgentFolders, chatFolderHere, setAgentFolders } from './agent-folder';
import { CommandJournal } from './command-journal';

let dir: string;
let project: string;
let worktree: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' }).toString().trim();

function repository(name: string): string {
  const folder = path.join(dir, name);
  fs.mkdirSync(path.join(folder, 'packages', 'app'), { recursive: true });
  git(folder, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(folder, 'packages', 'app', 'index.ts'), 'export {};\n');
  git(folder, 'add', '.');
  git(folder, 'commit', '-qm', 'first');
  return folder;
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-agent-folder-')));
  project = repository('project');
  worktree = path.join(dir, 'worktree');
  git(project, 'worktree', 'add', '-q', '-b', 'fix', worktree);
});

afterEach(() => {
  _resetAgentFolders();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** What the worker opens for a chat the home records in `folder`. */
function opens(folder: string, source = project): string | null {
  setAgentFolders('home-1', [{ agentId: 'agent', sourcePath: source, chats: [{ executionId: 'chat', path: folder }] }]);
  return chatFolderHere('home-1', 'chat');
}

describe('a folder the home records for a chat', () => {
  it("opens when it's the agent's own, or in the same repository", () => {
    expect(opens(project)).toBe(project);
    expect(opens(worktree)).toBe(worktree);
    expect(opens(path.join(project, 'packages', 'app'))).toBe(path.join(project, 'packages', 'app'));
    // The agent's own folder can be the worktree.
    expect(opens(project, worktree)).toBe(project);
  });

  it('is refused anywhere else, and where nothing is', () => {
    const other = repository('someone-elses');
    const plain = path.join(dir, 'documents');
    fs.mkdirSync(plain);
    const sneaky = path.join(project, 'link-out');
    fs.symlinkSync(plain, sneaky);
    for (const folder of [other, plain, dir, os.homedir(), sneaky, path.join(worktree, '..', 'documents'), path.join(dir, 'gone')]) {
      expect(opens(folder), folder).toBeNull();
    }
  });

  it("is only the agent's own for an agent without Git", () => {
    const notes = path.join(dir, 'notes');
    fs.mkdirSync(path.join(notes, 'drafts'), { recursive: true });
    expect(opens(notes, notes)).toBe(notes);
    expect(opens(path.join(notes, 'drafts'), notes)).toBeNull();
    expect(opens(dir, notes)).toBeNull();
  });

  it("goes by the agent's name for its own folder when the two paths differ, so nothing takes it for a worktree", () => {
    const alias = path.join(dir, 'alias');
    fs.symlinkSync(project, alias);
    expect(opens(alias)).toBe(project);
    expect(opens(project, alias)).toBe(alias);
  });

  it('opens once a folder that was away is back, and never for another home', () => {
    fs.renameSync(worktree, `${worktree}-away`);
    expect(opens(worktree)).toBeNull();
    fs.renameSync(`${worktree}-away`, worktree);
    expect(opens(worktree)).toBe(worktree);
    expect(chatFolderHere('home-2', 'chat')).toBeNull();
  });
});

describe('archiving a chat on this device', () => {
  const target = { homeUrl: 'http://home', homeId: 'home-1', homeName: 'Home', deviceName: 'Laptop', workerKey: 'k' };
  const command = (seq: number, kind: WorkerCommand['kind'], payload: unknown): WorkerCommand => ({
    id: `cmd-${seq}`, seq, kind, target: { executionId: 'chat', chatSessionId: 'chat-1', generation: 1 }, actor: { source: 'human' }, issuedAt: new Date().toISOString(), payload,
  });

  /** Archive the chat with `force`, as after the person said its uncommitted work can go. */
  async function archive(prepared?: { worktreePath: string; isolated: boolean }) {
    const { executionHandlers } = await import('./handlers');
    const journal = new CommandJournal('home-1', path.join(dir, 'commands.jsonl'));
    if (prepared) {
      const prepare = command(1, 'prepare', {});
      journal.received(prepare);
      journal.note(prepare.id, { branchName: 'fix', baseSha: null, warning: null, ...prepared });
    }
    const remove = command(2, 'git', { op: 'archive_worktree', force: true, teardownCommand: null, workspaceId: 'agent' });
    journal.received(remove);
    return executionHandlers({ journal }).git!.run(remove, { target, markStarted: () => journal.started(remove.id) });
  }

  it("removes nothing the home only told it about: a worktree, a folder in the project, or the agent's own", async () => {
    const inside = path.join(project, 'packages', 'app');
    const alias = path.join(dir, 'alias');
    fs.symlinkSync(project, alias);
    for (const folder of [worktree, inside, project, alias]) {
      expect(opens(folder)).not.toBeNull();
      expect(await archive(), folder).toEqual({ state: 'delivered', result: { removed: false } });
    }
    expect(fs.existsSync(path.join(worktree, 'packages', 'app', 'index.ts'))).toBe(true);
    expect(fs.existsSync(path.join(inside, 'index.ts'))).toBe(true);
  });

  it("leaves the folder an agent without Git worked in, once that agent's folder is somewhere else", async () => {
    const [before, now] = ['notes-before', 'notes-now'].map((name) => path.join(dir, name)) as [string, string];
    for (const folder of [before, now]) fs.mkdirSync(folder);
    fs.writeFileSync(path.join(before, 'todo.md'), 'mine\n');
    setAgentFolders('home-1', [{ agentId: 'agent', sourcePath: now }]);
    expect(await archive({ worktreePath: before, isolated: false })).toEqual({ state: 'delivered', result: { removed: false } });
    expect(fs.readFileSync(path.join(before, 'todo.md'), 'utf8')).toBe('mine\n');
  });

  it('removes the worktree it made', async () => {
    setAgentFolders('home-1', [{ agentId: 'agent', sourcePath: project }]);
    expect(await archive({ worktreePath: worktree, isolated: true })).toEqual({ state: 'delivered', result: { removed: true } });
    expect(fs.existsSync(worktree)).toBe(false);
  });
});

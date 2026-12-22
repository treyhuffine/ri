/**
 * Recovering a computer filed under two entries, end to end with its real
 * worker (docs/multi-device-spec.md, item 2). A laptop's earlier Ri was
 * imported here, which filed its agents and chats under one entry. The laptop
 * then connected as a new computer, whose worker has no record of those
 * chats. After "Same computer as…", each chat works where it always was:
 * messages, files, changes, terminals and Git. And since the worker didn't
 * make those folders, archiving a chat never removes one.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { startHomeServer, type HomeServer } from '@/test/fixtures/home-server';
import { startWorkerProcess, type WorkerProcess } from '@/test/fixtures/worker-process';
import { WORKER_PROTOCOL } from '@/lib/workers/protocol';

let laptop: TestHome;
let home: TestHome;
let server: HomeServer;
let worker: WorkerProcess | null = null;
let outside: string;
let project: string;
let remote: string;
let worktree: string;
/** Chats from the laptop's earlier Ri, by where they ran. */
let inWorktree: string;
let inFolder: string;
let archivedInFolder: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } }).toString().trim();

/** Run with this process's paths pointed at the laptop's own Ri. */
async function asLaptop<T>(fn: () => T | Promise<T>): Promise<T> {
  const theirs = { RI_ROOT: laptop.root, RI_DB_PATH: laptop.dbPath, RI_CONFIG_DIR: laptop.configDir, RI_WORK_DIR: laptop.workDir };
  const saved = Object.keys(theirs).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, theirs);
  try {
    return await fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

beforeEach(async () => {
  process.env.RI_MIRROR_DISABLED = '1';
  // The laptop's own Ri, from before it joined: an agent, and its chats.
  laptop = await createTestHome({ prefix: 'ri-fold-worker-laptop-' });
  outside = `${laptop.root}-code`;
  project = path.join(outside, 'demo');
  remote = path.join(outside, 'demo.git');
  fs.mkdirSync(project, { recursive: true });
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'config', 'user.email', 'test@example.com');
  git(project, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(project, 'README.md'), '# demo\n');
  git(project, 'add', '.');
  git(project, 'commit', '-q', '-m', 'first');
  git(project, 'clone', '-q', '--bare', project, remote);
  git(project, 'remote', 'add', 'origin', remote);
  git(project, 'fetch', '-q', 'origin');
  {
    const q = await import('@/lib/db/queries');
    const { createWorktreeForSession } = await import('@/lib/workspaces');
    const agent = q.createWorkspace({ name: 'Demo', cwd: project, isGit: true, baseBranch: 'main', filesToCopy: [], collapsed: false, skipLiveConfirm: false, browserEnabled: false });
    const made = await createWorktreeForSession({ ws: agent, sessionId: 'laptop-chat', sessionLabel: 'Fix it' });
    worktree = made.path;
    fs.writeFileSync(path.join(worktree, 'unsaved.ts'), 'work in progress\n');
    const baseSha = git(project, 'rev-parse', 'HEAD');
    const chat = (label: string, worktreePath: string, branchName: string) =>
      q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label, worktreePath, branchName, baseSha });
    inWorktree = chat('In a worktree', worktree, made.branch).session.id;
    inFolder = chat("In the agent's folder", project, 'main').session.id;
    const done = chat("Archived, in the agent's folder", project, 'main');
    q.archiveExecution(done.execution.id);
    archivedInFolder = done.session.id;
    (await import('@/lib/db')).resetDb();
  }

  home = await createTestHome({ prefix: 'ri-fold-worker-home-' });
  const identity = await import('@/lib/home/identity');
  identity.resetHomeIdentityCache();
  identity.ensureHomeIdentity();
  server = await startHomeServer();
}, 60_000);

afterEach(async () => {
  await worker?.stop();
  worker = null;
  (await import('@/lib/workers/hub'))._resetWorkerHub();
  (await import('@/lib/executor/remote-live'))._resetRemoteLive();
  (await import('@/lib/terminal/remote'))._resetRemoteTerminals();
  await server.close();
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
  await home.cleanup();
  await laptop.cleanup();
  fs.rmSync(outside, { recursive: true, force: true });
  delete process.env.RI_MIRROR_DISABLED;
});

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for ${what}.\n${worker?.output() ?? ''}`);
}

/** Send a message, and wait for the laptop to answer it from `folder`. */
async function answersFrom(chatId: string, folder: string): Promise<void> {
  const q = await import('@/lib/db/queries');
  const { dispatch } = await import('@/lib/executor/adapter');
  const message = q.insertChatEvent({ sessionId: chatId, role: 'user', source: 'user', content: 'INSTRUCTIONS' })!;
  await dispatch(chatId, 'INSTRUCTIONS', { sourceEventId: message.id });
  await until(() => q.listChatEvents(chatId).some((e) => e.source === 'agent' && (e.content ?? '').includes(folder)), `an answer from ${folder}`);
}

it("works in every chat where it always was once the laptop's two entries are one, and archiving never removes its folder", async () => {
  const q = await import('@/lib/db/queries');

  // 1. Its earlier Ri is imported, filed under an entry nothing signs in as, and retires.
  const { applyHomeImport } = await import('@/lib/home/import-records');
  const { retireHome } = await import('@/lib/home/retire');
  const imported = applyHomeImport({ sourceRoot: laptop.root, deviceName: 'Laptop, imported' }).device.id!;
  await asLaptop(() => retireHome({ successor: 'the home' }));

  // 2. The laptop connects as a new computer, with a worker that has never seen those chats.
  const paired = q.pairDevice({ name: 'Laptop', kind: 'computer' });
  const laptopId = paired.device.id;
  const grant = q.createDeviceGrant({ kind: 'enroll', deviceId: laptopId, createdByApiKeyId: paired.key.id });
  const enrolled = await fetch(`${server.url}/api/workers/enroll`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: grant.secret, name: 'laptop', protocol: WORKER_PROTOCOL, version: 'test' }),
  }).then((r) => r.json() as Promise<{ workerKey: string; deviceId: string }>);
  expect(enrolled.deviceId).toBe(laptopId);
  const { isDeviceConnected } = await import('@/lib/workers/hub');
  const connect = async () => {
    worker = await startWorkerProcess({ homeUrl: server.url, homeId: q.getHome()!.id, workerKey: enrolled.workerKey, root: laptop.root });
    await until(() => isDeviceConnected(laptopId) && (q.getDevice(laptopId)?.harnesses?.length ?? 0) > 0, "the laptop's report");
  };
  await connect();
  expect(q.listWorkspaceSetups({ deviceId: laptopId })).toHaveLength(0);

  // 3. Same computer as… while it's connected.
  const { foldDevice } = await import('./fold');
  expect(foldDevice(imported, laptopId)).toMatchObject({ agents: 1, chats: 3 });
  const agentId = q.getChatSession(inWorktree)!.workspaceId!;
  await until(() => q.getWorkspaceSetup(agentId, laptopId)?.found === true, 'the laptop finding its folder');

  // 4. Files, changes and a terminal open before any message has been sent there.
  const { readAnswerOnOwner } = await import('@/lib/executor/owner-files');
  const { createTerminalResult, terminalInputResult, deleteTerminalResult } = await import('@/lib/terminal/operations');
  const { sessionTerminalPlace } = await import('@/lib/terminal/place');
  for (const [chatId, folder] of [[inWorktree, worktree], [inFolder, project]] as const) {
    expect(await readAnswerOnOwner(chatId, { kind: 'file', path: 'README.md', base: false })).toMatchObject({ status: 200, body: { content: '# demo\n' } });
    const tree = await readAnswerOnOwner(chatId, { kind: 'tree' });
    expect(tree?.status).toBe(200);
    expect(JSON.stringify(tree?.body).includes('unsaved.ts')).toBe(chatId === inWorktree);
    expect((await readAnswerOnOwner(chatId, { kind: 'status' }))?.status).toBe(200);
    expect((await readAnswerOnOwner(chatId, { kind: 'diff', file: null }))?.status).toBe(200);

    const place = sessionTerminalPlace(chatId);
    const opened = await createTerminalResult({}, place, 'test');
    if (!opened.ok) throw new Error(JSON.stringify(opened));
    const terminalId = (opened.data as { id: string }).id;
    await terminalInputResult({ data: 'touch opened-here\n' }, place, terminalId);
    await until(() => fs.existsSync(path.join(folder, 'opened-here')), `the terminal in ${folder}`);
    await deleteTerminalResult(place, terminalId);
    fs.rmSync(path.join(folder, 'opened-here'));
  }

  // 5. Messages run in the folder each chat was in. Nothing is made for them.
  await answersFrom(inWorktree, worktree);
  await answersFrom(inFolder, project);

  // 6. Git, on the chat's own branch.
  git(worktree, 'add', '.');
  git(worktree, 'commit', '-q', '-m', 'finished on the laptop');
  const { gitOnOwner } = await import('@/lib/executor/owner-git');
  expect(await gitOnOwner(inWorktree, { op: 'push', workspaceId: agentId }, { timeoutMs: 20_000, what: 'Pushing' })).toEqual({ ok: true, result: { pushed: true } });
  const branch = git(worktree, 'branch', '--show-current');
  expect(git(remote, 'rev-parse', branch)).toBe(git(worktree, 'rev-parse', 'HEAD'));

  // 7. Archiving leaves both folders: this worker didn't make them.
  const { archiveExecutionSession, continueExecutionSession } = await import('@/lib/sessions/dispatch');
  for (const chatId of [inWorktree, inFolder]) {
    await archiveExecutionSession({ sessionId: chatId, force: true });
    expect(q.getChatSession(chatId)?.status).toBe('archived');
  }
  expect(fs.readFileSync(path.join(worktree, 'unsaved.ts'), 'utf8')).toBe('work in progress\n');
  expect(fs.existsSync(path.join(project, 'README.md'))).toBe(true);

  // 8. Reopened while the laptop is away, each is back where it ran once it
  // returns, the one archived long ago included.
  const before = git(project, 'worktree', 'list');
  const reopened = [[archivedInFolder, project], [inWorktree, worktree]] as const;
  await worker!.stop();
  await until(() => !isDeviceConnected(laptopId), 'the laptop leaving');
  for (const [chatId] of reopened) await continueExecutionSession({ sessionId: chatId });
  await connect();
  for (const [chatId, folder] of reopened) {
    const executionId = q.getChatSession(chatId)!.executionId!;
    await until(() => q.getOpenPlacement(executionId)?.worktreePath === folder, `the chat reopening in ${folder}`);
    await answersFrom(chatId, folder);
  }
  expect(git(project, 'worktree', 'list')).toBe(before);
}, 120_000);

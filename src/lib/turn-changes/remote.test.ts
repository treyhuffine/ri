/**
 * The same on a connected computer: its worker, in a process of its own,
 * takes the pictures and puts the files back in the worktree it prepared.
 * The home never looks for that folder on its own disk.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { startHomeServer, type HomeServer } from '@/test/fixtures/home-server';
import { setUpAgentOn } from '@/test/fixtures/setups';
import { startWorkerProcess, type WorkerProcess } from '@/test/fixtures/worker-process';
import { WORKER_PROTOCOL } from '@/lib/workers/protocol';

/** Answers the laptop sent that never arrived. */
const lost = vi.hoisted(() => ({ on: false, count: 0 }));
vi.mock('@/lib/workers/hub', async (load) => {
  const hub = await load<typeof import('@/lib/workers/hub')>();
  return {
    ...hub,
    requestWorker: async (...args: Parameters<typeof hub.requestWorker>) => {
      const answer = await hub.requestWorker(...args);
      if (!lost.on || (args[2] as { op?: { op?: string } }).op?.op !== 'apply') return answer;
      lost.count++;
      return new Promise(() => {});
    },
  };
});

let home: TestHome;
let server: HomeServer;
let worker: WorkerProcess | null = null;
let homeId: string;
let workerKey: string;
let laptopRoot: string;
let deviceId: string;
let workspaceId: string;
let q: typeof import('@/lib/db/queries');

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-turn-changes-remote-' });
  laptopRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-turn-changes-laptop-')));
  const identity = await import('@/lib/home/identity');
  identity.resetHomeIdentityCache();
  homeId = identity.ensureHomeIdentity().home.id;
  q = await import('@/lib/db/queries');
  const laptop = q.pairDevice({ name: 'Laptop', kind: 'computer' });
  deviceId = q.registerDeviceForApiKey({ apiKeyId: laptop.key.id, name: 'Laptop', platform: 'darwin' }).device.id;
  server = await startHomeServer();
  workspaceId = q.createWorkspace({ name: 'Demo', cwd: path.join(home.root, 'not-here'), isGit: true, baseBranch: 'main', filesToCopy: [], collapsed: false, skipLiveConfirm: false, browserEnabled: false }).id;
  const repo = path.join(laptopRoot, 'projects', 'demo');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), '# demo\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'first');
  await setUpAgentOn(workspaceId, deviceId, repo);
  const grant = await fetch(`${server.url}/api/workers/grants`, {
    method: 'POST', headers: { authorization: `Bearer ${laptop.token.plaintext}`, 'content-type': 'application/json' }, body: '{}',
  }).then((r) => r.json() as Promise<{ code: string }>);
  ({ workerKey } = await fetch(`${server.url}/api/workers/enroll`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: grant.code, name: 'laptop', protocol: WORKER_PROTOCOL, version: 'test' }),
  }).then((r) => r.json() as Promise<{ workerKey: string }>));
  await connect();
}, 60_000);

afterEach(async () => {
  await worker?.stop();
  worker = null;
  (await import('@/lib/workers/hub'))._resetWorkerHub();
  (await import('@/lib/executor/remote-live'))._resetRemoteLive();
  await server.close();
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
  await home.cleanup();
  fs.rmSync(laptopRoot, { recursive: true, force: true });
});

async function connect(): Promise<void> {
  worker = await startWorkerProcess({ homeUrl: server.url, homeId, workerKey, root: laptopRoot });
  await until(() => (q.getDevice(deviceId)?.harnesses?.length ?? 0) > 0, "the laptop's harness report");
}

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${what}.\n${worker?.output() ?? ''}`);
}

it('shows and restores what a turn on the laptop changed there, and says when the laptop is away', async () => {
  const { dispatchExecutionSession } = await import('@/lib/sessions/dispatch');
  const { dispatch } = await import('@/lib/executor/adapter');
  const service = await import('./service');
  const chat = await dispatchExecutionSession({ workspaceId, deviceId, label: 'There', harness: 'claude' });
  await until(() => !!q.getOpenPlacement(chat.executionId!)?.worktreePath, 'the worktree');
  const worktree = q.getOpenPlacement(chat.executionId!)!.worktreePath!;
  const say = async (message: string) => {
    const event = q.insertChatEvent({ sessionId: chat.id, role: 'user', source: 'user', content: message })!;
    await dispatch(chat.id, message, { sourceEventId: event.id, actor: { source: 'human' } });
    const mine = async () => (await import('./queries')).latestTurnChanges(chat.id, 5).find((row) => row.report.turns.some((turn) => turn.sourceEventId === event.id));
    await until(async () => (await mine())?.report.state === 'closed', 'the turn to settle');
    return (await mine())!;
  };
  const row = await say('SHELL echo changed > README.md; echo new > made.txt');
  expect(row).toMatchObject({ deviceId, executionId: chat.executionId });
  const [folder] = service.listTurnChanges(chat.id, 10).turns[0]!.folders;
  expect(folder).toMatchObject({ missing: null, changes: { files: 2 } });
  expect((await service.turnFiles(chat.id, row.id, folder!.unit)).files.map((file) => file.path).sort()).toEqual(['README.md', 'made.txt']);

  const aim = { turnId: row.id };
  const preview = await service.previewRestore(chat.id, aim);
  expect(preview).toMatchObject({ plan: { status: 'ready' }, blockers: [], conversation: { supported: false } });
  const input = { sessionId: chat.id, requestId: preview.requestId, aim, planHash: preview.plan.hash, acceptPartial: false, files: true, conversation: false };
  expect(await service.restore(input)).toMatchObject({ ok: true, files: { state: 'done', fileCount: 2 } });
  expect(fs.readFileSync(path.join(worktree, 'README.md'), 'utf8')).toBe('# demo\n');
  expect(fs.existsSync(path.join(worktree, 'made.txt'))).toBe(false);
  expect(fs.existsSync(path.join(home.root, '.work', 'turn-snapshots', 'home', 'stores'))).toBe(false);

  // The laptop undoes that, and its answer never arrives, so it's asked how it went.
  service._watch.everyMs = 200;
  lost.on = true;
  const undo = await service.previewRestore(chat.id, { undoes: preview.requestId });
  expect(await service.restore({ ...input, requestId: undo.requestId, aim: { undoes: preview.requestId }, planHash: undo.plan.hash })).toMatchObject({ ok: true, files: { state: 'done', fileCount: 2 } });
  expect(lost.count).toBe(1);
  lost.on = false;
  expect(fs.readFileSync(path.join(worktree, 'README.md'), 'utf8')).toBe('changed\n');

  await worker!.stop();
  worker = null;
  await until(async () => !(await import('@/lib/workers/hub')).isDeviceConnected(deviceId), 'the laptop to go');
  await expect(service.previewRestore(chat.id, aim)).rejects.toThrow('Laptop is not connected right now');
  // What it reported is still here. Reading a file's lines needs the laptop.
  expect(service.listTurnChanges(chat.id, 10).turns[0]!.folders[0]!.changes!.files).toBe(2);
  await expect(service.turnFiles(chat.id, row.id, folder!.unit)).rejects.toThrow('not connected');
}, 90_000);

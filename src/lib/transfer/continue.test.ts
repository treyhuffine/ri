/**
 * Continue here, end to end (docs/homes-spec.md §8.2 and §8.3, P4.2 to
 * P4.4): a real worker process for the laptop, real Git (a bare remote, and
 * a clone for each device), the fake harness on both sides. Work moves from
 * the home to the laptop with its tracked changes and the untracked file the
 * person chose, and back. The source is stopped first, the checkpoint is
 * pushed without force, the destination runs its setup and starts a fresh
 * session from the handoff, "Continued on Laptop" is recorded once, and a
 * message sent during the move is held and delivered once, there.
 *
 * And the controls that follow the work (P4.5): push, bringing in the base
 * branch, commit, the pull request, archive and reopen happen on the
 * device that has it, and wait while it moves.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { setUpAgentOn } from '@/test/fixtures/setups';
import { startHomeServer, type HomeServer } from '@/test/fixtures/home-server';
import { startWorkerProcess, type WorkerProcess } from '@/test/fixtures/worker-process';
import { installFakeHarness, type FakeHarness } from '@/test/fixtures/fake-harness';
import { WORKER_PROTOCOL } from '@/lib/workers/protocol';

// Transfer behavior is deterministic. Its optional summary must never launch
// a real provider when the user's default changes.
vi.mock('@/lib/harness/one-shot', () => ({
  runHarnessText: vi.fn(async () => ({ text: 'Continue from the recorded checkpoint.' })),
}));

let home: TestHome;
let server: HomeServer;
let worker: WorkerProcess | null = null;
let fake: FakeHarness;
let laptopRoot: string;
let hostId: string;
let laptopId: string;
let workspaceId: string;
let remote: string;
let homeClone: string;
let laptopClone: string;
let homeId: string;
let workerKey: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } }).toString().trim();
function clone(into: string) {
  git(path.dirname(into), 'clone', '-q', remote, into);
  git(into, 'config', 'user.email', 'test@example.com');
  git(into, 'config', 'user.name', 'Test');
}

beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-continue-' });
  laptopRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-continue-laptop-')));
  const identity = await import('@/lib/home/identity');
  identity.resetHomeIdentityCache();
  const own = identity.ensureHomeIdentity().home;
  homeId = own.id;
  hostId = own.hostDeviceId;
  const q = await import('@/lib/db/queries');
  q.updateUserState({ defaultHarness: 'claude' });
  q.updateDevice(hostId, { name: 'Mini' });

  // One repository, a clone on each device.
  remote = path.join(home.root, 'remote.git');
  git(home.root, 'init', '-q', '--bare', '-b', 'main', remote);
  const seed = path.join(home.root, 'seed');
  clone(seed);
  fs.writeFileSync(path.join(seed, 'README.md'), '# demo\n');
  fs.writeFileSync(path.join(seed, '.gitignore'), '.env*\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'first');
  git(seed, 'push', '-q', 'origin', 'main');
  fs.mkdirSync(path.join(home.root, 'projects'), { recursive: true });
  homeClone = path.join(home.root, 'projects', 'demo');
  clone(homeClone);
  fs.writeFileSync(path.join(homeClone, '.env.local'), 'SECRET=mini\n');
  fs.mkdirSync(path.join(laptopRoot, 'projects'), { recursive: true });
  laptopClone = path.join(laptopRoot, 'projects', 'demo');
  clone(laptopClone);
  fs.writeFileSync(path.join(laptopClone, '.env.local'), 'SECRET=laptop\n');

  workspaceId = q.createWorkspace({
    name: 'Demo',
    cwd: homeClone,
    isGit: true,
    baseBranch: 'main',
    filesToCopy: ['.env*'],
    setupCommand: 'hostname > SETUP_RAN',
    collapsed: false,
    skipLiveConfirm: false,
    browserEnabled: false,
    worktreeRoot: path.join(home.root, 'worktrees'),
  }).id;
  await setUpAgentOn(workspaceId, hostId, homeClone);

  // The laptop: enrolled, its folder as the home records it.
  const laptopKey = q.pairDevice({ name: 'Laptop', kind: 'computer' });
  laptopId = q.registerDeviceForApiKey({ apiKeyId: laptopKey.key.id, name: 'Laptop', platform: 'darwin' }).device.id;
  await setUpAgentOn(workspaceId, laptopId, laptopClone);

  server = await startHomeServer();
  process.env.RI_PUBLIC_BASE_URL = server.url;
  fake = installFakeHarness('claude');
  fake.onTurn(async (turn) => {
    await turn.say(`home: ${turn.message.slice(0, 80)}`);
  });
  const grant = await fetch(`${server.url}/api/workers/grants`, {
    method: 'POST',
    headers: { authorization: `Bearer ${laptopKey.token.plaintext}`, 'content-type': 'application/json' },
    body: '{}',
  }).then((r) => r.json() as Promise<{ code: string }>);
  ({ workerKey } = await fetch(`${server.url}/api/workers/enroll`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: grant.code, name: 'laptop', protocol: WORKER_PROTOCOL, version: 'test' }),
  }).then((r) => r.json() as Promise<{ workerKey: string }>));
  worker = await startWorkerProcess({ homeUrl: server.url, homeId: own.id, workerKey, root: laptopRoot });
  await until(() => (q.getDevice(laptopId)?.harnesses?.length ?? 0) > 0, "the laptop's harness report");
}, 90_000);

afterEach(async () => {
  await worker?.stop();
  worker = null;
  fake.restore();
  delete process.env.RI_PUBLIC_BASE_URL;
  (await import('@/lib/workers/hub'))._resetWorkerHub();
  (await import('@/lib/executor/remote-live'))._resetRemoteLive();
  (await import('@/lib/executor/adapter'))._resetExecutorState();
  await server.close();
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
  await home.cleanup();
  fs.rmSync(laptopRoot, { recursive: true, force: true });
});

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 60_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${what}.\n${worker?.output() ?? ''}`);
}

/** Send a message the way the messages route does: saved first, then dispatched with its event. */
async function sendMessage(chatId: string, content: string) {
  const q = await import('@/lib/db/queries');
  const executor = await import('@/lib/executor/adapter');
  const event = q.insertChatEvent({ sessionId: chatId, role: 'user', source: 'user', content, createdAt: new Date().toISOString() })!;
  void executor.dispatch(chatId, content, { sourceEventId: event.id }).catch(() => {});
  return event;
}

async function startedAtHome() {
  const q = await import('@/lib/db/queries');
  const { dispatchExecutionSession } = await import('@/lib/sessions/dispatch');
  const session = await dispatchExecutionSession({ workspaceId, label: 'Fix login' });
  await until(() => {
    const s = q.getChatSessionWithExecution(session.id);
    return !!s?.worktreePath && fs.existsSync(s.worktreePath);
  }, 'the worktree at home');
  // Its setup script runs after the worktree is ready: a move waits for it to finish.
  await until(() => ['done', 'failed'].includes(q.getExecution(q.getChatSessionWithExecution(session.id)!.executionId!)!.setupScriptStatus ?? ''), 'setup at home');
  const chat = q.getChatSessionWithExecution(session.id)!;
  return { chatId: chat.id, executionId: chat.executionId!, homeWorktree: chat.worktreePath! };
}

async function finished(executionId: string) {
  const q = await import('@/lib/db/queries');
  await until(() => q.latestTransfer(executionId)?.state !== 'active', 'the move to finish', 90_000);
  return q.latestTransfer(executionId)!;
}

describe('Continue here', () => {
  it('moves work from the home to the laptop, with its changes and the chosen file, and back', async () => {
    const q = await import('@/lib/db/queries');
    const { startTransfer } = await import('./continue');
    const { chatId, executionId, homeWorktree } = await startedAtHome();
    await sendMessage(chatId, 'first message at home');
    await until(() => q.listChatEvents(chatId, { limit: 50 }).some((e) => e.source === 'result'), 'the first turn at home');

    // Work in progress at home: a tracked change, a new file to take along,
    // one to leave behind, and a secret.
    fs.writeFileSync(path.join(homeWorktree, 'README.md'), '# demo, being fixed\n');
    fs.writeFileSync(path.join(homeWorktree, 'login.ts'), 'export const login = 1;\n');
    fs.writeFileSync(path.join(homeWorktree, 'notes.txt'), 'scratch\n');
    fs.writeFileSync(path.join(homeWorktree, '.env.local'), 'SECRET=mini-worktree\n');
    // The task it's for, linked from its chat, goes into the handoff.
    const task = q.createTask({ title: 'Fix the login bug' });
    q.pinSessionRef({ sessionId: chatId, entityType: 'task', entityId: task.id, createdBy: 'user' });

    startTransfer({ chatSessionId: chatId, toDeviceId: laptopId, includeUntracked: ['login.ts'], requestedByApiKeyId: null });
    // Sent while it moves: held, not sent to the home.
    const held = await sendMessage(chatId, 'sent while moving');
    const transfer = await finished(executionId);
    expect(transfer, `${transfer.failedStage}: ${transfer.error}`).toMatchObject({ state: 'succeeded', stage: 'done', fromGeneration: 1, toGeneration: 2, heldEventIds: [] });

    // Ownership: the laptop, at the next generation, from the pushed checkpoint.
    const placement = q.getOpenPlacement(executionId)!;
    expect(placement).toMatchObject({ deviceId: laptopId, generation: 2, startReason: 'continued', checkpointSha: transfer.checkpointSha });
    expect(git(remote, 'rev-parse', `refs/heads/${transfer.branch}`)).toBe(transfer.checkpointSha);
    const there = placement.worktreePath!;
    expect(there.startsWith(laptopRoot)).toBe(true);
    expect(fs.readFileSync(path.join(there, 'README.md'), 'utf8')).toBe('# demo, being fixed\n');
    expect(fs.readFileSync(path.join(there, 'login.ts'), 'utf8')).toBe('export const login = 1;\n');
    expect(fs.existsSync(path.join(there, 'notes.txt'))).toBe(false);
    // Local setup is the laptop's own, copied from its folder, and its setup script ran there.
    expect(fs.readFileSync(path.join(there, '.env.local'), 'utf8')).toBe('SECRET=laptop\n');
    expect(fs.existsSync(path.join(there, 'SETUP_RAN'))).toBe(true);
    // The home kept its worktree, and what was left out of the move.
    expect(fs.readFileSync(path.join(homeWorktree, 'notes.txt'), 'utf8')).toBe('scratch\n');
    expect(q.getExecution(executionId)!.worktreePath).toBeNull();

    // Recorded once, and the held message delivered once, there, starting from the handoff.
    const events = () => q.listChatEvents(chatId, { limit: 200 });
    expect(events().filter((e) => e.source === 'continuation').map((e) => e.content)).toEqual(['Continued on Laptop']);
    await until(() => events().some((e) => e.role === 'assistant' && (e.content ?? '').includes('sent while moving')), 'the held message answered on the laptop');
    const answer = events().find((e) => e.role === 'assistant' && (e.content ?? '').includes('sent while moving'))!;
    expect(answer.content).toContain('<continuation>');
    expect(transfer.handoff).toContain(`task ${task.id}: Fix the login bug`);
    expect(transfer.handoff).toContain(`Checkpoint: branch ${transfer.branch} at ${transfer.checkpointSha}`);
    expect(transfer.handoff).toContain('What Laptop has, its environment and tools, is in your instructions for this session.');
    // A fresh session there, the one at home kept in the history.
    await until(() => q.listNativeSessions(chatId).length === 2, "the laptop's session recorded");
    expect(q.listNativeSessions(chatId).map((n) => [n.deviceId, n.endReason])).toEqual([[hostId, 'continued'], [laptopId, null]]);
    expect(q.getChatSession(chatId)!.externalSessionId).toBe(q.listNativeSessions(chatId)[1].nativeSessionId);
    expect(q.listWorkerCommands(laptopId).filter((c) => c.kind === 'send' && c.sourceEventId === held.id)).toHaveLength(1);
    expect(events().filter((e) => e.role === 'assistant' && (e.content ?? '').startsWith('home: sent while moving'))).toEqual([]);

    // And back to the home, into the worktree it had.
    fs.writeFileSync(path.join(there, 'login.ts'), 'export const login = 2;\n');
    fs.rmSync(path.join(homeWorktree, 'SETUP_RAN'));
    startTransfer({ chatSessionId: chatId, toDeviceId: hostId, includeUntracked: [], requestedByApiKeyId: null });
    const back = await finished(executionId);
    expect(back, `${back.failedStage}: ${back.error}`).toMatchObject({ state: 'succeeded', fromGeneration: 2, toGeneration: 3 });
    expect(q.getOpenPlacement(executionId)).toMatchObject({ deviceId: hostId, generation: 3, worktreePath: homeWorktree });
    expect(q.getExecution(executionId)!.worktreePath).toBe(homeWorktree);
    expect(fs.readFileSync(path.join(homeWorktree, 'login.ts'), 'utf8')).toBe('export const login = 2;\n');
    // As it was left: its own local settings, and no second setup over them.
    expect(fs.readFileSync(path.join(homeWorktree, '.env.local'), 'utf8')).toBe('SECRET=mini-worktree\n');
    expect(fs.existsSync(path.join(homeWorktree, 'SETUP_RAN'))).toBe(false);

    // The same on the laptop, in the worktree its worker made.
    fs.writeFileSync(path.join(there, '.env.local'), 'SECRET=laptop-worktree\n');
    fs.rmSync(path.join(there, 'SETUP_RAN'));
    startTransfer({ chatSessionId: chatId, toDeviceId: laptopId, includeUntracked: [], requestedByApiKeyId: null });
    const again = await finished(executionId);
    expect(again, `${again.failedStage}: ${again.error}`).toMatchObject({ state: 'succeeded' });
    expect(q.getOpenPlacement(executionId)).toMatchObject({ deviceId: laptopId, worktreePath: there });
    expect(fs.readFileSync(path.join(there, '.env.local'), 'utf8')).toBe('SECRET=laptop-worktree\n');
    expect(fs.existsSync(path.join(there, 'SETUP_RAN'))).toBe(false);
    expect(events().filter((e) => e.source === 'continuation').map((e) => e.content)).toEqual(['Continued on Laptop', 'Continued on Mini', 'Continued on Laptop']);
  }, 240_000);

  it("comes back to a folder the laptop had before its worker, after a restart there, and archiving never removes it", async () => {
    const q = await import('@/lib/db/queries');
    const { startTransfer } = await import('./continue');
    const { announceFolders } = await import('@/lib/setups/folders');
    // A chat from the laptop's earlier Ri: this worker has no record of making its worktree.
    const theirs = path.join(laptopRoot, 'earlier', 'fix-login');
    git(laptopClone, 'worktree', 'add', '-q', '-b', 'fix-login', theirs);
    fs.writeFileSync(path.join(theirs, '.env.local'), 'SECRET=only here\n');
    const { session, execution } = q.createExecutionWithChat({ workspaceId, harness: 'claude', label: 'Fix login', branchName: 'fix-login' });
    q.createPlacement({ executionId: execution.id, deviceId: laptopId, startReason: 'adopted', worktreePath: theirs });
    announceFolders(laptopId);
    const move = async (toDeviceId: string) => {
      startTransfer({ chatSessionId: session.id, toDeviceId, includeUntracked: [], requestedByApiKeyId: null });
      const transfer = await finished(execution.id);
      expect(transfer, `${transfer.failedStage}: ${transfer.error}`).toMatchObject({ state: 'succeeded' });
    };

    await move(hostId);
    // The laptop restarts while the work is elsewhere, so it's told only what runs there now.
    await worker!.stop();
    const { isDeviceConnected } = await import('@/lib/workers/hub');
    await until(() => !isDeviceConnected(laptopId), 'the laptop leaving');
    worker = await startWorkerProcess({ homeUrl: server.url, homeId, workerKey, root: laptopRoot });
    await until(() => isDeviceConnected(laptopId), 'the laptop back');
    await move(laptopId);
    expect(q.getOpenPlacement(execution.id)).toMatchObject({ deviceId: laptopId, worktreePath: theirs });

    // Nothing Git would report is in the way, only a file it ignores: its setup didn't run there again.
    expect(git(theirs, 'status', '--porcelain')).toBe('');
    const { archiveExecutionSession } = await import('@/lib/sessions/dispatch');
    await archiveExecutionSession({ sessionId: session.id });
    expect(q.getExecution(execution.id)!.status).toBe('archived');
    expect(fs.readFileSync(path.join(theirs, '.env.local'), 'utf8')).toBe('SECRET=only here\n');
  }, 240_000);
});

describe('Open code here', () => {
  async function review(chatId: string, headers: Record<string, string>) {
    const { POST } = await import('@/app/api/sessions/[id]/review/route');
    const res = await POST(new Request('http://x', { method: 'POST', headers }) as never, { params: Promise.resolve({ id: chatId }) });
    return { status: res.status, body: await res.json() };
  }

  it("checks out the laptop's published work on the home for review, refreshes it while clean, and keeps edits", async () => {
    const q = await import('@/lib/db/queries');
    const { dispatchExecutionSession } = await import('@/lib/sessions/dispatch');
    const session = await dispatchExecutionSession({ workspaceId, deviceId: laptopId, label: 'On the laptop' });
    await until(() => !!q.getOpenPlacement(session.executionId!)?.worktreePath, 'the worktree on the laptop');
    const there = q.getOpenPlacement(session.executionId!)!.worktreePath!;
    const branch = q.getChatSessionWithExecution(session.id)!.branchName!;

    // Nothing published yet.
    expect(await review(session.id, { 'x-ri-host': '1' })).toMatchObject({ status: 409, body: { error: 'not_published' } });

    fs.writeFileSync(path.join(there, 'feature.ts'), 'export const v = 1;\n');
    git(there, 'add', '.');
    git(there, 'commit', '-q', '-m', 'feature');
    git(there, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    const first = await review(session.id, { 'x-ri-host': '1' });
    expect(first).toMatchObject({ status: 200, body: { created: true, review: { sha: git(there, 'rev-parse', 'HEAD'), dirty: false, source: { name: 'Laptop' } } } });
    const reviewPath = first.body.review.path as string;
    expect(reviewPath.startsWith(home.workDir)).toBe(true);
    expect(fs.readFileSync(path.join(reviewPath, 'feature.ts'), 'utf8')).toBe('export const v = 1;\n');
    // It stays where it runs.
    expect(q.getOpenPlacement(session.executionId!)).toMatchObject({ deviceId: laptopId, generation: 1 });

    fs.writeFileSync(path.join(there, 'feature.ts'), 'export const v = 2;\n');
    git(there, 'commit', '-qam', 'v2');
    git(there, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    expect(await review(session.id, { 'x-ri-host': '1' })).toMatchObject({ status: 200, body: { refreshed: true, review: { dirty: false } } });
    expect(fs.readFileSync(path.join(reviewPath, 'feature.ts'), 'utf8')).toBe('export const v = 2;\n');

    fs.writeFileSync(path.join(reviewPath, 'feature.ts'), 'my edit\n');
    fs.writeFileSync(path.join(there, 'feature.ts'), 'export const v = 3;\n');
    git(there, 'commit', '-qam', 'v3');
    git(there, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    expect(await review(session.id, { 'x-ri-host': '1' })).toMatchObject({ status: 200, body: { refreshed: false, review: { dirty: true } } });
    expect(fs.readFileSync(path.join(reviewPath, 'feature.ts'), 'utf8')).toBe('my edit\n');

    // Continue on Mini, from anywhere, can say the review checkout there stays apart.
    const { GET } = await import('@/app/api/sessions/[id]/review/route');
    const on = async (deviceId: string) =>
      (await (await GET(new Request(`http://x/api/sessions/${session.id}/review?device=${deviceId}`) as never, { params: Promise.resolve({ id: session.id }) })).json()) as {
        review: { path: string; dirty: boolean } | null;
      };
    expect((await on(hostId)).review).toMatchObject({ path: reviewPath, dirty: true });
    expect((await on(laptopId)).review).toBeNull();
  }, 120_000);

  it("checks out a home execution's published work on the laptop, through its worker", async () => {
    const q = await import('@/lib/db/queries');
    const { chatId, homeWorktree } = await startedAtHome();
    const branch = q.getChatSessionWithExecution(chatId)!.branchName!;
    fs.writeFileSync(path.join(homeWorktree, 'home.ts'), 'export {};\n');
    git(homeWorktree, 'add', '.');
    git(homeWorktree, 'commit', '-q', '-m', 'home work');
    git(homeWorktree, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    // A browser on the laptop: its viewing key linked to the laptop.
    const key = q.pairDevice({ name: 'Laptop browser', kind: 'other' });
    const grant = q.createDeviceGrant({ kind: 'associate', deviceId: laptopId, createdByApiKeyId: null });
    q.redeemAssociateGrant({ secret: grant.secret, apiKeyId: key.key.id });
    const { API_KEY_ID_HEADER } = await import('@/lib/auth/request-key');
    const result = await review(chatId, { [API_KEY_ID_HEADER]: key.key.id });
    expect(result).toMatchObject({ status: 200, body: { viewer: { name: 'Laptop' }, review: { source: { name: 'Mini' }, dirty: false } } });
    const reviewPath = result.body.review.path as string;
    expect(reviewPath.startsWith(laptopRoot)).toBe(true);
    expect(fs.readFileSync(path.join(reviewPath, 'home.ts'), 'utf8')).toBe('export {};\n');
    // Not the branch the agent works on: detached, so nothing publishes to it by accident.
    expect(git(reviewPath, 'branch', '--show-current')).toBe('');
  }, 120_000);
});

describe("work in the agent's own folder", () => {
  it('moves on a branch of its own, and comes back to that folder while it is still on it', async () => {
    const q = await import('@/lib/db/queries');
    const { startTransfer } = await import('./continue');
    const { announceFolders } = await import('@/lib/setups/folders');
    for (const [folder, from, to, branch] of [[laptopClone, laptopId, hostId, 'from-laptop'], [homeClone, hostId, laptopId, 'from-home']] as const) {
      git(folder, 'switch', '-q', '-c', branch);
      const { session, execution } = q.createExecutionWithChat({
        workspaceId, harness: 'claude', label: branch, branchName: branch, worktreePath: from === hostId ? folder : null,
      });
      q.createPlacement({ executionId: execution.id, deviceId: from, startReason: 'adopted', worktreePath: folder });
      announceFolders(laptopId);
      for (const toDeviceId of [to, from]) {
        startTransfer({ chatSessionId: session.id, toDeviceId, includeUntracked: [], requestedByApiKeyId: null });
        const transfer = await finished(execution.id);
        expect(transfer, `${transfer.failedStage}: ${transfer.error}`).toMatchObject({ state: 'succeeded' });
        if (toDeviceId === to) fs.writeFileSync(path.join(transfer.targetWorktreePath!, 'README.md'), `# ${branch}, done elsewhere\n`);
      }
      expect(q.getOpenPlacement(execution.id)).toMatchObject({ deviceId: from, worktreePath: folder });
      expect(fs.readFileSync(path.join(folder, 'README.md'), 'utf8')).toBe(`# ${branch}, done elsewhere\n`);
      // The person's own folder: their local files stay, and no setup runs in it.
      expect(fs.readFileSync(path.join(folder, '.env.local'), 'utf8')).toBe(folder === homeClone ? 'SECRET=mini\n' : 'SECRET=laptop\n');
      expect(fs.existsSync(path.join(folder, 'SETUP_RAN'))).toBe(false);
    }
  }, 240_000);

  it.each([{ base: 'main' }, { base: null }, { base: 'develop' }])("won't move from main, committing and pushing nothing, with base branch $base", async ({ base }) => {
    const q = await import('@/lib/db/queries');
    const { startTransfer } = await import('./continue');
    const { announceFolders } = await import('@/lib/setups/folders');
    q.updateWorkspace(workspaceId, { baseBranch: base });
    const main = git(remote, 'rev-parse', 'main');
    // One from the laptop's earlier Ri, and a Live one here.
    for (const [folder, from, to] of [[laptopClone, laptopId, hostId], [homeClone, hostId, laptopId]] as const) {
      fs.writeFileSync(path.join(folder, 'README.md'), '# not ready to share\n');
      const { session, execution } = q.createExecutionWithChat({
        workspaceId, harness: 'claude', label: 'On main', branchName: 'main', worktreePath: from === hostId ? folder : null,
      });
      q.createPlacement({ executionId: execution.id, deviceId: from, startReason: 'adopted', worktreePath: folder });
      announceFolders(laptopId);
      startTransfer({ chatSessionId: session.id, toDeviceId: to, includeUntracked: [], requestedByApiKeyId: null });
      const transfer = await finished(execution.id);
      expect(transfer).toMatchObject({ state: 'failed', failedStage: 'saving' });
      expect(transfer.error).toMatch(/would push unfinished work to main\. Nothing was committed or pushed/);
      expect(git(remote, 'rev-parse', 'main')).toBe(main);
      expect(git(folder, 'rev-parse', 'HEAD')).toBe(main);
      expect(git(folder, 'status', '--porcelain')).toContain('README.md');
      expect(q.getOpenPlacement(execution.id)).toMatchObject({ deviceId: from, worktreePath: folder });
    }
  }, 180_000);
});

describe('when a move stops', () => {
  /**
   * Only ever one owner: never more than one open placement, and where it
   * runs (an execution begun at home has no row until it first moves).
   */
  async function owner(executionId: string) {
    const { getDb } = await import('@/lib/db');
    const { executionPlacements } = await import('@/lib/db/schema');
    const { and, eq, isNull } = await import('drizzle-orm');
    const open = getDb().select().from(executionPlacements).where(and(eq(executionPlacements.executionId, executionId), isNull(executionPlacements.endedAt))).all();
    expect(open.length).toBeLessThanOrEqual(1);
    return (await import('@/lib/db/queries')).placementOf(executionId)!.deviceId;
  }

  it("won't start while the source is away, and changes nothing", async () => {
    const q = await import('@/lib/db/queries');
    const { dispatchExecutionSession } = await import('@/lib/sessions/dispatch');
    const { startTransfer } = await import('./continue');
    const session = await dispatchExecutionSession({ workspaceId, deviceId: laptopId, label: 'Away' });
    await until(() => !!q.getOpenPlacement(session.executionId!)?.worktreePath, 'the worktree on the laptop');
    await worker!.stop();
    worker = null;
    expect(() => startTransfer({ chatSessionId: session.id, toDeviceId: hostId, includeUntracked: [], requestedByApiKeyId: null })).toThrow(/Laptop isn't connected/);
    expect(q.latestTransfer(session.executionId!)).toBeNull();
    expect(await owner(session.executionId!)).toBe(laptopId);
  }, 120_000);

  it("won't move here while this computer's worktrees folder is missing, and nothing stops", async () => {
    const q = await import('@/lib/db/queries');
    const { writeAuthConfig } = await import('@/lib/auth/config-file');
    const { dispatchExecutionSession } = await import('@/lib/sessions/dispatch');
    const { startTransferWhenReady } = await import('./continue');
    const session = await dispatchExecutionSession({ workspaceId, deviceId: laptopId, label: 'Unplugged' });
    await until(() => !!q.getOpenPlacement(session.executionId!)?.worktreePath, 'the worktree on the laptop');
    // The agent follows the worktrees folder, chosen on a drive that isn't connected now.
    q.updateWorkspace(workspaceId, { worktreeRoot: null });
    const unplugged = path.join(home.root, 'Volumes', 'Dev', 'worktrees');
    writeAuthConfig({ worktreesDir: unplugged });
    await expect(startTransferWhenReady({ chatSessionId: session.id, toDeviceId: hostId, includeUntracked: [], requestedByApiKeyId: null })).rejects.toThrow(
      `The worktrees folder, ${unplugged}, isn't there`,
    );
    expect(q.latestTransfer(session.executionId!)).toBeNull();
    expect(await owner(session.executionId!)).toBe(laptopId);
    expect(fs.existsSync(unplugged)).toBe(false);
  }, 120_000);

  it("won't move to a device whose setup is missing a reference", async () => {
    const q = await import('@/lib/db/queries');
    const { startTransfer } = await import('./continue');
    const { chatId } = await startedAtHome();
    // A linked folder it uses, chosen on the home but not on the laptop.
    q.createReferenceFolder({ workspaceId, alias: 'docs', path: homeClone });
    expect(() => startTransfer({ chatSessionId: chatId, toDeviceId: laptopId, includeUntracked: [], requestedByApiKeyId: null })).toThrow(/docs/);
  }, 120_000);

  it('stops at Saving work when the push is rejected: the source keeps the work, its held message, and resumes', async () => {
    const q = await import('@/lib/db/queries');
    const { startTransfer, resumeOnSource } = await import('./continue');
    const { chatId, executionId, homeWorktree } = await startedAtHome();
    const branch = q.getChatSessionWithExecution(chatId)!.branchName!;
    // Someone else pushed to the same branch.
    const other = path.join(home.root, 'other');
    clone(other);
    git(other, 'checkout', '-q', '-b', branch);
    fs.writeFileSync(path.join(other, 'THEIRS.md'), 'theirs\n');
    git(other, 'add', '.');
    git(other, 'commit', '-q', '-m', 'theirs');
    git(other, 'push', '-q', 'origin', branch);
    fs.writeFileSync(path.join(homeWorktree, 'README.md'), 'mine\n');

    startTransfer({ chatSessionId: chatId, toDeviceId: laptopId, includeUntracked: [], requestedByApiKeyId: null });
    const held = await sendMessage(chatId, 'while it tried');
    const transfer = await finished(executionId);
    expect(transfer).toMatchObject({ state: 'failed', failedStage: 'saving', toGeneration: null, heldEventIds: [held.id] });
    expect(transfer.error).toBe("Its branch on the remote has commits the work on Mini doesn't have. Nothing was forced. Resume on Mini, bring them in, then continue again.");
    expect(git(remote, 'log', '--format=%s', '-1', `refs/heads/${branch}`)).toBe('theirs');
    expect(await owner(executionId)).toBe(hostId);
    const { deliveriesForChat } = await import('@/lib/workers/delivery');
    expect(deliveriesForChat(chatId)[held.id]).toMatchObject({ state: 'held', reason: 'The move to Laptop stopped. Try again, or resume on Mini.' });

    // Opening the chat runs a health check that re-fires an unanswered
    // message. Not a held one: it waits for Resume or Try again.
    const answers = () => q.listChatEvents(chatId, { limit: 100 }).filter((e) => e.role === 'assistant' && (e.content ?? '').includes('while it tried'));
    const { healthCheckSession } = await import('@/lib/executor/health');
    await healthCheckSession(chatId, { redispatchOrphans: true, force: true });
    await new Promise((r) => setTimeout(r, 500));
    expect(answers()).toHaveLength(0);
    expect(q.latestTransfer(executionId)!.heldEventIds).toEqual([held.id]);

    await resumeOnSource(executionId);
    await until(() => answers().length > 0, 'the held message answered at home');
    expect(q.latestTransfer(executionId)!.heldEventIds).toEqual([]);
    await new Promise((r) => setTimeout(r, 500));
    expect(answers()).toHaveLength(1);
  }, 180_000);

  it('carries held messages into Try again, and delivers them once, where the work arrives', async () => {
    const q = await import('@/lib/db/queries');
    const { startTransfer } = await import('./continue');
    const { chatId, executionId, homeWorktree } = await startedAtHome();
    const branch = q.getChatSessionWithExecution(chatId)!.branchName!;
    const other = path.join(home.root, 'other');
    clone(other);
    git(other, 'checkout', '-q', '-b', branch);
    fs.writeFileSync(path.join(other, 'THEIRS.md'), 'theirs\n');
    git(other, 'add', '.');
    git(other, 'commit', '-q', '-m', 'theirs');
    git(other, 'push', '-q', 'origin', branch);

    startTransfer({ chatSessionId: chatId, toDeviceId: laptopId, includeUntracked: [], requestedByApiKeyId: null });
    const held = await sendMessage(chatId, 'held across a retry');
    expect(await finished(executionId)).toMatchObject({ state: 'failed', failedStage: 'saving' });

    // Brought in on the source, as the error asked, then Try again.
    git(homeWorktree, 'pull', '-q', '--no-rebase', 'origin', branch);
    startTransfer({ chatSessionId: chatId, toDeviceId: laptopId, includeUntracked: [], requestedByApiKeyId: null });
    // Each attempt reserves its own generation: the retry arrives at 3.
    expect(await finished(executionId)).toMatchObject({ state: 'succeeded', toGeneration: 3, heldEventIds: [] });
    await until(
      () => q.listChatEvents(chatId, { limit: 200 }).some((e) => e.role === 'assistant' && (e.content ?? '').includes('held across a retry')),
      'the held message answered on the laptop',
    );
    expect(q.listWorkerCommands(laptopId).filter((c) => c.kind === 'send' && c.sourceEventId === held.id)).toHaveLength(1);
    expect(q.latestTransfer(executionId)!.heldEventIds).toEqual([]);
    expect(fs.existsSync(path.join(q.getOpenPlacement(executionId)!.worktreePath!, 'THEIRS.md'))).toBe(true);
  }, 240_000);

  it('after the destination took the work, finishing delivers what is still held there, and nothing at the source', async () => {
    const q = await import('@/lib/db/queries');
    const { startTransfer, finishOnDestination } = await import('./continue');
    const { chatId, executionId } = await startedAtHome();
    startTransfer({ chatSessionId: chatId, toDeviceId: laptopId, includeUntracked: [], requestedByApiKeyId: null });
    const moved = await finished(executionId);
    expect(moved.state, `${moved.failedStage}: ${moved.error}`).toBe('succeeded');
    // As if it stopped after the ownership change with a message still held.
    const late = q.insertChatEvent({ sessionId: chatId, role: 'user', source: 'user', content: 'held after the change', createdAt: new Date().toISOString() })!;
    q.updateTransfer(moved.id, { state: 'failed', stage: 'continuing', failedStage: 'continuing', heldEventIds: [late.id] });
    expect(await finishOnDestination(executionId)).toMatchObject({ state: 'succeeded', heldEventIds: [] });
    await until(
      () => q.listChatEvents(chatId, { limit: 200 }).some((e) => e.role === 'assistant' && (e.content ?? '').includes('held after the change')),
      'the message answered on the laptop',
    );
    expect(q.listChatEvents(chatId, { limit: 200 }).filter((e) => (e.content ?? '').startsWith('home: held after the change'))).toEqual([]);
    expect(await owner(executionId)).toBe(laptopId);
  }, 240_000);

  it('stops at Setting up on a branch with commits of its own there, and goes through once that is fixed', async () => {
    const q = await import('@/lib/db/queries');
    const { startTransfer } = await import('./continue');
    const { chatId, executionId } = await startedAtHome();
    const branch = q.getChatSessionWithExecution(chatId)!.branchName!;
    git(laptopClone, 'branch', branch, 'origin/main');
    const side = path.join(laptopRoot, 'side');
    git(laptopClone, 'worktree', 'add', '-q', side, branch);
    fs.writeFileSync(path.join(side, 'MINE.md'), 'x\n');
    git(side, 'add', '.');
    git(side, 'commit', '-q', '-m', 'laptop only');
    git(laptopClone, 'worktree', 'remove', side);

    startTransfer({ chatSessionId: chatId, toDeviceId: laptopId, includeUntracked: [], requestedByApiKeyId: null });
    const first = await finished(executionId);
    expect(first).toMatchObject({ state: 'failed', failedStage: 'setting_up', toGeneration: null });
    expect(first.error).toMatch(/commits that aren't in the checkpoint/);
    expect(git(laptopClone, 'log', '--format=%s', '-1', branch)).toBe('laptop only');
    expect(await owner(executionId)).toBe(hostId);

    git(laptopClone, 'branch', '-m', branch, `${branch}-laptop`);
    // The laptop was given generation 2 by the attempt that stopped, and its
    // next heartbeats (every 300ms here) let go of it. Try again never
    // reuses a generation, so it isn't refused as an earlier placement.
    await new Promise((r) => setTimeout(r, 1_000));
    startTransfer({ chatSessionId: chatId, toDeviceId: laptopId, includeUntracked: [], requestedByApiKeyId: null });
    const second = await finished(executionId);
    expect(second, `${second.failedStage}: ${second.error}`).toMatchObject({ state: 'succeeded', toGeneration: 3 });
    expect(await owner(executionId)).toBe(laptopId);
    expect(q.getOpenPlacement(executionId)).toMatchObject({ deviceId: laptopId, generation: 3 });
  }, 180_000);

  it('stops at Setting up when the setup script fails there, keeping what it made', async () => {
    const q = await import('@/lib/db/queries');
    const { startTransfer } = await import('./continue');
    const { chatId, executionId } = await startedAtHome();
    q.updateWorkspace(workspaceId, { setupCommand: 'echo "no toolchain here" >&2; exit 3' });
    startTransfer({ chatSessionId: chatId, toDeviceId: laptopId, includeUntracked: [], requestedByApiKeyId: null });
    const transfer = await finished(executionId);
    expect(transfer).toMatchObject({ state: 'failed', failedStage: 'setting_up', toGeneration: null });
    expect(transfer.error).toMatch(/The setup script failed on Laptop/);
    expect(transfer.error).toMatch(/no toolchain here/);
    expect(fs.existsSync(transfer.targetWorktreePath!)).toBe(true);
    expect(q.getExecution(executionId)!.setupError).toBeNull();
    expect(await owner(executionId)).toBe(hostId);

    // It never ran there, so trying again still sets it up.
    q.updateWorkspace(workspaceId, { setupCommand: 'hostname > SETUP_RAN' });
    startTransfer({ chatSessionId: chatId, toDeviceId: laptopId, includeUntracked: [], requestedByApiKeyId: null });
    const again = await finished(executionId);
    expect(again, `${again.failedStage}: ${again.error}`).toMatchObject({ state: 'succeeded', targetWorktreePath: transfer.targetWorktreePath });
    expect(fs.existsSync(path.join(transfer.targetWorktreePath!, 'SETUP_RAN'))).toBe(true);
  }, 180_000);

  it.each([{ on: 'the home' }, { on: 'the laptop' }])('sets up a folder that was made again on $on until its setup finishes, and leaves its local files alone after', async ({ on }) => {
    const q = await import('@/lib/db/queries');
    const { startTransfer } = await import('./continue');
    const { chatId, executionId, homeWorktree } = await startedAtHome();
    const move = async (toDeviceId: string) => {
      startTransfer({ chatSessionId: chatId, toDeviceId, includeUntracked: [], requestedByApiKeyId: null });
      return finished(executionId);
    };
    expect(await move(laptopId)).toMatchObject({ state: 'succeeded' });
    const there = q.getOpenPlacement(executionId)!.worktreePath!;
    const [device, elsewhere, clone, folder] = on === 'the home' ? [hostId, laptopId, homeClone, homeWorktree] : [laptopId, hostId, laptopClone, there];
    if (on === 'the laptop') expect(await move(elsewhere)).toMatchObject({ state: 'succeeded' });

    // The folder it ran in is removed. Moving back makes it again, and its setup fails.
    git(clone, 'worktree', 'remove', '--force', folder);
    q.updateWorkspace(workspaceId, { setupCommand: 'exit 3' });
    expect(await move(device)).toMatchObject({ state: 'failed', failedStage: 'setting_up', targetWorktreePath: folder });
    q.updateWorkspace(workspaceId, { setupCommand: 'hostname > SETUP_RAN' });
    expect(await move(device)).toMatchObject({ state: 'succeeded', targetWorktreePath: folder });
    expect(fs.existsSync(path.join(folder, 'SETUP_RAN'))).toBe(true);

    // It has run there now, so coming back again finds it as it was left.
    fs.rmSync(path.join(folder, 'SETUP_RAN'));
    fs.writeFileSync(path.join(folder, '.env.local'), 'SECRET=changed here\n');
    expect(await move(elsewhere)).toMatchObject({ state: 'succeeded' });
    expect(await move(device)).toMatchObject({ state: 'succeeded' });
    expect(fs.existsSync(path.join(folder, 'SETUP_RAN'))).toBe(false);
    expect(fs.readFileSync(path.join(folder, '.env.local'), 'utf8')).toBe('SECRET=changed here\n');
  }, 240_000);

  it('stops when the destination drops while it sets up, and can be tried again', async () => {
    const q = await import('@/lib/db/queries');
    const { startTransfer, STEP_TIMEOUTS_MS } = await import('./continue');
    const saved = { ...STEP_TIMEOUTS_MS };
    STEP_TIMEOUTS_MS.prepare = 4_000;
    STEP_TIMEOUTS_MS.setup = 4_000;
    try {
      const { chatId, executionId } = await startedAtHome();
      // A setup script long enough to kill the laptop in the middle of it.
      q.updateWorkspace(workspaceId, { setupCommand: 'sleep 30' });
      startTransfer({ chatSessionId: chatId, toDeviceId: laptopId, includeUntracked: [], requestedByApiKeyId: null });
      await until(() => q.latestTransfer(executionId)?.stage === 'setting_up', 'setting up on the laptop');
      await worker!.kill();
      const transfer = await finished(executionId);
      expect(transfer).toMatchObject({ state: 'failed', failedStage: 'setting_up', toGeneration: null });
      expect(transfer.error).toMatch(/didn't finish in time on Laptop/);
      // Messages still go nowhere but the home, which kept the work.
      expect(await owner(executionId)).toBe(hostId);
    } finally {
      Object.assign(STEP_TIMEOUTS_MS, saved);
      worker = null;
    }
  }, 180_000);
});

describe('the controls follow the work (P4.5)', () => {
  const routes = {
    push: () => import('@/app/api/sessions/[id]/push/route'),
    pullBase: () => import('@/app/api/sessions/[id]/pull-base/route'),
    pullUpstream: () => import('@/app/api/sessions/[id]/pull-upstream/route'),
    status: () => import('@/app/api/sessions/[id]/status/route'),
    merge: () => import('@/app/api/sessions/[id]/merge/route'),
    pr: () => import('@/app/api/sessions/[id]/pr/route'),
    commit: () => import('@/app/api/sessions/[id]/commit/route'),
    archive: () => import('@/app/api/sessions/[id]/archive/route'),
    reopen: () => import('@/app/api/sessions/[id]/continue/route'),
    file: () => import('@/app/api/sessions/[id]/file/route'),
  };
  type Method = 'GET' | 'POST' | 'PUT';
  async function call(route: keyof typeof routes, chatId: string, init: { method?: Method; body?: unknown; query?: string } = {}) {
    const { NextRequest } = await import('next/server');
    const method = init.method ?? 'POST';
    const mod = (await routes[route]()) as unknown as Record<Method, (req: unknown, ctx: unknown) => Promise<Response>>;
    const request = new NextRequest(`http://home/api/sessions/${chatId}/x${init.query ?? ''}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const res = await mod[method](request, { params: Promise.resolve({ id: chatId }) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  async function startedOnLaptop(agentId = workspaceId) {
    const q = await import('@/lib/db/queries');
    const { dispatchExecutionSession } = await import('@/lib/sessions/dispatch');
    const session = await dispatchExecutionSession({ workspaceId: agentId, deviceId: laptopId, label: 'On the laptop' });
    await until(() => !!q.getOpenPlacement(session.executionId!)?.worktreePath, 'the worktree on the laptop');
    const there = q.getOpenPlacement(session.executionId!)!.worktreePath!;
    if (q.getWorkspace(agentId)!.setupCommand) {
      await until(() => ['done', 'failed'].includes(q.getExecution(session.executionId!)!.setupScriptStatus ?? ''), 'setup on the laptop');
    }
    return { chatId: session.id, executionId: session.executionId!, there, branch: q.getChatSessionWithExecution(session.id)!.branchName! };
  }

  function pushToMain(file: string, content: string) {
    const seed = path.join(home.root, 'seed');
    git(seed, 'pull', '-q', 'origin', 'main');
    fs.writeFileSync(path.join(seed, file), content);
    git(seed, 'add', '.');
    git(seed, 'commit', '-q', '-m', `main: ${file}`);
    git(seed, 'push', '-q', 'origin', 'main');
  }

  it('pushes, brings in the base branch, and asks for a commit on the laptop, where the worktree is', async () => {
    const q = await import('@/lib/db/queries');
    const { chatId, there, branch } = await startedOnLaptop();
    expect(there.startsWith(laptopRoot)).toBe(true);

    fs.writeFileSync(path.join(there, 'feature.ts'), 'export const v = 1;\n');
    git(there, 'add', '.');
    git(there, 'commit', '-q', '-m', 'feature');
    expect(await call('push', chatId)).toMatchObject({ status: 200, body: { ok: true } });
    expect(git(remote, 'rev-parse', `refs/heads/${branch}`)).toBe(git(there, 'rev-parse', 'HEAD'));
    expect(q.listWorkerCommands(laptopId).filter((c) => c.kind === 'git').map((c) => (c.payload as { op: string }).op)).toEqual(['push']);

    // Someone else pushed to the branch: refused, never forced, and said the way the bar understands.
    const other = path.join(home.root, 'other');
    clone(other);
    git(other, 'checkout', '-q', branch);
    fs.writeFileSync(path.join(other, 'THEIRS.md'), 'theirs\n');
    git(other, 'add', '.');
    git(other, 'commit', '-q', '-m', 'theirs');
    git(other, 'push', '-q', 'origin', branch);
    fs.writeFileSync(path.join(there, 'feature.ts'), 'export const v = 2;\n');
    git(there, 'commit', '-qam', 'v2');
    expect(await call('push', chatId)).toMatchObject({ status: 409, body: { code: 'non_fast_forward' } });
    expect(git(remote, 'log', '--format=%s', '-1', `refs/heads/${branch}`)).toBe('theirs');

    // The status read there says what the counts are against: the branch's own remote copy.
    git(there, 'fetch', '-q', 'origin');
    expect((await call('status', chatId, { method: 'GET' })).body).toMatchObject({
      ahead: 1,
      behind: 1,
      sync: { upstream: `origin/${branch}`, upstreamIsBase: false, base: 'origin/main', behindBase: 0 },
    });
    // Pull brings theirs in there, merging with this side's commit, and then the push goes through.
    expect(await call('pullUpstream', chatId, { body: { strategy: 'merge' } })).toMatchObject({ status: 200, body: { ok: true } });
    expect(fs.readFileSync(path.join(there, 'THEIRS.md'), 'utf8')).toBe('theirs\n');
    expect(await call('push', chatId)).toMatchObject({ status: 200, body: { ok: true } });
    expect(git(remote, 'rev-parse', `refs/heads/${branch}`)).toBe(git(there, 'rev-parse', 'HEAD'));

    // The base branch moved: counted against the base there, then brought in.
    pushToMain('BASE.md', 'from main\n');
    git(there, 'fetch', '-q', 'origin');
    expect((await call('status', chatId, { method: 'GET' })).body).toMatchObject({ sync: { behindBase: 1 } });
    expect(await call('pullBase', chatId, { body: { strategy: 'merge' } })).toMatchObject({ status: 200, body: { ok: true } });
    expect(fs.readFileSync(path.join(there, 'BASE.md'), 'utf8')).toBe('from main\n');
    // And a conflict says so.
    pushToMain('README.md', '# from main\n');
    fs.writeFileSync(path.join(there, 'README.md'), '# from the laptop\n');
    git(there, 'commit', '-qam', 'readme');
    expect(await call('pullBase', chatId, { body: { strategy: 'merge' } })).toMatchObject({ status: 409, body: { code: 'merge_conflict' } });
    git(there, 'merge', '--abort');

    // Commit asks the agent, with the diff read there, and the prompt goes there once.
    fs.writeFileSync(path.join(there, 'feature.ts'), 'export const v = 3;\n');
    expect(await call('commit', chatId)).toMatchObject({ status: 200, body: { ok: true } });
    const prompt = q.listChatEvents(chatId, { limit: 50 }).filter((e) => e.role === 'user').at(-1)!;
    expect(prompt.content).toContain('feature.ts');
    await until(() => q.listWorkerCommands(laptopId).some((c) => c.kind === 'send' && c.sourceEventId === prompt.id), 'the commit prompt sent to the laptop');
    expect(q.listWorkerCommands(laptopId).filter((c) => c.kind === 'send' && c.sourceEventId === prompt.id)).toHaveLength(1);
  }, 180_000);

  it('pushes a branch never published, and brings in the base branch, at home too', async () => {
    const q = await import('@/lib/db/queries');
    const { chatId, homeWorktree } = await startedAtHome();
    const branch = q.getChatSessionWithExecution(chatId)!.branchName!;
    fs.writeFileSync(path.join(homeWorktree, 'home.ts'), 'export {};\n');
    git(homeWorktree, 'add', '.');
    git(homeWorktree, 'commit', '-q', '-m', 'home work');
    expect(await call('push', chatId)).toMatchObject({ status: 200, body: { ok: true } });
    expect(git(remote, 'rev-parse', `refs/heads/${branch}`)).toBe(git(homeWorktree, 'rev-parse', 'HEAD'));
    // Tracking its own branch from then on.
    expect(git(homeWorktree, 'rev-parse', '--abbrev-ref', '@{u}')).toBe(`origin/${branch}`);
    pushToMain('BASE.md', 'from main\n');
    expect(await call('pullBase', chatId, { body: { strategy: 'merge' } })).toMatchObject({ status: 200, body: { ok: true } });
    expect(fs.readFileSync(path.join(homeWorktree, 'BASE.md'), 'utf8')).toBe('from main\n');
    expect(q.listWorkerCommands(laptopId).filter((c) => c.kind === 'git')).toHaveLength(0);
  }, 120_000);

  it('reads and merges its pull request through the laptop, for an agent that lives only there', async () => {
    const q = await import('@/lib/db/queries');
    // An agent with no folder on the home: its only clone is on the laptop.
    const onlyThere = q.createWorkspace({
      name: 'Laptop only',
      cwd: path.join(home.root, 'not-here'),
      isGit: true,
      baseBranch: 'main',
      filesToCopy: [],
      collapsed: false,
      skipLiveConfirm: false,
      browserEnabled: false,
    }).id;
    await setUpAgentOn(onlyThere, laptopId, laptopClone);
    const { chatId } = await startedOnLaptop(onlyThere);

    // Answered by gh in the laptop's clone. Its remote isn't on GitHub, so there's no pull request.
    expect(await call('pr', chatId, { method: 'GET' })).toMatchObject({ status: 200, body: { pr: null } });
    expect(await call('merge', chatId)).toMatchObject({ status: 409, body: { error: 'not_on_github' } });

    // While the laptop is away: the chip says nothing, a merge says why.
    await worker!.kill();
    worker = null;
    const { isDeviceConnected } = await import('@/lib/workers/hub');
    await until(() => !isDeviceConnected(laptopId), 'the laptop to drop');
    expect(await call('pr', chatId, { method: 'GET' })).toMatchObject({ status: 200, body: { pr: null, unavailable: 'Laptop is not connected right now.' } });
    expect(await call('merge', chatId)).toMatchObject({ status: 409, body: { error: 'unavailable', message: 'Laptop is not connected right now.' } });
  }, 180_000);

  it('archives on the laptop, refusing uncommitted work, and reopens there on its branch', async () => {
    const q = await import('@/lib/db/queries');
    const { chatId, executionId, there, branch } = await startedOnLaptop();

    fs.writeFileSync(path.join(there, 'README.md'), '# unsaved\n');
    // The laptop names what archiving would delete, for the dialog that lists it.
    expect(await call('archive', chatId)).toMatchObject({
      status: 409,
      body: { code: 'dirty_worktree', files: expect.arrayContaining([{ path: 'README.md', change: 'changed' }]) },
    });
    expect(fs.existsSync(there)).toBe(true);
    expect(q.getExecution(executionId)!.status).not.toBe('archived');

    // Committed (its setup's output too) and pushed with the Push button: nothing to lose.
    git(there, 'add', '-A');
    git(there, 'commit', '-qm', 'saved');
    expect(await call('push', chatId)).toMatchObject({ status: 200 });
    const saved = git(there, 'rev-parse', 'HEAD');
    const archived = await call('archive', chatId);
    expect(archived, JSON.stringify(archived.body)).toMatchObject({ status: 200 });
    expect(fs.existsSync(there)).toBe(false);
    expect(q.getExecution(executionId)!.status).toBe('archived');
    // The branch stays: that's what reopening comes back to.
    expect(git(laptopClone, 'rev-parse', `refs/heads/${branch}`)).toBe(saved);

    expect(await call('reopen', chatId)).toMatchObject({ status: 200 });
    expect(q.getExecution(executionId)!.status).not.toBe('archived');
    await until(() => !!q.getOpenPlacement(executionId)?.worktreePath, 'the worktree back on the laptop');
    const back = q.getOpenPlacement(executionId)!.worktreePath!;
    expect(back.startsWith(laptopRoot)).toBe(true);
    expect(git(back, 'branch', '--show-current')).toBe(branch);
    expect(git(back, 'rev-parse', 'HEAD')).toBe(saved);
    expect(q.getOpenPlacement(executionId)).toMatchObject({ deviceId: laptopId });
  }, 180_000);

  it('archives while the laptop is away, and it removes the worktree when it is back', async () => {
    const q = await import('@/lib/db/queries');
    const { chatId, executionId, there } = await startedOnLaptop();
    fs.rmSync(path.join(there, 'SETUP_RAN'));
    await worker!.kill();
    worker = null;
    const { isDeviceConnected } = await import('@/lib/workers/hub');
    await until(() => !isDeviceConnected(laptopId), 'the laptop to drop');

    expect(await call('archive', chatId)).toMatchObject({ status: 200 });
    expect(q.getExecution(executionId)!.status).toBe('archived');
    expect(fs.existsSync(there)).toBe(true);

    worker = await startWorkerProcess({ homeUrl: server.url, homeId, workerKey, root: laptopRoot });
    await until(() => !fs.existsSync(there), 'the worktree removed once the laptop is back');
    // Its acknowledgement follows the removal.
    const archive = () => q.listWorkerCommands(laptopId).find((c) => c.kind === 'git' && (c.payload as { op: string }).op === 'archive_worktree');
    await until(() => archive()?.state === 'delivered', 'the archive acknowledged');
  }, 180_000);

  it('waits while the work moves: no file change, push, merge or archive races the save', async () => {
    const q = await import('@/lib/db/queries');
    const { chatId, executionId, there } = await startedOnLaptop();
    const move = q.createTransfer({ executionId, fromDeviceId: laptopId, toDeviceId: hostId, fromGeneration: 1, includeUntracked: [], requestedByApiKeyId: null });
    const waits = { status: 409, body: { code: 'moving', message: "It's moving to Mini. Try again once it has arrived there." } };
    expect(await call('file', chatId, { method: 'PUT', query: '?path=README.md', body: { content: 'mid-move\n' } })).toMatchObject(waits);
    expect(await call('push', chatId)).toMatchObject(waits);
    expect(await call('pullBase', chatId, { body: {} })).toMatchObject(waits);
    expect(await call('merge', chatId)).toMatchObject(waits);
    expect(await call('archive', chatId)).toMatchObject(waits);
    expect(fs.readFileSync(path.join(there, 'README.md'), 'utf8')).toBe('# demo\n');
    expect(q.listWorkerCommands(laptopId).filter((c) => c.kind === 'git')).toHaveLength(0);

    // Once it's settled, they work again.
    q.updateTransfer(move.id, { state: 'cancelled', finishedAt: new Date().toISOString() });
    expect(await call('file', chatId, { method: 'PUT', query: '?path=README.md', body: { content: 'after\n' } })).toMatchObject({ status: 200 });
    expect(fs.readFileSync(path.join(there, 'README.md'), 'utf8')).toBe('after\n');
  }, 180_000);
});

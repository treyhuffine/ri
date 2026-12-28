/**
 * The worker's execution handlers, with the local runner stood in
 * (docs/homes-build.md, P2 protocol "Command receipt and recovery"): how each
 * kind recovers after a restart, and the placement fence.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerCommand } from '@/lib/workers/protocol';
import { runnerState, sessionSelectionKey } from '@/lib/runner/live-state';
import type { AnswerResult, SendRequest, SessionSpec } from '@/lib/runner/types';
import type { AgentSession } from '@agentex/agent';

const runner = vi.hoisted(() => ({
  send: vi.fn(async (request: SendRequest) => { void request; return { status: 'delivered' as const }; }),
  abort: vi.fn(async () => {}),
  stopTask: vi.fn(async () => ({ stopped: true })),
  clearGoal: vi.fn(async () => {}),
  close: vi.fn(async (): Promise<{ closed: boolean; error?: string }> => ({ closed: true })),
  answerPendingInput: vi.fn((): AnswerResult => ({ ok: false })),
}));
const titleRunner = vi.hoisted(() => ({ generateTitle: vi.fn(async () => {}), setTitle: vi.fn(async () => {}) }));
vi.mock('@/lib/runner/local-runner', () => ({ ...runner, localRunner: titleRunner }));

const scripts = vi.hoisted(() => ({ runs: 0 }));
vi.mock('@/lib/workspaces/index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/workspaces/index')>()),
  runWorktreeScript: vi.fn(async () => {
    scripts.runs += 1;
    return { ok: true, exitCode: 0, output: 'done' };
  }),
}));

const inputFiles = vi.hoisted(() => ({ fetched: [] as unknown[], fail: null as string | null }));
vi.mock('./input-files', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./input-files')>()),
  fetchInputFiles: vi.fn(async (args: { commandId: string; dir: string; files: unknown[] }) => {
    if (inputFiles.fail) throw new Error(inputFiles.fail);
    inputFiles.fetched.push({ commandId: args.commandId, dir: args.dir, files: args.files });
  }),
}));

let dir: string;
const savedConfigDir = process.env.RI_CONFIG_DIR;
const savedWorkDir = process.env.RI_WORK_DIR;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-handlers-'));
  scripts.runs = 0;
  inputFiles.fetched = [];
  inputFiles.fail = null;
  for (const fn of Object.values(runner)) fn.mockClear();
  runner.close.mockResolvedValue({ closed: true });
  runnerState.sessionInfo.clear();
  runnerState.harnessSessions.clear();
  runnerState.runningSessions.clear();
});
afterEach(() => {
  if (savedConfigDir === undefined) delete process.env.RI_CONFIG_DIR;
  else process.env.RI_CONFIG_DIR = savedConfigDir;
  if (savedWorkDir === undefined) delete process.env.RI_WORK_DIR;
  else process.env.RI_WORK_DIR = savedWorkDir;
  fs.rmSync(dir, { recursive: true, force: true });
});

const target = { homeUrl: 'http://home', homeId: 'home-1', homeName: 'Home', deviceName: 'Laptop', workerKey: 'k' };

function command(kind: WorkerCommand['kind'], payload: unknown, generation = 1, seq = 1): WorkerCommand {
  return {
    id: `cmd-${kind}-${seq}`,
    seq,
    kind,
    target: { executionId: 'exec-1', chatSessionId: 'chat-1', generation },
    actor: { source: 'human' },
    issuedAt: new Date().toISOString(),
    payload,
  };
}

async function setup(findInHistory?: (spec: unknown, message: string) => Promise<'found' | 'missing' | 'unknown'>) {
  const { CommandJournal } = await import('./command-journal');
  const { executionHandlers } = await import('./handlers');
  const journal = new CommandJournal('home-1', path.join(dir, 'commands.jsonl'));
  const handlers = executionHandlers({ journal, findInHistory: findInHistory as never });
  const ctx = (c: WorkerCommand) => ({ target, markStarted: () => journal.started(c.id) });
  return { journal, handlers, ctx };
}

const spec = { chatSessionId: 'chat-1', harness: 'claude', cwd: '/w', nativeSessionId: 'native-1' };

describe('recycle', () => {
  it('waits for earlier work, then records the acquired native identity before retiring the handle', async () => {
    const { journal, handlers, ctx } = await setup();
    const c = command('recycle', null);
    journal.received(c);
    runnerState.sessionInfo.set('chat-1', { harness: 'claude', cwd: '/w', permissionMode: 'ask', prePlanMode: null, nativeSessionId: 'native-new' });
    runnerState.runningSessions.add('chat-1');
    const result = handlers.recycle!.run(c, ctx(c));
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(runner.close).not.toHaveBeenCalled();
    runnerState.runningSessions.delete('chat-1');
    expect(await result).toMatchObject({ state: 'delivered' });
    expect(journal.get(c.id)?.notes.nativeSessionId).toBe('native-new');
    expect(runner.close).toHaveBeenCalledWith('chat-1');
  });

  it('leaves a tracked handle on close failure and refuses a later send if retrying the close fails', async () => {
    const { journal, handlers, ctx } = await setup();
    const c = command('recycle', null);
    journal.received(c);
    runnerState.harnessSessions.set('chat-1', {} as AgentSession);
    runnerState.sessionInfo.set('chat-1', { harness: 'claude', cwd: '/w', permissionMode: 'ask', prePlanMode: null,
      nativeSessionId: 'native-fast', selectionKey: sessionSelectionKey({ ...spec, serviceTier: 'fast' } as SessionSpec) });
    runner.close.mockResolvedValue({ closed: false, error: 'Could not stop the process' });
    const result = await handlers.recycle!.run(c, ctx(c));
    journal.finished(c.id, result);
    expect(result.state).toBe('failed');
    const next = command('send', { spec: { ...spec, serviceTier: 'default' }, message: 'hello', turnId: 'later', runId: null }, 1, 2);
    journal.received(next);
    expect(await handlers.send!.run(next, ctx(next))).toMatchObject({ state: 'failed', error: 'Could not stop the process' });
    expect(runner.send).not.toHaveBeenCalled();
    expect(runnerState.harnessSessions.has('chat-1')).toBe(true);
  });

  it('rechecks the placement after its idle wait and never closes work from a newer generation', async () => {
    const { journal, handlers, ctx } = await setup();
    const c = command('recycle', null);
    journal.received(c);
    runnerState.runningSessions.add('chat-1');
    const result = handlers.recycle!.run(c, ctx(c));
    journal.received(command('interrupt', null, 2, 2));
    expect(await result).toMatchObject({ state: 'stale' });
    expect(runner.close).not.toHaveBeenCalled();
    runnerState.runningSessions.delete('chat-1');
  });
});

describe('send', () => {
  it('journals transformed skill text and uses it to recover an accepted send after restart', async () => {
    const submitted = '/review inspect this';
    const { journal, handlers, ctx } = await setup();
    const c = command('send', { spec, message: '[[skill:review]] inspect this', selectedSkillNames: ['review'], turnId: 't', runId: null });
    journal.received(c);
    runner.send.mockImplementationOnce(async (request) => {
      request.beforeSend?.(submitted);
      return { status: 'delivered' };
    });
    expect(await handlers.send!.run(c, ctx(c))).toMatchObject({ state: 'delivered' });
    expect(journal.get(c.id)?.stage).toBe('started');

    // The worker stopped before the acknowledgement was journaled.
    const { CommandJournal } = await import('./command-journal');
    const { executionHandlers } = await import('./handlers');
    const reopened = new CommandJournal('home-1', path.join(dir, 'commands.jsonl'));
    expect(reopened.get(c.id)?.notes.submittedMessage).toBe(submitted);
    const findInHistory = vi.fn(async (spec: SessionSpec, message: string) => {
      void spec;
      return message === submitted ? 'found' as const : 'missing' as const;
    });
    const recovery = executionHandlers({ journal: reopened, findInHistory });
    runner.send.mockClear();
    expect(await recovery.send!.recover(c, 'started', ctx(c))).toMatchObject({ state: 'delivered', result: { reconciled: true } });
    expect(findInHistory).toHaveBeenCalledWith(expect.anything(), submitted);
    expect(runner.send).not.toHaveBeenCalled();
  });

  it('uses its journaled native identity for recovery even when its queued spec had none', async () => {
    const seen: unknown[] = [];
    const { journal, handlers, ctx } = await setup(async actual => { seen.push(actual); return 'found'; });
    const c = command('send', { spec: { ...spec, nativeSessionId: null }, message: 'hello', turnId: 't', runId: null });
    journal.received(c);
    journal.note(c.id, { nativeSessionId: 'native-acquired-on-worker' });
    expect(await handlers.send!.recover(c, 'started', ctx(c))).toMatchObject({ state: 'delivered' });
    expect(seen[0]).toMatchObject({ nativeSessionId: 'native-acquired-on-worker' });
    expect(runner.send).not.toHaveBeenCalled();
  });
  it('after a restart, counts as delivered when the message is in the native history, and never sends again', async () => {
    const { journal, handlers, ctx } = await setup(async () => 'found');
    const c = command('send', { spec, message: 'hello', turnId: 't', runId: null });
    journal.received(c);
    journal.started(c.id);
    expect(await handlers.send!.recover(c, 'started', ctx(c))).toMatchObject({ state: 'delivered' });
    expect(runner.send).not.toHaveBeenCalled();
  });

  it('after a restart, is uncertain when the message is missing or history can’t be checked', async () => {
    for (const found of ['missing', 'unknown'] as const) {
      const { handlers, ctx } = await setup(async () => found);
      const c = command('send', { spec, message: 'hello', turnId: 't', runId: null });
      expect(await handlers.send!.recover(c, 'started', ctx(c))).toMatchObject({ state: 'uncertain' });
    }
    expect(runner.send).not.toHaveBeenCalled();
  });

  it('received but never started is sent, since nothing went in', async () => {
    const { handlers, ctx } = await setup(async () => 'missing');
    const c = command('send', { spec, message: 'hello', turnId: 't', runId: null });
    expect(await handlers.send!.recover(c, 'received', ctx(c))).toMatchObject({ state: 'delivered' });
    expect(runner.send).toHaveBeenCalledOnce();
  });

  it('for a placement the home released is stale, and does nothing', async () => {
    const { journal, handlers, ctx } = await setup();
    journal.release('exec-1', 1);
    const c = command('send', { spec, message: 'released', turnId: 't', runId: null });
    journal.received(c);
    expect(await handlers.send!.recover(c, 'received', ctx(c))).toMatchObject({ state: 'stale' });
    expect(runner.send).not.toHaveBeenCalled();
  });

  it('from an earlier placement is stale, and does nothing', async () => {
    const { journal, handlers, ctx } = await setup();
    journal.received(command('interrupt', {}, 2, 1));
    const old = command('send', { spec, message: 'late', turnId: 't', runId: null }, 1, 2);
    expect(await handlers.send!.run(old, ctx(old))).toMatchObject({ state: 'stale' });
    expect(runner.send).not.toHaveBeenCalled();
  });
});

describe('a send with attached files', () => {
  const file = { fileName: '01a0d926-176a-7692-b128-cd01e081f348.png', originalName: 'photo.png', mimeType: 'image/png', size: 3, sha256: 'x' };
  const withFile = () => command('send', { spec, message: `look at [[file:${file.fileName}]]`, turnId: 't', runId: null, attachments: [file] });

  it("fetches them before anything goes in, and the harness gets this device's path", async () => {
    process.env.RI_WORK_DIR = path.join(dir, 'work');
    const { handlers, ctx } = await setup();
    const c = withFile();
    expect(await handlers.send!.run(c, ctx(c))).toMatchObject({ state: 'delivered' });
    expect(inputFiles.fetched).toEqual([{ commandId: c.id, dir: path.join(dir, 'work', 'attachments', 'home-1', 'chat-1'), files: [file] }]);
    const placed = `look at ${path.join(dir, 'work', 'attachments', 'home-1', 'chat-1', file.fileName)}`;
    expect(runner.send).toHaveBeenCalledWith(expect.objectContaining({ message: placed }));
  });

  it('places a file named in a goal, in the goal as in the message', async () => {
    process.env.RI_WORK_DIR = path.join(dir, 'work');
    const { handlers, ctx } = await setup();
    const words = `match [[file:${file.fileName}]]`;
    const c = command('send', { spec, message: words, turnId: 't', runId: null, attachments: [file], goal: { objective: words }, goalStatus: 'paused' });
    expect(await handlers.send!.run(c, ctx(c))).toMatchObject({ state: 'delivered' });
    const placed = `match ${path.join(dir, 'work', 'attachments', 'home-1', 'chat-1', file.fileName)}`;
    expect(runner.send).toHaveBeenCalledWith(expect.objectContaining({ message: placed, goal: { objective: placed }, goalStatus: 'paused' }));
  });

  it("fails without starting when a file can't be brought here", async () => {
    inputFiles.fail = "Couldn't fetch photo.png from Home: photo.png is no longer at home.";
    const { journal, handlers, ctx } = await setup();
    const c = withFile();
    journal.received(c);
    expect(await handlers.send!.run(c, ctx(c))).toEqual({ state: 'failed', error: inputFiles.fail });
    expect(journal.get(c.id)?.stage).toBe('received');
    expect(runner.send).not.toHaveBeenCalled();
  });

  it('after a restart, looks for the message as the harness got it', async () => {
    process.env.RI_WORK_DIR = path.join(dir, 'work');
    const looked: string[] = [];
    const { handlers, ctx } = await setup(async (_spec, message) => {
      looked.push(message);
      return 'found';
    });
    const c = withFile();
    expect(await handlers.send!.recover(c, 'started', ctx(c))).toMatchObject({ state: 'delivered' });
    expect(looked).toEqual([`look at ${path.join(dir, 'work', 'attachments', 'home-1', 'chat-1', file.fileName)}`]);
    expect(inputFiles.fetched).toEqual([]);
  });
});

describe('the setup script', () => {
  it('is never run again after a restart that caught it running', async () => {
    const { handlers, ctx } = await setup();
    const c = command('run_script', { script: 'setup', workspaceId: 'ws', command: 'make', worktreePath: dir, branchName: null });
    expect(await handlers.run_script!.recover(c, 'started', ctx(c))).toMatchObject({ state: 'uncertain' });
    expect(scripts.runs).toBe(0);
    expect(await handlers.run_script!.recover(c, 'received', ctx(c))).toMatchObject({ state: 'delivered' });
    expect(scripts.runs).toBe(1);
  });
});

describe('prepare', () => {
  it('reuses the worktree it noted before a restart, rather than making a second', async () => {
    const { journal, handlers, ctx } = await setup();
    // The agent's folder on this device, as the home sent it.
    const source = path.join(dir, 'source');
    fs.mkdirSync(source);
    (await import('./agent-folder')).setAgentFolders('home-1', [{ agentId: 'ws', sourcePath: source }]);

    const worktree = path.join(dir, 'made-before-the-crash');
    fs.mkdirSync(worktree);
    const c = command('prepare', {
      workspace: { id: 'ws', name: 'Demo', isGit: true, filesToCopy: [], baseBranch: 'main', cwd: '/home/demo' },
      chatSessionId: 'chat-1',
      label: null,
      baseBranch: null,
      prNumber: null,
      live: false,
    });
    journal.received(c);
    journal.started(c.id);
    journal.note(c.id, { worktreePath: worktree, branchName: 'demo/x', baseSha: 'abc', warning: null });
    const ack = await handlers.prepare!.recover(c, 'started', ctx(c));
    expect(ack).toMatchObject({ state: 'delivered', result: { worktreePath: worktree, branchName: 'demo/x' } });
  });

  it("fails without starting, saying which folder is gone, when the agent's folder here went since the home last checked", async () => {
    const { journal, handlers, ctx } = await setup();
    const source = path.join(dir, 'gone');
    (await import('./agent-folder')).setAgentFolders('home-1', [{ agentId: 'ws', sourcePath: source }]);
    const c = command('prepare', {
      workspace: { id: 'ws', name: 'Demo', isGit: true, filesToCopy: [], baseBranch: 'main', cwd: '/home/demo' },
      chatSessionId: 'chat-2',
      label: null,
      baseBranch: null,
      prNumber: null,
      live: false,
    });
    journal.received(c);
    const context = ctx(c);
    const ack = await handlers.prepare!.run(c, context);
    expect(ack).toEqual({ state: 'failed', error: `Demo's folder, ${source}, isn't there any more. Choose where it is now in Demo's Setup, under Folders.` });
    expect(journal.get(c.id)?.stage).toBe('received');
  });
});

describe('answering a prompt', () => {
  it('is stale when the prompt is no longer waiting', async () => {
    const { handlers, ctx } = await setup();
    const c = command('answer_pending_input', { requestId: 'r1', response: { allow: true } });
    expect(await handlers.answer_pending_input!.run(c, ctx(c))).toMatchObject({ state: 'stale' });
  });

  it("fails, saying why, when the runner refuses the command's actor", async () => {
    const { handlers, ctx } = await setup();
    runner.answerPendingInput.mockReturnValueOnce({ ok: false, refused: 'Only a person can approve a permission request.' });
    const c = { ...command('answer_pending_input', { requestId: 'r1', response: { allow: true } }), actor: { source: 'ai' as const, sessionId: 's' } };
    expect(await handlers.answer_pending_input!.run(c, ctx(c))).toEqual({
      state: 'failed',
      error: 'Only a person can approve a permission request.',
    });
    expect(runner.answerPendingInput).toHaveBeenCalledWith('chat-1', 'r1', { allow: true }, { source: 'ai', sessionId: 's' }, undefined);
  });

  it('passes the person’s Auto choice to the runner on the connected device', async () => {
    const { handlers, ctx } = await setup();
    runner.answerPendingInput.mockReturnValueOnce({ ok: true, pending: { kind: 'permission', requestId: 'r1', sessionId: 'chat-1', toolUseId: 'r1', toolName: 'Bash', input: {}, title: null, description: null, createdAt: '' } });
    const c = { ...command('answer_pending_input', { requestId: 'r1', response: { allow: true }, options: { enableAutoMode: true } }), actor: { source: 'human' as const } };
    expect(await handlers.answer_pending_input!.run(c, ctx(c))).toEqual({ state: 'delivered' });
    expect(runner.answerPendingInput).toHaveBeenCalledWith('chat-1', 'r1', { allow: true }, { source: 'human' }, { enableAutoMode: true });
  });
});

describe('stop, interrupt, stop a task', () => {
  it('are safe to repeat after a restart', async () => {
    const { handlers, ctx } = await setup();
    for (const kind of ['interrupt', 'stop', 'stop_task', 'clear_goal'] as const) {
      const c = command(kind, kind === 'stop_task' ? { taskId: 't1' } : {});
      expect(await handlers[kind]!.recover(c, 'started', ctx(c))).toMatchObject({ state: 'delivered' });
    }
    expect(runner.abort).toHaveBeenCalledOnce();
    expect(runner.close).toHaveBeenCalledOnce();
    expect(runner.stopTask).toHaveBeenCalledWith('chat-1', 't1');
  });
});


describe('native title commands', () => {
  it('starts generation without blocking the device command queue', async () => {
    const { handlers, ctx } = await setup();
    titleRunner.generateTitle.mockReturnValueOnce(new Promise(() => {}));
    const payload = { harness: 'claude', description: 'Plan a launch', fallbackPrompt: 'Title', fallbackModel: 'haiku', expectedRevision: 0, reuseExisting: true, truncateOnFailure: true };
    const c = command('generate_title', payload);
    expect(await handlers.generate_title!.run(c, ctx(c))).toEqual({ state: 'delivered' });
    expect(titleRunner.generateTitle).toHaveBeenCalledWith('chat-1', payload);
  });

  it('sends a revision with each native rename', async () => {
    const { handlers, ctx } = await setup();
    const c = command('set_title', { title: 'Manual name', revision: 3 });
    expect(await handlers.set_title!.run(c, ctx(c))).toEqual({ state: 'delivered' });
    expect(titleRunner.setTitle).toHaveBeenCalledWith('chat-1', 'Manual name', 3);
  });
});

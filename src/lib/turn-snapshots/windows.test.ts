import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installRunnerSink } from '@/lib/runner/sink';
import { runnerState } from '@/lib/runner/live-state';
import type { RunnerSignal } from '@/lib/runner/types';
import { _resetReservations, FolderReservedError, markStuck, release, reserve } from './reservations';
import { withLock } from './locks';
import { cleanUpSnapshots, listStores, madeAt } from './retention';
import { resolveUnits } from './roots';
import { captureUnit, openSnapshot, snapshotsDir, storeDir } from './store';
import type { TurnWindowReport } from './types';
import { _budgets, _resetWindows, beforeTurn, harnessClosed, hasOpenWindow, recoverWindows, streamTurnEnded, streamTurnStarted, turnAccepted, turnEnded, turnNotSent, whenSettled, type SessionFolders } from './windows';

let base: string;
let folder: string;
let reports: Map<string, TurnWindowReport[]>;
const saved = { root: process.env.RI_ROOT, work: process.env.RI_WORK_DIR, on: process.env.RI_TURN_SNAPSHOTS };
const put = (name: string, content: string) => fs.writeFileSync(path.join(folder, name), content);
const folders = (...more: string[]): SessionFolders => ({ harness: 'claude', roots: [{ path: folder, label: null }, ...more.map((each) => ({ path: each, label: path.basename(each) }))] });
const turn = (turnId: string) => ({ turnId, sourceEventId: `event-${turnId}`, runId: null });
const last = (chat: string) => reports.get(chat)!.at(-1)!;
/** Every window's last report, in the order they opened. */
const all = (chat: string) => [...new Map(reports.get(chat)!.map((report) => [report.id, report])).values()];
const until = async (check: () => boolean) => { while (!check()) await new Promise((resolve) => setTimeout(resolve, 5)); };
const names = (window: TurnWindowReport) => window.roots[0]!.changes!.first.map((file) => `${file.status} ${file.path}`);

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-win-')));
  folder = path.join(base, 'project');
  fs.mkdirSync(folder);
  put('a.txt', 'a');
  process.env.RI_ROOT = path.join(base, 'home');
  process.env.RI_WORK_DIR = path.join(base, 'work');
  delete process.env.RI_TURN_SNAPSHOTS;
  reports = new Map();
  installRunnerSink({
    writer: { write: async () => true },
    signal: (chat: string, signal: RunnerSignal) => {
      if (signal.type === 'turn_window') reports.set(chat, [...(reports.get(chat) ?? []), signal.window]);
    },
  });
  _resetWindows();
  _resetReservations();
});
afterEach(async () => {
  for (const chat of reports.keys()) await whenSettled(chat);
  runnerState.backgroundTasks.clear();
  for (const [key, value] of [['RI_ROOT', saved.root], ['RI_WORK_DIR', saved.work], ['RI_TURN_SNAPSHOTS', saved.on]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(base, { recursive: true, force: true });
});

describe('a turn', () => {
  it('has a picture on each side, reports the same window each time, and starts the next one fresh', async () => {
    put('mine.txt', 'here before the turn');
    await beforeTurn('chat', turn('t1'), folders());
    expect(reports.size).toBe(0);
    turnAccepted('chat', 't1', 'native-1');
    put('a.txt', 'changed by a shell');
    put('b.txt', 'new');
    turnEnded('chat', 't1', 'completed');
    expect(last('chat')).toMatchObject({ state: 'closing', end: 'finished' });
    await whenSettled('chat');
    const seen = reports.get('chat')!;
    expect(new Set(seen.map((window) => window.id)).size).toBe(1);
    expect(seen.map((window) => window.revision)).toEqual([1, 2, 3]);
    const window = last('chat');
    expect(window).toMatchObject({ state: 'closed', openedBy: 'message', end: 'finished', turns: [{ turnId: 't1', sourceEventId: 'event-t1', nativeMessageId: 'native-1', outcome: 'completed' }], sharedWith: [], backgroundTasks: 0 });
    expect(names(window)).toEqual(['modified a.txt', 'added b.txt']);

    put('c.txt', 'by the person, between turns');
    await beforeTurn('chat', turn('t2'), folders());
    turnAccepted('chat', 't2', null);
    turnEnded('chat', 't2', 'stopped');
    await whenSettled('chat');
    expect(last('chat')).toMatchObject({ end: 'stopped' });
    expect(last('chat').id).not.toBe(window.id);
    expect(names(last('chat'))).toEqual([]);
    expect(fs.readdirSync(path.join(snapshotsDir(), 'open'))).toEqual([]);
  });

  it('covers every message folded into it, and ends only when all of them and the harness have', async () => {
    await beforeTurn('chat', turn('t1'), folders());
    turnAccepted('chat', 't1', null);
    streamTurnStarted('chat', 'native-turn', false, folders());
    put('one.txt', '1');
    await beforeTurn('chat', turn('t2'), folders());
    turnAccepted('chat', 't2', null);
    turnEnded('chat', 't1', 'completed');
    put('two.txt', '2');
    turnEnded('chat', 't2', 'completed');
    expect(last('chat').state).toBe('open');
    put('three.txt', '3');
    streamTurnEnded('chat');
    await whenSettled('chat');
    expect(last('chat')).toMatchObject({ state: 'closed', nativeTurnIds: ['native-turn'] });
    expect(last('chat').turns.map((each) => each.turnId)).toEqual(['t1', 't2']);
    expect(names(last('chat'))).toEqual(['added one.txt', 'added three.txt', 'added two.txt']);
  });

  it('leaves nothing between a turn and one the harness starts as it ends', async () => {
    await beforeTurn('chat', turn('t1'), folders());
    turnAccepted('chat', 't1', null);
    put('one.txt', '1');
    turnEnded('chat', 't1', 'completed');
    streamTurnStarted('chat', 'next', true, folders());
    // Before either picture can be done.
    put('two.txt', '2');
    await until(() => all('chat').some((window) => window.openedBy === 'harness'));
    put('three.txt', '3');
    streamTurnEnded('chat');
    await whenSettled('chat');
    const [first, second] = all('chat');
    expect(second!.roots[0]!.before).toEqual({ ...first!.roots[0]!.after, when: 'after_start' });
    expect([...names(first!), ...names(second!)].sort()).toEqual(['added one.txt', 'added three.txt', 'added two.txt']);
  });

  it('makes a message that arrives during the closing picture wait for it', async () => {
    await beforeTurn('chat', turn('t1'), folders());
    turnAccepted('chat', 't1', null);
    put('one.txt', '1');
    turnEnded('chat', 't1', 'completed');
    await beforeTurn('chat', turn('t2'), folders());
    expect(last('chat').state).toBe('closed');
    turnAccepted('chat', 't2', null);
    put('two.txt', '2');
    turnEnded('chat', 't2', 'completed');
    await whenSettled('chat');
    expect(names(last('chat'))).toEqual(['added two.txt']);
  });

  it('gives up on a closing picture that takes too long, and says so on the turn it was for', async () => {
    await beforeTurn('chat', turn('t1'), folders());
    turnAccepted('chat', 't1', null);
    put('one.txt', '1');
    // The folder stays locked by another picture for as long as this test says.
    let finish = () => {};
    const held = withLock(`unit:${last('chat').roots[0]!.unit}`, 'exclusive', () => new Promise<void>((resolve) => { finish = resolve; }));
    turnEnded('chat', 't1', 'completed');
    _budgets({ baselineMs: 150 });
    const started = Date.now();
    await beforeTurn('chat', turn('t2'), folders());
    expect(Date.now() - started).toBeLessThan(2_000);
    turnAccepted('chat', 't2', null);
    put('two.txt', '2');
    finish();
    await held;
    turnEnded('chat', 't2', 'completed');
    await whenSettled('chat');
    const both = [...new Map(reports.get('chat')!.map((window) => [window.id, window])).values()];
    expect(both.map((window) => [window.state, window.roots[0]!.before.status, window.roots[0]!.after])).toEqual([
      ['closed', 'taken', { status: 'unavailable', reason: 'timed_out' }],
      ['closed', 'unavailable', { status: 'unavailable', reason: 'no_start' }],
    ]);
    expect(fs.readdirSync(path.join(snapshotsDir(), 'open'))).toEqual([]);
  });

  it('is dropped when its message never reached the harness, unless another did', async () => {
    await beforeTurn('chat', turn('t1'), folders());
    turnNotSent('chat', 't1');
    expect(hasOpenWindow('chat')).toBe(false);
    expect(reports.size).toBe(0);
    await Promise.all([beforeTurn('chat', turn('t2'), folders()), beforeTurn('chat', turn('t3'), folders())]);
    turnNotSent('chat', 't2');
    turnAccepted('chat', 't3', null);
    turnEnded('chat', 't3', 'failed');
    await whenSettled('chat');
    expect(last('chat')).toMatchObject({ end: 'failed', turns: [{ turnId: 't3', outcome: 'failed' }] });
  });

  it('started by the harness says its picture is from just after the start', async () => {
    streamTurnStarted('chat', 'n1', true, folders());
    await expect.poll(() => reports.get('chat')?.length, { timeout: 5000 }).toBe(1);
    put('woken.txt', 'x');
    streamTurnEnded('chat');
    await whenSettled('chat');
    expect(last('chat')).toMatchObject({ openedBy: 'harness', turns: [], state: 'closed' });
    expect(last('chat').roots[0]!.before).toMatchObject({ status: 'taken', when: 'after_start' });
    expect(names(last('chat'))).toEqual(['added woken.txt']);
  });

  it('records background tasks still running, and other chats at work in the same folder', async () => {
    fs.mkdirSync(path.join(folder, 'inner'));
    await beforeTurn('chat', turn('t1'), folders());
    turnAccepted('chat', 't1', null);
    await beforeTurn('other', turn('o1'), { harness: 'codex', roots: [{ path: path.join(folder, 'inner'), label: null }] });
    turnAccepted('other', 'o1', null);
    runnerState.backgroundTasks.set('chat', new Set(['task']));
    turnEnded('chat', 't1', 'completed');
    turnEnded('other', 'o1', 'completed');
    await Promise.all([whenSettled('chat'), whenSettled('other')]);
    expect(last('chat')).toMatchObject({ backgroundTasks: 1, sharedWith: ['other'] });
    expect(last('other')).toMatchObject({ backgroundTasks: 0, sharedWith: ['chat'] });
  });

  it('ends with the harness when it is closed mid-turn', async () => {
    await beforeTurn('chat', turn('t1'), folders());
    turnAccepted('chat', 't1', null);
    put('half.txt', 'half');
    harnessClosed('chat');
    turnEnded('chat', 't1', 'failed');
    await whenSettled('chat');
    expect(last('chat')).toMatchObject({ end: 'closed', state: 'closed' });
    expect(names(last('chat'))).toEqual(['added half.txt']);
  });
});

describe('when there is no picture', () => {
  it('sends the message anyway past the budget, and says so', async () => {
    _resetWindows({ baselineMs: 1 });
    await beforeTurn('chat', turn('t1'), folders());
    turnAccepted('chat', 't1', null);
    turnEnded('chat', 't1', 'completed');
    await whenSettled('chat');
    expect(last('chat').roots[0]).toMatchObject({ before: { status: 'unavailable', reason: 'timed_out' }, after: { status: 'unavailable', reason: 'no_start' }, changes: null });
  });

  it('says which linked folder is missing, and still covers the others', async () => {
    await beforeTurn('chat', turn('t1'), folders(path.join(base, 'gone')));
    turnAccepted('chat', 't1', null);
    put('a.txt', 'b');
    turnEnded('chat', 't1', 'completed');
    await whenSettled('chat');
    const [own, linked] = last('chat').roots;
    expect(own!.changes!.files).toBe(1);
    expect(linked).toMatchObject({ label: 'gone', before: { status: 'unavailable', reason: 'folder_missing' }, changes: null });
  });

  it('says so when the computer has no Git', async () => {
    const saved = process.env.PATH;
    process.env.PATH = base;
    try {
      await beforeTurn('chat', turn('t1'), folders());
      turnAccepted('chat', 't1', null);
      turnEnded('chat', 't1', 'completed');
      await whenSettled('chat');
    } finally {
      process.env.PATH = saved;
    }
    expect(last('chat').roots).toMatchObject([{ label: null, before: { status: 'unavailable', reason: 'no_git' }, changes: null }]);
  });

  it('never claims an end when the folder went away, or the process did', async () => {
    await beforeTurn('chat', turn('t1'), folders());
    turnAccepted('chat', 't1', null);
    fs.renameSync(folder, `${folder}-moved`);
    turnEnded('chat', 't1', 'completed');
    await whenSettled('chat');
    expect(last('chat').roots[0]).toMatchObject({ after: { status: 'unavailable', reason: 'folder_missing' }, changes: null });
    fs.renameSync(`${folder}-moved`, folder);

    await beforeTurn('chat', turn('t2'), folders());
    turnAccepted('chat', 't2', null);
    put('a.txt', 'written before the crash');
    const open = last('chat');
    _resetWindows(); // The process is gone, and so is everything it held.
    expect(recoverWindows()).toBe(1);
    expect(last('chat')).toMatchObject({ id: open.id, state: 'closed', end: 'interrupted' });
    expect(last('chat').revision).toBeGreaterThan(open.revision);
    expect(last('chat').roots[0]).toMatchObject({ before: { status: 'taken' }, after: { status: 'unavailable', reason: 'interrupted' }, changes: null });
    expect(recoverWindows()).toBe(0);
  });

  it('does nothing at all when switched off, or for a chat with no folders', async () => {
    await beforeTurn('main', turn('m'), null);
    process.env.RI_TURN_SNAPSHOTS = '0';
    await beforeTurn('chat', turn('t1'), folders());
    turnAccepted('chat', 't1', null);
    turnEnded('chat', 't1', 'completed');
    expect(reports.size).toBe(0);
    expect(fs.existsSync(path.join(base, 'work'))).toBe(false);
  });
});

describe('a restore in the same folder', () => {
  it('holds a message until it is done, and refuses it when the restore needs a person', async () => {
    reserve('op', [path.join(folder, 'inside')]);
    let sent = false;
    const sending = beforeTurn('chat', turn('t1'), folders()).then(() => { sent = true; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent).toBe(false);
    release('op');
    await sending;
    turnNotSent('chat', 't1');

    reserve('op2', [folder]);
    const refused = beforeTurn('chat', turn('t2'), folders());
    markStuck('op2');
    await expect(refused).rejects.toBeInstanceOf(FolderReservedError);
    await expect(beforeTurn('elsewhere', turn('t3'), { harness: 'claude', roots: [{ path: base + '-other', label: null }] })).resolves.toBeUndefined();
  });
});

describe('keeping and clearing up', () => {
  it('removes old and oversized turns, never an active restore, and leaves the rest whole', async () => {
    const run = async (id: string, content: string) => {
      await beforeTurn('chat', turn(id), folders());
      turnAccepted('chat', id, null);
      put('a.txt', content);
      turnEnded('chat', id, 'completed');
      await whenSettled('chat');
      return last('chat');
    };
    const first = await run('t1', 'one');
    const second = await run('t2', 'two');
    const root = second.roots[0]!;
    const unit = (await resolveUnits([{ path: folder, label: null }])).units[0]!;
    // Made long ago, by its id, and still needed.
    const oldRestore = '018c0000-0000-7000-8000-000000000001';
    const recovery = await captureUnit(unit, { ref: `refs/ri/restores/${oldRestore}/${unit.unit}/before`, when: 'before_turn' });
    expect(madeAt(first.id)).toBeGreaterThan(Date.now() - 60_000);

    expect((await cleanUpSnapshots({ active: new Set([oldRestore]) })).removed).toBe(0);
    await openSnapshot(root.store, (first.roots[0]!.before as { id: string }).id);
    // Everything but the restore goes when nothing may be kept.
    expect((await cleanUpSnapshots({ keepBytes: 0, active: new Set([oldRestore]) })).removed).toBe(4);
    await openSnapshot(root.store, recovery.id);
    // And the next turn still works from what is left.
    const third = await run('t3', 'three');
    expect(names(third)).toEqual(['modified a.txt']);

    await cleanUpSnapshots({ keepMs: -60_000 });
    expect(listStores()).toEqual([]);
    expect(names(await run('t4', 'four'))).toEqual(['modified a.txt']);
  });

  it('keeps a store it can\'t list the pictures of', async () => {
    const { units: [unit] } = await resolveUnits([{ path: folder, label: null }]);
    const taken = await captureUnit(unit!, { ref: `refs/ri/turns/${uuidv7()}/${unit!.unit}/before`, when: 'before_turn' });
    const refs = path.join(storeDir(unit!.store), 'HEAD');
    const head = fs.readFileSync(refs);
    fs.rmSync(refs);
    expect(await cleanUpSnapshots()).toEqual({ removed: 0, bytes: 0 });
    fs.writeFileSync(refs, head);
    await openSnapshot(unit!.store, taken.id);
  });

  it('keeps a store that a turn began using while it was being cleared', async () => {
    const { units: [unit] } = await resolveUnits([{ path: folder, label: null }]);
    const old = '018c0000-0000-7000-8000-000000000001';
    const taken = await captureUnit(unit!, { ref: `refs/ri/turns/${old}/${unit!.unit}/before`, when: 'before_turn' });
    let free = () => {};
    const held = withLock(`store:${unit!.store}`, 'shared', () => new Promise<void>((resolve) => { free = resolve; }));
    const clearing = cleanUpSnapshots();
    const git = (...args: string[]) => execFileSync('git', args, { cwd: storeDir(unit!.store), encoding: 'utf8' });
    for (const until = Date.now() + 5_000; Date.now() < until && git('for-each-ref', 'refs/ri/turns'); ) await new Promise((resolve) => setTimeout(resolve, 10));
    git('update-ref', `refs/ri/turns/${uuidv7()}/${unit!.unit}/before`, taken.id);
    free();
    await Promise.all([held, clearing]);
    await openSnapshot(unit!.store, taken.id);
  });
});

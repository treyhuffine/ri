import { describe, expect, it } from 'vitest';
import type { BlockerView, RestorePreview, RestoreView, TurnChangesList, TurnChangesView } from '@/lib/turn-changes/view';
import { CONFLICT_REASONS, ROOT_PROBLEMS } from '@/lib/turn-snapshots/restore-types';
import { SNAPSHOT_PROBLEMS, UNCOVERED_REASONS } from '@/lib/turn-snapshots/types';
import { pictureTurn, restorePoint } from './picture-turn';
import { blockersTitle, blockerText, changedAgainLine, CONFLICT, FILE_STATE, FOLDER_PROBLEM, leftOutText, MISSING, momentText, planNotes, restoreLine, turnNotes } from './words';

const restore = (more: Partial<RestoreView>): RestoreView => ({ id: 'r', at: '2026-10-19T12:00:00Z', turnId: 't', undoes: null, state: 'done', problem: null, fileCount: 2, files: [], canUndo: true, ...more });
const preview = (more: Partial<RestorePreview> = {}, root: Partial<RestorePreview['plan']['roots'][number]> = {}): RestorePreview => ({
  requestId: 'q', blockers: [], queued: 0,
  plan: { hash: 'h', status: 'ready', unknownTurns: 0, roots: [{ unit: 'u', store: 's', path: '/p', label: null, kind: 'git', problem: null, fileCount: 1, files: [], conflictCount: 0, conflicts: [], kept: { count: 0, examples: [] }, lost: { count: 0, examples: [] }, commitsStay: false, branch: null, ...root }] },
  ...more,
});

describe('what a turn says', () => {
  it('names everything it left out in one sentence, or says nothing', () => {
    expect(leftOutText({})).toBeNull();
    expect(leftOutText({ ignored: 4 })).toBe('Not included: files Git ignores.');
    expect(leftOutText({ ignored: 4, secret: 1, nested_repository: 2 })).toBe('Not included: files Git ignores, 1 file that may hold secrets and 2 repositories inside this one.');
  });

  it('never says a shared or unfinished turn was all the agent', () => {
    const turn = { messages: ['a', 'b'], shared: true, backgroundTasks: 2, folders: [{ startedLate: true }] } as TurnChangesView;
    expect(turnNotes(turn)).toEqual([
      'The agent was still working when the later message came, so this covers 2 messages. Restoring goes back to before the first.',
      expect.stringContaining('some of these changes may be from that chat'),
      expect.stringMatching(/^2 background tasks were still running/),
      expect.stringMatching(/first moments may be missing\. It can't be restored to before\.$/),
    ]);
    expect(turnNotes(turn, true).at(-1)).toMatch(/Restoring goes back to before the last message\.$/);
  });
});

describe('what a restore says before it runs', () => {
  it('says what stays, and only when something does', () => {
    expect(planNotes(preview(), 0)).toEqual([]);
    expect(planNotes(preview())).toEqual([expect.stringContaining('while the agent was working go back too')]);
    expect(planNotes(preview(), 2)[1]).toMatch(/^This turn covers 2 messages/);
    expect(planNotes(preview({}, { lost: { count: 3, examples: ['.env', 'local.db'] } }), 0)).toEqual(["3 things Ri doesn't record are gone since then and can't come back this way: .env, local.db and 1 more."]);
    expect(planNotes(preview({ queued: 1 }, { kept: { count: 1, examples: [] }, commitsStay: true, files: [{ path: 'a', action: 'write', from: null, to: null, staged: true }] }), 0)).toEqual([
      '1 other change made since then stays as it is.', 'Commits stay. Restored files show up as uncommitted changes.', 'Staged changes stay staged.', '1 queued message will still be sent.',
    ]);
  });

  it('says which branch stays checked out, when that changed', () => {
    expect(planNotes(preview({}, { branch: 'week-view', commitsStay: true }), 0)).toEqual(['The branch week-view stays checked out.', 'Commits stay. Restored files show up as uncommitted changes.']);
  });

  it('names what is in the way, and whether to stop it or wait', () => {
    const own: BlockerView = { kind: 'chat', chatSessionId: 'me', doing: 'working' };
    const other: BlockerView = { kind: 'chat', chatSessionId: 'you', doing: 'background_tasks', chatName: 'Fix the importer' };
    const git: BlockerView = { kind: 'operation', what: 'committing' };
    expect(blockerText(own, 'me')).toBe('This chat is still working.');
    expect(blockerText(other, 'me')).toBe('The chat "Fix the importer" still has background tasks running.');
    expect(blockersTitle([own, git])).toBe('Stop these first, or wait');
    expect(blockersTitle([git])).toBe('Wait for this to finish');
    const terminal = (terminalIn: BlockerView['terminalIn']): BlockerView => ({ kind: 'terminal', command: 'npm', ownerId: 'o', terminalIn });
    expect(['this_chat' as const, { chat: 'Fix the importer' }, { agent: 'Calendar' }, null].map((where) => blockerText(terminal(where), 'me'))).toEqual([
      'A terminal in this chat is running npm.', 'A terminal in the chat "Fix the importer" is running npm.', 'A terminal of the agent "Calendar" is running npm.', 'A terminal is running npm.',
    ]);
  });
});

describe('what a restore says after it', () => {
  it('says what happened in the chat, never a restore that did not finish as one that did', () => {
    const at = '2026-10-19T12:00:00Z';
    expect(restoreLine(restore({}), at)).toBe(`Restored 2 files to before ${momentText(at)}`);
    expect(restoreLine(restore({ turnId: null, undoes: 'x', fileCount: 1 }), null)).toBe('Undid a restore of 1 file');
    expect(restoreLine(restore({ state: 'put_back' }), at)).toBe("The restore didn't finish. Every file is as it was.");
    expect(restoreLine(restore({ state: 'kept' }), at)).toMatch(/^Partly restored/);
    expect(restoreLine(restore({ state: null }), at)).toBe('Restoring files…');
    expect(restoreLine(restore({ state: 'kept', fileCount: 0 }), at)).toBe('No files were restored.');
  });

  it('says which files are no longer as they were restored', () => {
    const again = (path: string) => ({ path, label: null, state: 'changed_by_someone' as const });
    expect(changedAgainLine(restore({}))).toBeNull();
    expect(changedAgainLine(restore({ files: [again('a.ts')] }))).toBe("Something changed a.ts again right after, so it isn't as it was then.");
    expect(changedAgainLine(restore({ files: ['a', 'b', 'c', 'd'].map(again) }))).toContain('changed a, b, c and 1 more again');
    // One that didn't finish lists its files itself.
    expect(changedAgainLine(restore({ state: 'needs_attention', files: [again('a.ts')] }))).toBeNull();
  });
});

it('has words for every reason a device can give, in the voice of the app', () => {
  const said = [
    ...SNAPSHOT_PROBLEMS.map((reason) => MISSING[reason]), ...CONFLICT_REASONS.map((reason) => CONFLICT[reason]), ...ROOT_PROBLEMS.map((reason) => FOLDER_PROBLEM[reason]),
    ...UNCOVERED_REASONS.map((reason) => leftOutText({ [reason]: 1 })), ...Object.values(FILE_STATE),
  ];
  for (const text of said) {
    expect(text).toBeTruthy();
    expect(text).not.toMatch(/[—–;]|workspace|execution/i);
  }
});

it('finds the turn whose pictures an undo of an undo came from', () => {
  const list = { turns: [{ id: 't' }], restores: [restore({ id: 'c', turnId: null, undoes: 'b' }), restore({ id: 'b', turnId: null, undoes: 'a' }), restore({ id: 'a' })] } as unknown as TurnChangesList;
  expect(pictureTurn(list, { undoes: 'c' })?.id).toBe('t');
  expect(pictureTurn(list, { undoes: 'gone' })).toBeNull();
  expect(pictureTurn({ ...list, restores: [restore({ id: 'x', turnId: null, undoes: 'x' })] }, { undoes: 'x' })).toBeNull();
});

it('restores a turn the agent started by itself to before the message that led to it', () => {
  const turn = (id: string, startedLate: boolean) => ({ id, folders: [{ startedLate }] }) as TurnChangesView;
  const turns = [turn('woken again', true), turn('woken', true), turn('asked', false), turn('earlier', false)];
  const list = { turns, restores: [] } as unknown as TurnChangesList;
  expect(turns.map((each) => restorePoint(list, each)?.id)).toEqual(['asked', 'asked', 'asked', 'earlier']);
  expect(restorePoint({ ...list, turns: turns.slice(0, 2) }, turns[0]!)).toBeNull();
});

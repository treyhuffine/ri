import { describe, expect, it } from 'vitest';
import type { BlockerView, RestorePreview, RestoreView, TurnChangesList, TurnChangesView } from '@/lib/turn-changes/view';
import { CONFLICT_REASONS, ROOT_PROBLEMS } from '@/lib/turn-snapshots/restore-types';
import { SNAPSHOT_PROBLEMS, UNCOVERED_REASONS } from '@/lib/turn-snapshots/types';
import { pictureTurn } from './picture-turn';
import { blockersTitle, blockerText, CONFLICT, conversationLine, conversationText, FILE_STATE, FOLDER_PROBLEM, leftOutText, MISSING, momentText, planNotes, restoreLine, turnNotes } from './words';

const restore = (more: Partial<RestoreView>): RestoreView => ({ id: 'r', at: '2026-10-19T12:00:00Z', turnId: 't', undoes: null, state: 'done', problem: null, fileCount: 2, files: [], canUndo: true, conversation: null, ...more });
const preview = (more: Partial<RestorePreview> = {}, root: Partial<RestorePreview['plan']['roots'][number]> = {}): RestorePreview => ({
  requestId: 'q', harness: 'codex', blockers: [], conversation: { supported: false, reason: 'harness' }, queued: 0,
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
      expect.stringContaining('first moments may be missing'),
    ]);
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

  it('gives the reason the conversation stays, by the harness it runs on', () => {
    expect(conversationText(preview(), false)).toBe("The conversation stays as it is, because Ri can't take a conversation back in Codex. Your next message tells the agent that files were restored.");
    expect(conversationText(preview(), true)).not.toContain('Codex');
    expect(conversationText(preview({ conversation: { supported: true, stopsBackgroundTasks: false } }), false)).not.toContain('because');
  });

  it('names what is in the way, and whether to stop it or wait', () => {
    const own: BlockerView = { kind: 'chat', chatSessionId: 'me', doing: 'working' };
    const other: BlockerView = { kind: 'chat', chatSessionId: 'you', doing: 'background_tasks', chatName: 'Fix the importer' };
    const git: BlockerView = { kind: 'operation', what: 'committing' };
    expect(blockerText(own, 'me')).toBe('This chat is still working.');
    expect(blockerText(other, 'me')).toBe('The chat "Fix the importer" still has background tasks running.');
    expect(blockersTitle([own, git])).toBe('Stop these first, or wait');
    expect(blockersTitle([git])).toBe('Wait for this to finish');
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
    expect(restoreLine(restore({ fileCount: 0, conversation: { status: 'rewound', nativeSessionId: 'n' } }), at)).toBe('Took the conversation back. Files stayed as they are.');
  });

  it("keeps the conversation's own outcome apart from the files'", () => {
    expect(conversationLine(restore({}))).toBeNull();
    expect(conversationLine(restore({ conversation: { status: 'rewound', nativeSessionId: 'n' } }))).toBe('The conversation went back too.');
    expect(conversationLine(restore({ conversation: { status: 'failed', uncertain: true, message: 'It timed out.' } }))).toMatch(/^Ri couldn't confirm/);
    expect(conversationLine(restore({ conversation: { status: 'failed', uncertain: false, message: 'It refused.' } }))).toBe('The conversation stayed as it is. It refused.');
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

import type { ChatEventRecord } from '@/db/types';
import type { FileDiff } from '@/lib/turn-snapshots/store';
import type { ChangedFile } from '@/lib/turn-snapshots/types';
import type { PlanConflict, PlannedFile } from '@/lib/turn-snapshots/restore-types';
import { FILES_RESTORED_EVENT, type BlockerView, type RestorePreview, type RestoreView, type TurnChangesList, type TurnChangesView } from '@/lib/turn-changes/view';
import { event, NOW } from './fixtures';

const UNIT = 'a'.repeat(16);
const NOTES = 'b'.repeat(16);
const minutesAgo = (minutes: number) => new Date(Date.parse(NOW) - minutes * 60_000).toISOString();
/** Stands in for a file's content. The first digits say which. */
const content = (n: number) => String(n).padStart(40, '0');

const changed = (path: string, status: ChangedFile['status'], additions: number, deletions: number, more: Partial<ChangedFile> = {}): ChangedFile =>
  ({ path, status, additions, deletions, binary: false, ...more });
const folder = (files: ChangedFile[], more: Partial<TurnChangesView['folders'][number]> = {}): TurnChangesView['folders'][number] => ({
  unit: UNIT, label: null, missing: null, startedLate: false, uncovered: { ignored: 3 }, ...more,
  changes: more.missing ? null : { files: files.length, uncounted: false, first: files.slice(0, 8), additions: files.reduce((n, f) => n + f.additions, 0), deletions: files.reduce((n, f) => n + f.deletions, 0) },
});
const turn = (id: string, at: number, folders: TurnChangesView['folders'], more: Partial<TurnChangesView> = {}): TurnChangesView => ({
  id, anchorEventId: `${id}-end`, state: 'closed', end: 'finished', startedAt: minutesAgo(at), endedAt: minutesAgo(at - 3),
  messages: [`${id}-ask`], byItself: false, backgroundTasks: 0, shared: false, folders, ...more,
});

const FIRST = [changed('src/calendar/week-view.tsx', 'modified', 4, 2), changed('src/calendar/local-day.ts', 'added', 6, 0), changed('src/calendar/utc-day.ts', 'deleted', 0, 5)];
const SECOND = [changed('src/calendar/week-view.tsx', 'modified', 2, 1), changed('docs/calendar.md', 'modified', 3, 0)];

const WEEK_VIEW: FileDiff = { binary: false, truncated: false, hunks: [{ oldStart: 12, oldLines: 5, newStart: 12, newLines: 7, lines: [
  { kind: 'ctx', text: 'export function groupByDay(events: Event[]) {' },
  { kind: 'del', text: '  return groupBy(events, (event) => event.start.slice(0, 10));' },
  { kind: 'add', text: '  // An event belongs to the day it starts on where you are.' },
  { kind: 'add', text: '  return groupBy(events, (event) => localDay(event.start));' },
  { kind: 'ctx', text: '}' },
] }] };
const other = (path: string, status: ChangedFile['status']): FileDiff => ({ binary: false, truncated: false, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [
  { kind: status === 'deleted' ? 'del' : 'add', text: path.endsWith('.md') ? 'Events show on the day they start where you are.' : 'export const localDay = (at: string) => new Date(at).toLocaleDateString();' },
] }] });

/** The events of the example chat: two finished turns with their invisible ends. */
export function turnChangesEvents(state: string): ChatEventRecord[] {
  const at = (id: string, minutes: number, source: ChatEventRecord['source'], more: Partial<ChatEventRecord>) => event(source, { id, createdAt: minutesAgo(minutes), updatedAt: minutesAgo(minutes), ...more });
  if (state === 'by-itself') {
    return [
      at('one-ask', 20, 'user', { role: 'user', content: 'Late events land on the next day in the week view. Plan the fix, then get it done.' }),
      at('one-reply', 17, 'agent', { content: 'Events are grouped by the UTC day. I\'ll group them by your local day, then update the docs.' }),
      at('one-end', 17, 'result', { content: 'end_turn' }),
      at('two-reply', 9, 'agent', { content: 'Done. Events show on the day they start where you are, and the calendar page says so.' }),
      at('two-end', 9, 'result', { content: 'end_turn' }),
    ];
  }
  return [
    at('one-ask', 20, 'user', { role: 'user', content: 'Late events land on the next day in the week view. Can you fix it?' }),
    at('one-edit', 18, 'tool_call', { toolName: 'Edit', toolInput: { file_path: 'src/calendar/week-view.tsx', old_string: 'event.start.slice(0, 10)', new_string: 'localDay(event.start)' }, externalToolCallId: 'one' }),
    at('one-reply', 17, 'agent', { content: 'Fixed. Events were grouped by the UTC day, and now they use your local day.' }),
    at('one-end', 17, 'result', { content: 'end_turn' }),
    at('two-ask', 12, 'user', { role: 'user', content: 'Start weeks on Monday too, and say so in the docs.' }),
    at('two-reply', 9, 'agent', { content: state === 'incomplete' ? 'Weeks start on Monday now. I ran the codemod for the rest.' : 'Weeks start on Monday now, and the calendar page says so.' }),
    at('two-end', 9, 'result', { content: 'end_turn' }),
  ];
}

export const FORK_CHAT_ID = 'gallery-fork';
/** The same chat, then what was said in a fork made from before its second message. */
export function forkEvents(state: string): ChatEventRecord[] {
  const own = (id: string, source: ChatEventRecord['source'], more: Partial<ChatEventRecord>) => event(source, { id, sessionId: FORK_CHAT_ID, ...more });
  return [...turnChangesEvents(state), ...(state !== 'started' ? [] : [
    own('three-ask', 'user', { role: 'user', content: 'Start weeks on the day set in the calendar settings instead.' }),
    own('three-reply', 'agent', { content: 'Done. Weeks start on the day chosen in the calendar settings.' }),
  ])];
}

/** Stands for the chat that has what a changed message replaced. */
export const EARLIER_CHAT_ID = 'gallery-earlier';
/** Change one of the example chat's messages as a Home does: it and what came after go, and the new one takes their place, with an answer. Returns what went. */
export function changeMessage(events: ChatEventRecord[], replaces: string, id: string, content: string): ChatEventRecord[] {
  const gone = events.splice(Math.max(0, events.findIndex((each) => each.id === replaces)));
  events.push(Object.assign(event('user', { id, role: 'user', content, createdAt: minutesAgo(1) }), { earlierVersion: EARLIER_CHAT_ID }),
    event('agent', { id: `${id}-reply`, createdAt: minutesAgo(0), content: 'Done. I went on from your message as it is now.' }));
  return gone;
}

/** An in-memory device for the turn changes example. It shows, refuses and restores like the real one, and touches nothing. */
export class TurnChangesHome {
  private restores: RestoreView[] = [];
  private refusals = 0;
  private stopped = false;
  private readonly turns: TurnChangesView[];

  constructor(private readonly state: string, private readonly events: ChatEventRecord[]) {
    const second = state === 'incomplete' ? turn('two', 12, [folder([], { missing: 'timed_out' })])
      : state === 'linked' ? turn('two', 12, [folder(SECOND, { uncovered: { ignored: 3, secret: 1, nested_repository: 1 } }), folder([changed('week-notes.md', 'modified', 8, 1)], { unit: NOTES, label: 'team-notes', uncovered: {} })], { shared: true, backgroundTasks: 1 })
        : turn('two', 12, [folder(SECOND)]);
    this.turns = state === 'by-itself' ? [turn('two', 16, [folder(SECOND, { startedLate: true })], { byItself: true, messages: [] }), turn('one', 20, [folder([])])]
      : [second, turn('one', 20, [folder(FIRST)])];
    if (state === 'restored') this.record({ turnId: 'two' }, 'done', 2);
    if (state === 'needs-you') this.record({ turnId: 'one' }, 'needs_attention', 4);
  }

  list(): TurnChangesList {
    return { turns: this.turns, restores: [...this.restores].reverse(), more: false, canRestore: true };
  }

  private record(aim: { turnId: string } | { undoes: string }, state: NonNullable<RestoreView['state']>, fileCount: number): RestoreView {
    const undoes = 'undoes' in aim ? aim.undoes : null;
    const row: RestoreView = {
      id: `gallery-restore-${this.restores.length + 1}`, at: NOW, turnId: 'turnId' in aim ? aim.turnId : null, undoes, state, fileCount, canUndo: state === 'done' && fileCount > 0,
      problem: state === 'needs_attention' ? 'The disk filled up partway through.' : null,
      files: state === 'needs_attention' ? [
        { path: 'src/calendar/week-view.tsx', label: null, state: 'restored' }, { path: 'src/calendar/utc-day.ts', label: null, state: 'restored' },
        { path: 'src/calendar/local-day.ts', label: null, state: 'failed' }, { path: 'docs/calendar.md', label: null, state: 'changed_by_someone' },
      ] : [],
    };
    if (undoes) this.restores = this.restores.map((each) => (each.id === undoes ? { ...each, canUndo: false } : each));
    this.restores.push(row);
    this.events.push(event('system', { id: row.id, role: 'system', content: FILES_RESTORED_EVENT, createdAt: new Date().toISOString() }));
    return row;
  }

  private preview(aim: { turnId?: string; undoes?: string }): RestorePreview {
    const planned = (path: string, action: PlannedFile['action'], n: number): PlannedFile => ({ path, action, staged: false, from: action === 'create' ? null : { id: content(n), mode: '100644' }, to: action === 'delete' ? null : { id: content(n + 1), mode: '100644' } });
    const files = this.state === 'many' ? Array.from({ length: 501 }, (_, i) => planned(`src/generated/part-${String(i + 1).padStart(3, '0')}.ts`, 'delete', 100 + i)) : aim.turnId === 'one'
      ? [planned('src/calendar/week-view.tsx', 'write', 10), planned('src/calendar/local-day.ts', 'delete', 20), planned('src/calendar/utc-day.ts', 'create', 30), planned('docs/calendar.md', 'write', 40)]
      : [planned('src/calendar/week-view.tsx', 'write', 10), planned('docs/calendar.md', 'write', 40)];
    const partial = this.state === 'conflicts';
    const conflicts: PlanConflict[] = partial ? [{ path: 'docs/calendar.md', reason: 'changed_since', now: { id: content(42), mode: '100644' }, to: { id: content(41), mode: '100644' } }] : [];
    const going = files.filter((file) => !conflicts.some((conflict) => conflict.path === file.path));
    const blockers: BlockerView[] = this.state === 'busy' && !this.stopped ? [
      { kind: 'chat', chatSessionId: 'other', doing: 'working', chatName: 'Try the new date picker' }, { kind: 'terminal', command: 'pnpm test --watch', ownerId: 'here', terminalIn: 'this_chat' },
    ] : [];
    return {
      requestId: 'gallery-request', blockers, queued: 0,
      plan: {
        hash: String(this.refusals).padStart(64, '0'), status: blockers.length > 0 ? 'blocked' : partial ? 'partial' : 'ready', unknownTurns: 0,
        roots: [{ unit: UNIT, store: UNIT, path: '/example/app', label: null, kind: 'git', problem: null, fileCount: going.length, files: going, conflictCount: conflicts.length, conflicts, kept: { count: partial ? 2 : 0, examples: [] }, lost: { count: 0, examples: [] }, commitsStay: partial, branch: null }],
      },
    };
  }

  invoke(path: string, input: Record<string, unknown>, changed: (label: string) => void): unknown {
    const aim = input.aim as { turnId: string } | { undoes: string };
    switch (path) {
      case 'turnChanges.list': return this.list();
      case 'turnChanges.files': return { files: FIRST, total: FIRST.length, uncounted: false };
      case 'turnChanges.file': return input.path === 'src/calendar/week-view.tsx' ? WEEK_VIEW : other(String(input.path), this.turns.flatMap((each) => each.folders.flatMap((one) => one.changes?.first ?? [])).find((file) => file.path === input.path)?.status ?? 'modified');
      case 'turnChanges.previewFile': return { ...WEEK_VIEW, hunks: WEEK_VIEW.hunks.map((hunk) => ({ ...hunk, lines: hunk.lines.map((line) => ({ ...line, kind: line.kind === 'add' ? 'del' as const : line.kind === 'del' ? 'add' as const : line.kind })) })) };
      case 'turnChanges.preview': {
        const shown = this.preview(aim);
        // Pretend the person stopped them, so Check again has something to find.
        this.stopped = true;
        return shown;
      }
      case 'turnChanges.restore': {
        if (this.state === 'stale' && this.refusals === 0) {
          this.refusals++;
          return { ok: false, refused: 'stale', preview: this.preview(aim) };
        }
        const row = this.record(aim, 'done', this.preview(aim).plan.roots[0]!.fileCount);
        changed(`Example restore finished. No file on this computer changed`);
        return { ok: true, restore: row };
      }
      case 'turnChanges.settle': {
        this.restores = this.restores.map((each) => (each.id === input.id ? { ...each, state: input.choice === 'keep' ? 'kept' : 'put_back', problem: null, files: [], canUndo: input.choice === 'keep' } : each));
        changed(input.choice === 'keep' ? 'Example files kept as they are' : 'Example files put back');
        return this.restores.find((each) => each.id === input.id);
      }
    }
    throw new Error(`The gallery has no fixture for ${path}`);
  }
}

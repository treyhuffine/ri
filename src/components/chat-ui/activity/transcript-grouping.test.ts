import type { ChatEventRecord } from '@/lib/api/dto/records';
import { describe, expect, it } from 'vitest';
import type { TurnChangesView } from '@/lib/turn-changes/view';

import { buildTranscriptNodes, formatSpan, handoffPlacements, handoffSummaryInMessage, placeHandoffsLast, placeTurnChanges, summarizeCounts, type TranscriptNode, turnEndIds } from './transcript-grouping';

let seq = 0;
function ev(source: string, extra: Partial<ChatEventRecord> = {}): ChatEventRecord {
  seq++;
  return {
    id: `e${seq}`,
    source,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString(),
    content: null,
    toolName: null,
    ...extra,
  } as ChatEventRecord;
}

const kinds = (nodes: TranscriptNode[]) => nodes.map((n) => (n.kind === 'event' ? n.event.source : n.kind));

describe('buildTranscriptNodes', () => {
  it('keeps a sent receipt visible between collapsed activity groups', () => {
    const receipt = ev('system', { content: 'chat_message_sent' });
    const nodes = buildTranscriptNodes([ev('user'), ev('tool_call'), receipt, ev('tool_result'), ev('agent')], { isRunning: false, density: 'condensed' });
    expect(kinds(nodes)).toEqual(['user', 'group', 'system', 'group', 'agent']);
    expect(nodes.some(node => node.kind === 'event' && node.event.id === receipt.id)).toBe(true);
  });
  it('keeps an email composer visible between folded tools in both transcript densities', () => {
    const events = [ev('user'), ev('tool_call'), ev('email_draft'), ev('tool_result'), ev('agent', { content: 'Review your draft' })];
    for (const density of ['full', 'condensed'] as const) {
      const nodes = buildTranscriptNodes(events, { isRunning: false, density });
      expect(nodes.some(node => node.kind === 'event' && node.event.source === 'email_draft')).toBe(true);
    }
  });
  it('full density returns one node per event', () => {
    const events = [ev('user'), ev('thinking', { content: 'x' }), ev('tool_call'), ev('agent', { content: 'hi' })];
    const nodes = buildTranscriptNodes(events, { isRunning: false, density: 'full' });
    expect(nodes.every((n) => n.kind === 'event')).toBe(true);
    expect(nodes).toHaveLength(4);
  });

  it('condensed folds a completed turn, keeping the user msg and final reply visible', () => {
    const events = [
      ev('user'),
      ev('thinking', { content: 'reasoning' }),
      ev('tool_call', { toolName: 'Read' }),
      ev('tool_result'),
      ev('agent', { content: 'final reply' }),
    ];
    const nodes = buildTranscriptNodes(events, { isRunning: false, density: 'condensed' });
    expect(kinds(nodes)).toEqual(['user', 'group', 'agent']);
    const group = nodes.find((n) => n.kind === 'group');
    expect(group?.kind === 'group' && group.events).toHaveLength(3);
  });

  it('keeps every primary assistant message visible, not just the last', () => {
    // Modern harnesses narrate across a turn: message, work, message, work.
    // Each of those messages was written for the user, so none may fold.
    const events = [
      ev('user'),
      ev('agent', { content: 'intermediate' }),
      ev('tool_call', { toolName: 'Bash' }),
      ev('agent', { content: 'final' }),
    ];
    const nodes = buildTranscriptNodes(events, { isRunning: false, density: 'condensed' });
    expect(kinds(nodes)).toEqual(['user', 'agent', 'group', 'agent']);
    const messages = nodes.flatMap((n) => (n.kind === 'event' && n.event.source === 'agent' ? [n.event.content] : []));
    expect(messages).toEqual(['intermediate', 'final']);
    // Only the tool call folds; the intermediate message is no longer counted.
    const group = nodes.find((n) => n.kind === 'group');
    expect(group?.kind === 'group' && group.counts).toMatchObject({ messages: 0, toolCalls: 1 });
  });

  it('folds plumbing per contiguous run, preserving message/work order', () => {
    // message → tools → message → tools: two separate groups, each anchored
    // beside the message that introduced it, instead of one blob out of order.
    const events = [
      ev('user'),
      ev('agent', { content: 'first, let me look' }),
      ev('thinking', { content: 'r1' }),
      ev('tool_call', { toolName: 'Read' }),
      ev('agent', { content: 'now the outcome' }),
      ev('tool_call', { toolName: 'Bash' }),
      ev('tool_result'),
      ev('agent', { content: 'done' }),
    ];
    const nodes = buildTranscriptNodes(events, { isRunning: false, density: 'condensed' });
    expect(kinds(nodes)).toEqual(['user', 'agent', 'group', 'agent', 'group', 'agent']);
    const groups = nodes.filter((n) => n.kind === 'group');
    expect(groups).toHaveLength(2);
    expect(groups[0].kind === 'group' && groups[0].events.map((e) => e.source)).toEqual(['thinking', 'tool_call']);
    expect(groups[1].kind === 'group' && groups[1].events.map((e) => e.source)).toEqual(['tool_call', 'tool_result']);
  });

  it('keeps a primary message visible even when the turn ends in tool calls', () => {
    // No final assistant message at all — the only prose is the preamble, and
    // the old "promote the last message" model would have folded it away.
    const events = [
      ev('user'),
      ev('agent', { content: 'the only thing I said' }),
      ev('tool_call', { toolName: 'Read' }),
      ev('tool_result'),
    ];
    const nodes = buildTranscriptNodes(events, { isRunning: false, density: 'condensed' });
    expect(kinds(nodes)).toEqual(['user', 'agent', 'group']);
    const msg = nodes.find((n) => n.kind === 'event' && n.event.source === 'agent');
    expect(msg?.kind === 'event' && msg.event.content).toBe('the only thing I said');
  });

  it('leaves the live (running) last turn inline', () => {
    const events = [ev('user'), ev('thinking', { content: 'r' }), ev('tool_call', { toolName: 'Read' })];
    const nodes = buildTranscriptNodes(events, { isRunning: true, density: 'condensed' });
    expect(kinds(nodes)).toEqual(['user', 'thinking', 'tool_call']);
  });

  it('does not create a group for a turn with no foldable activity', () => {
    const events = [ev('user'), ev('agent', { content: 'just a reply' })];
    const nodes = buildTranscriptNodes(events, { isRunning: false, density: 'condensed' });
    expect(kinds(nodes)).toEqual(['user', 'agent']);
  });

  it('counts subagents (Task) separately from tool calls', () => {
    const events = [
      ev('user'),
      ev('tool_call', { toolName: 'Task' }),
      ev('tool_call', { toolName: 'Read' }),
      ev('agent', { content: 'done' }),
    ];
    const nodes = buildTranscriptNodes(events, { isRunning: false, density: 'condensed' });
    const group = nodes.find((n) => n.kind === 'group');
    expect(group?.kind === 'group' && group.counts).toMatchObject({ subagents: 1, toolCalls: 1 });
  });

  it('keeps actionable rows (e.g. auth_required) visible, not folded', () => {
    const events = [
      ev('user'),
      ev('tool_call', { toolName: 'Read' }),
      ev('auth_required'),
    ];
    const nodes = buildTranscriptNodes(events, { isRunning: false, density: 'condensed' });
    expect(kinds(nodes)).toEqual(['user', 'group', 'auth_required']);
  });
});

describe('summarizeCounts', () => {
  it('joins non-zero parts with middots and pluralizes', () => {
    expect(summarizeCounts({ toolCalls: 6, thinking: 4, messages: 0, subagents: 2, results: 9 })).toBe(
      '6 tool calls · 2 subagents · 4 thinking blocks',
    );
    expect(summarizeCounts({ toolCalls: 1, thinking: 0, messages: 0, subagents: 0, results: 0 })).toBe('1 tool call');
  });
});

describe('formatSpan', () => {
  it('formats sub-minute and multi-minute spans', () => {
    const base = Date.UTC(2026, 0, 1, 0, 0, 0);
    expect(formatSpan(new Date(base).toISOString(), new Date(base + 7400).toISOString())).toBe('7.4s');
    expect(formatSpan(new Date(base).toISOString(), new Date(base + 134000).toISOString())).toBe('2m 14s');
    expect(formatSpan(new Date(base).toISOString(), new Date(base + 200).toISOString())).toBeNull();
  });
});

describe('nested subagent work in turn aggregates', () => {
  const launch = (callId: string) =>
    ev('tool_call', { toolName: 'Agent', externalToolCallId: callId });
  const edit = (path: string, content: string, parent: string | null = null) =>
    ev('tool_call', {
      toolName: 'Write',
      toolInput: { file_path: path, content },
      externalParentToolCallId: parent,
    });

  it('counts files a subagent wrote in the turn footer', () => {
    // The footer's contract is "what changed on disk this turn". A child
    // process doing the writing does not make the file not-changed — and
    // counting only top-level rows dropped 152 of 272 paths on a real session.
    const nested = new Map([['toolu_a', [edit('/src/child.ts', 'a\nb\n', 'toolu_a')]]]);
    const nodes = buildTranscriptNodes(
      [ev('user'), launch('toolu_a'), ev('agent', { content: 'done' })],
      { isRunning: false, density: 'condensed', nestedByParentCallId: nested },
    );
    const files = nodes.find((n) => n.kind === 'files');
    expect(files?.kind === 'files' && files.files.map((f) => f.path)).toEqual([
      '/src/child.ts',
    ]);
  });

  it('renders a footer for a turn where only the subagent wrote', () => {
    // Previously this turn produced no footer at all.
    const nested = new Map([['toolu_a', [edit('/src/only.ts', 'x\n', 'toolu_a')]]]);
    const nodes = buildTranscriptNodes([ev('user'), launch('toolu_a')], {
      isRunning: false,
      density: 'condensed',
      nestedByParentCallId: nested,
    });
    expect(nodes.some((n) => n.kind === 'files')).toBe(true);
  });

  it('merges a path both the main agent and its subagent touched', () => {
    // One line from the subagent, two from the main agent, one merged entry.
    const nested = new Map([['toolu_a', [edit('/src/shared.ts', 'a', 'toolu_a')]]]);
    const nodes = buildTranscriptNodes(
      [ev('user'), launch('toolu_a'), edit('/src/shared.ts', 'b\nc')],
      { isRunning: false, density: 'condensed', nestedByParentCallId: nested },
    );
    const files = nodes.find((n) => n.kind === 'files');
    expect(files?.kind === 'files' && files.files).toHaveLength(1);
    expect(files?.kind === 'files' && files.files[0].additions).toBe(3);
  });

  it('reaches files written by a grandchild subagent', () => {
    const nested = new Map([
      ['toolu_outer', [ev('tool_call', {
        toolName: 'Agent',
        externalToolCallId: 'toolu_inner',
        externalParentToolCallId: 'toolu_outer',
      })]],
      ['toolu_inner', [edit('/src/deep.ts', 'z\n', 'toolu_inner')]],
    ]);
    const nodes = buildTranscriptNodes([ev('user'), launch('toolu_outer')], {
      isRunning: false,
      density: 'condensed',
      nestedByParentCallId: nested,
    });
    const files = nodes.find((n) => n.kind === 'files');
    expect(files?.kind === 'files' && files.files.map((f) => f.path)).toEqual([
      '/src/deep.ts',
    ]);
  });

  it('omits the footer when nothing was written anywhere', () => {
    const nodes = buildTranscriptNodes([ev('user'), launch('toolu_a')], {
      isRunning: false,
      density: 'condensed',
      nestedByParentCallId: new Map(),
    });
    expect(nodes.some((n) => n.kind === 'files')).toBe(false);
  });

  it('never promotes an un-anchored subagent line to the turn reply', () => {
    // When the launch row is on a page that has not loaded, the subagent's
    // events stay inline. They still must not become the visible answer —
    // that is the churn this whole change exists to remove.
    const nodes = buildTranscriptNodes(
      [
        ev('user'),
        ev('agent', { content: 'the real reply' }),
        ev('tool_call', { toolName: 'Read' }),
        ev('agent', { content: 'subagent narration', externalParentToolCallId: 'toolu_gone' }),
      ],
      { isRunning: false, density: 'condensed' },
    );
    const visible = nodes.filter((n) => n.kind === 'event' && n.event.source === 'agent');
    expect(visible).toHaveLength(1);
    expect(visible[0].kind === 'event' && visible[0].event.content).toBe('the real reply');
  });
});

describe('handoffs in the transcript', () => {
  const handoff = (resultId: string, supersedesId?: string) => ev('work_result', { raw: { resultId, ...(supersedesId ? { supersedesId } : {}) } });

  it('puts a handoff saved mid-turn under the final message, live or done, in both densities', () => {
    const user = ev('user');
    const card = handoff('r1');
    const answer = ev('agent', { content: 'Done. Try it locally.' });
    const events = [user, ev('tool_call'), card, ev('tool_call'), answer];
    expect(placeHandoffsLast(events).map((event) => event.id)).toEqual([user.id, events[1].id, events[3].id, answer.id, card.id]);
    for (const density of ['full', 'condensed'] as const) {
      for (const isRunning of [true, false]) {
        const order = buildTranscriptNodes(events, { isRunning, density }).flatMap((node) => node.kind === 'event' ? [node.event.id] : []);
        expect(order.indexOf(card.id)).toBeGreaterThan(order.indexOf(answer.id));
      }
    }
  });

  it('keeps each handoff in its own turn', () => {
    const first = handoff('r1');
    const reply = ev('user');
    const events = [ev('user'), first, ev('agent', { content: 'a' }), reply, ev('agent', { content: 'b' })];
    const order = placeHandoffsLast(events).map((event) => event.id);
    expect(order.indexOf(first.id)).toBeLessThan(order.indexOf(reply.id));
  });

  it('keeps a handoff under its own message when the agent carries on by itself', () => {
    // A subagent reports back after the handoff, so the agent starts a turn nobody sent.
    const user = ev('user');
    const card = handoff('r1');
    const answer = ev('agent', { content: 'TotalFinance is ready. OK to publish?' });
    const report = ev('background_task', { raw: { type: 'background_task' } });
    const later = [ev('tool_call'), ev('agent', { content: 'The review found two issues, so I\'m fixing them.', phase: 'commentary' }), ev('tool_call')];
    const shown = [user, ev('tool_call'), card, answer, report, ...later];
    const ends = turnEndIds([user, shown[1], card, answer, ev('result'), report, ...later], shown);
    expect([...ends]).toEqual([answer.id]);
    for (const density of ['full', 'condensed'] as const) {
      const order = buildTranscriptNodes(shown, { isRunning: true, density, turnEnds: ends }).flatMap((node) => node.kind === 'event' ? [node.event.id] : []);
      expect(order.slice(order.indexOf(answer.id), order.indexOf(answer.id) + 3)).toEqual([answer.id, card.id, report.id]);
    }
    // Its turn is done and nobody has answered it, so its next step still stands while the agent works on.
    expect(handoffPlacements(shown, true, ends).get(card.id)).toEqual({ replaced: false, actionable: true, summarized: true, answerLength: 'TotalFinance is ready. OK to publish?'.length });
    // Once answered, it doesn't, whichever turn the answer follows.
    expect(handoffPlacements([...shown, ev('user')], true, ends).get(card.id)?.actionable).toBe(false);
  });

  it('keeps a handoff saved after its message, and one whose turn is still going, at the end of that turn', () => {
    const user = ev('user');
    const answer = ev('agent', { content: 'Done.' });
    const card = handoff('r1');
    const report = ev('background_task', { raw: { type: 'background_task' } });
    const shown = [user, answer, card, report];
    const ends = turnEndIds([user, answer, card, ev('result'), report], shown);
    expect(placeHandoffsLast(shown, ends).map((event) => event.id)).toEqual([user.id, answer.id, card.id, report.id]);
    const live = [user, card, ev('tool_call')];
    expect(placeHandoffsLast(live, turnEndIds(live, live)).at(-1)?.id).toBe(card.id);
    expect(handoffPlacements(live, true, new Set()).get(card.id)?.actionable).toBe(false);
  });

  it('folds a replaced handoff, offers the next step only while nothing came after, and leaves the summary to a final message', () => {
    const first = handoff('r1');
    const second = handoff('r2', 'r1');
    const progressOnly = handoff('r3');
    const events = [
      ev('user'), ev('agent', { content: 'Built it.' }), first,
      ev('user'), ev('agent', { content: 'Fixed the step.' }), second,
      ev('user'), ev('agent', { content: 'Checking', phase: 'commentary' }), progressOnly,
    ];
    const done = handoffPlacements(events, false);
    expect(done.get(first.id)).toEqual({ replaced: true, actionable: false, summarized: true, answerLength: 'Built it.'.length });
    expect(done.get(second.id)).toEqual({ replaced: false, actionable: false, summarized: true, answerLength: 'Fixed the step.'.length });
    expect(done.get(progressOnly.id)).toEqual({ replaced: false, actionable: true, summarized: false, answerLength: 0 });
    // While its turn still runs, the next step waits.
    expect(handoffPlacements(events, true).get(progressOnly.id)?.actionable).toBe(false);
  });

  it('keeps the card\'s summary visible unless the final message says at least as much', () => {
    // The message is the answer. One that only points at the handoff must not hide what the handoff says.
    const pointer = 'Found three bugs. Details are in the handoff.';
    const events = [ev('user'), ev('agent', { content: 'Recording the findings now.' }), ev('agent', { content: pointer }), handoff('r1')];
    const placement = handoffPlacements(events, false).get(events[3].id)!;
    expect(placement.answerLength).toBe(pointer.length);
    const body = 'Three bugs block the merge: the new API key can reach the old endpoint, temporary errors skip records, and a retry loses the batch.';
    expect(handoffSummaryInMessage(placement, body)).toBe(false);
    expect(handoffSummaryInMessage({ ...placement, answerLength: body.length }, body)).toBe(true);
    expect(handoffSummaryInMessage({ summarized: false, answerLength: 0 }, '')).toBe(false);
  });
});

describe("where a turn's changes show", () => {
  const turn = (id: string, anchorEventId: string | null, state: TurnChangesView['state'] = 'closed', more: Partial<TurnChangesView> = {}) => ({ id, anchorEventId, state, messages: [], folders: [], ...more }) as unknown as TurnChangesView;
  const edit = (path: string) => ev('tool_call', { toolName: 'Write', toolInput: { file_path: path, content: 'x' } });
  /** As the transcript does: `result` rows end turns and are never on screen. */
  const show = (rows: ChatEventRecord[], turns: TurnChangesView[], density: 'condensed' | 'full' = 'condensed', isRunning = false) => {
    const shown = rows.filter((row) => row.source !== 'result');
    const changesAfter = placeTurnChanges(rows, new Set(shown.map((row) => row.id)), turns);
    return buildTranscriptNodes(shown, { isRunning, density, changesAfter, turnEnds: turnEndIds(rows, shown) })
      .map((node) => (node.kind === 'event' ? node.event.source : node.kind === 'changes' ? `${node.turn.id}(${node.reported.map((file) => file.path)})` : node.kind));
  };

  it('puts them under the reply, instead of what the tools reported', () => {
    const rows = [ev('user'), edit('a.ts'), ev('agent'), ev('result'), ev('user'), edit('b.ts'), ev('agent'), ev('result')];
    expect(show(rows, [turn('two', rows[7].id), turn('one', rows[3].id)])).toEqual(['user', 'group', 'agent', 'one(a.ts)', 'user', 'group', 'agent', 'two(b.ts)']);
    expect(show(rows, [turn('two', rows[7].id), turn('one', rows[3].id)], 'full')).toEqual(['user', 'tool_call', 'agent', 'one()', 'user', 'tool_call', 'agent', 'two()']);
  });

  it('keeps what the tools reported for a turn with no record, and one still being looked at', () => {
    const rows = [ev('user'), edit('a.ts'), ev('agent'), ev('result')];
    expect(show(rows, [])).toEqual(['user', 'group', 'agent', 'files']);
    expect(show(rows, [turn('one', null, 'closing')])).toEqual(['user', 'group', 'agent', 'files']);
    expect(show(rows, [turn('one', 'not-loaded')])).toEqual(['user', 'group', 'agent', 'files']);
  });

  it('gives work the harness started by itself its own, though nobody wrote in between', () => {
    const rows = [ev('user'), edit('a.ts'), ev('agent'), ev('result'), edit('b.ts'), ev('agent'), ev('result')];
    expect(show(rows, [turn('two', rows[6].id), turn('one', rows[3].id)])).toEqual(['user', 'group', 'agent', 'one(a.ts)', 'group', 'agent', 'two(b.ts)']);
    // The finished turn keeps its changes while the next one runs.
    expect(show(rows.slice(0, 5), [turn('one', rows[3].id)], 'condensed', true)).toEqual(['user', 'tool_call', 'agent', 'one()', 'tool_call']);
  });

  it('lists a turn that several messages joined once, at its end', () => {
    const rows = [ev('user'), edit('a.ts'), ev('user'), edit('b.ts'), ev('agent'), ev('result')];
    const messages = [rows[0].id, rows[2].id];
    const folder = (changes: unknown) => [{ changes }] as unknown as TurnChangesView['folders'];
    expect(show(rows, [turn('one', rows[5].id, 'closed', { messages, folders: folder({ files: 2 }) })])).toEqual(['user', 'group', 'user', 'group', 'agent', 'one(b.ts)']);
    // With no record to show, what the tools reported stays where it was.
    expect(show(rows, [turn('one', rows[5].id, 'closed', { messages, folders: folder(null) })])).toEqual(['user', 'group', 'files', 'user', 'group', 'agent', 'one(b.ts)']);
  });

  it('comes after the handoff card, and shows for a turn stopped before it said anything', () => {
    const handedOff = [ev('user'), ev('work_result'), ev('agent'), ev('result')];
    expect(show(handedOff, [turn('one', handedOff[3].id)])).toEqual(['user', 'agent', 'work_result', 'one()']);
    // The agent then carries on by itself. The card and the changes both stay with the turn they're from.
    const carriedOn = [...handedOff, edit('b.ts'), ev('agent'), ev('result')];
    expect(show(carriedOn, [turn('two', carriedOn[6].id), turn('one', carriedOn[3].id)])).toEqual(['user', 'agent', 'work_result', 'one()', 'group', 'agent', 'two(b.ts)']);
    expect(show(carriedOn.slice(0, 5), [turn('one', carriedOn[3].id)], 'full', true)).toEqual(['user', 'agent', 'work_result', 'one()', 'tool_call']);
    const stopped = [ev('user'), ev('result'), ev('user'), ev('agent')];
    expect(show(stopped, [turn('one', stopped[1].id)])).toEqual(['user', 'one()', 'user', 'agent']);
  });
});

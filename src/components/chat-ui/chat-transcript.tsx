'use client';

import { StatusBadge } from '@/components/system/status-badge';
import { Button } from '@/components/system/button';
import { LinkedCoordinationMessage } from '@/components/chat-ui/coordination/linked-message';
import { decodeChatMessageReceipt } from '@/lib/sessions/chat-message';

import { MCP_TOOL_RESULT_EVENTS } from '@/lib/mcp-apps/metadata';
import { MCP_FORM_EVENT, MCP_FORM_RESPONSE_EVENT } from '@/lib/mcp-apps/form-events';
import { BROWSER_HANDED_BACK_EVENT, BROWSER_REQUEST_EVENT } from '@/lib/browser/request-events';
import { GOAL_NOTE_EVENT } from '@/lib/goals/goal';
import {
	Conversation,
	ConversationContent,
	ConversationScrollButton,
} from '@/components/ai-elements/conversation';
import type { ClientEventStatus } from '@/hooks/use-execution';
import { ForkContext } from '@/components/chat-ui/forks/fork-actions';
import { forkableMessages } from '@/components/chat-ui/forks/forkable';
import { useReadUntilShown } from '@/hooks/use-read-until-shown';
import { CHAT_PAGE_SIZE } from '@/constants/chat';
import { hot } from '@/lib/_debug/hot-path';
import type { ChatEventDTO } from '@/lib/api/dto/chat-event';
import type { ChatSessionWithExecution } from '@/lib/api/dto/records';
import { useTranscriptDensity } from '@/lib/client/transcript-density';
import { coalesceApprovalRequests } from '@/lib/executions/integration-approvals';
import { NO_RESPONSE_REQUESTED } from '@/lib/executions/conversation';
import { isNoMessageReply } from '@/lib/heartbeat/prompt';
import { partitionSubagentEvents } from '@/lib/executions/subagent';
import { placeBackgroundReports } from '@/lib/executions/main-feed';
import { deriveBackgroundTasks } from '@/hooks/use-background-tasks';
import { BackgroundTasksByCallContext, tasksByCall } from '@/components/chat-ui/activity/background-task-context';
import { isPlanTool, isPlumbingTool } from '@/lib/executions/tool-display';
import { isPlanRow } from '@/lib/executions/plan';
import { waitingUntil } from '@/lib/executions/waiting';
import { workingSince } from '@/lib/executions/working-since';
import { cn } from '@/lib/utils';
import { Loader2 } from 'lucide-react';
import { Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { useStickToBottomContext } from 'use-stick-to-bottom';
import { ActivityGroup } from '@/components/chat-ui/activity/activity-group';
import { ExecutionEvent } from '@/components/chat-ui/activity/execution-event';
import { LimitLine } from '@/components/chat-ui/activity/limit-line';
import { TurnChangesProvider } from '@/components/chat-ui/turn-changes/context';
import { TurnChanges } from '@/components/chat-ui/turn-changes/turn-changes';
import { FILES_RESTORED_EVENT, type TurnChangesList } from '@/lib/turn-changes/view';
import { TurnFilesFooter } from '@/components/chat-ui/artifacts/file-chip';
import { ThinkingState } from '@/components/executions/thinking-state';
import { WaitingState } from '@/components/executions/waiting-state';
import { buildTranscriptNodes, handoffPlacements, placeTurnChanges, turnEndIds } from '@/components/chat-ui/activity/transcript-grouping';
import { newMessagesAnchor } from '@/components/chat-ui/activity/new-messages';
import { NewMessagesDivider } from '@/components/chat-ui/activity/new-messages-divider';

// Layout effect that no-ops to a passive effect during SSR — the
// transcript is a client component but still renders once on the server,
// where useLayoutEffect would warn.
const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface ChatTranscriptProps {
  session: Pick<ChatSessionWithExecution, 'id' | 'startedAt'>;
  events: ChatEventDTO[] | undefined;
  /**
   * Launch rows of subagents whose steps are on the loaded page while the
   * launch is further back (`useSubagentLaunches`). Drawn above the page so
   * those steps nest inside their subagent. Never the pager's cursor.
   */
  launchEvents?: ChatEventDTO[];
  isLoading: boolean;
  isRunning: boolean;
  /** When the running turn started, where the Home knows (`SessionRuntimeStatus`). */
  runningSince?: string | null;
  clientStatus?: Record<string, ClientEventStatus | undefined>;
  loadOlder: () => Promise<number>;
  isLoadingOlder: boolean;
  hasOlder: boolean;
  voiceSentIds?: ReadonlySet<string>;
  scrollClassName?: string;
  before?: ReactNode;
  /** Live work following the latest activity, inside the conversation scroller. */
  after?: ReactNode;
  eventHeader?: (event: Pick<ChatEventDTO, 'id' | 'source'>) => ReactNode;
  eventFooter?: (event: Pick<ChatEventDTO, 'id' | 'source'>) => ReactNode;
  /**
   * When the person last read the chat, if it was unread when they came in
   * (`useNewMessagesSince`): a New line goes above what came after. Null or
   * absent, no line.
   */
  newSince?: string | null;
  /** The member reading a team chat, whose own messages aren't news. Null in a personal Home. */
  readerMemberId?: string | null;
  /** What each turn changed in the chat's folders, and its restores (`useTurnChanges`). */
  changes?: TurnChangesList;
  /**
   * In a fork, what stands between the messages it starts with, which are
   * other chats' events at the start of `events`, and its own.
   */
  forkOrigin?: ReactNode;
}

/** The same event grouping, paging, scroll anchoring and renderer for every execution audience. */
export function ChatTranscript({ session, events: rawEvents, launchEvents, isLoading, clientStatus = {}, loadOlder, isLoadingOlder, hasOlder, isRunning, runningSince = null, voiceSentIds, scrollClassName, before, after, eventHeader, eventFooter, newSince = null, readerMemberId = null, changes, forkOrigin }: ChatTranscriptProps) {
  hot('render ChatTranscript');
  const { density } = useTranscriptDensity();

  // The main feed is the main agent (lib/executions/main-feed.ts): finished
  // background commands leave it, and a subagent's report goes where it
  // belongs. Launch rows from further back come first: they are older than
  // anything on the loaded page.
  const events = useMemo(
    () => placeBackgroundReports(filterRenderable(
      launchEvents?.length ? [...launchEvents, ...(rawEvents ?? [])] : rawEvents ?? [],
    )),
    [rawEvents, launchEvents],
  );

  // How each background task ended, for the row that started it.
  const taskByCall = useMemo(() => tasksByCall(deriveBackgroundTasks(rawEvents ?? [])), [rawEvents]);

  // Split off events a subagent produced. They stay fully rendered, but as
  // that subagent's own nested transcript under the tool call that launched
  // it — never as rows in this session's conversation. See lib/executions/
  // subagent.ts for why the parent stream carries them at all.
  const { topLevel, byParentCallId: subagentEventsByCallId } = useMemo(
    () => partitionSubagentEvents(events),
    [events],
  );
  const hasEvents = topLevel.length > 0;

  // A batch of the same paused integration action (eight parallel calendar
  // deletes) folds into one approval card: the batch's first request row
  // stays in the flow as the card, the rest ride along in `approvalGroups`.
  const { events: flowEvents, groups: approvalGroups } = useMemo(
    () => coalesceApprovalRequests(topLevel),
    [topLevel],
  );

  // Pair each `tool_result` to its `tool_call` (via externalToolCallId) so
  // a call row can render the result's summary inline ("150 lines"). Built
  // from the full event list — including subagent events — so a nested call
  // row gets its own result summary the same way a top-level one does.
  const resultByCallId = useMemo(() => {
    const m = new Map<string, ChatEventDTO>();
    for (const e of events) {
      if (e.source === 'tool_result' && e.externalToolCallId) m.set(e.externalToolCallId, e);
    }
    return m;
  }, [events]);

  // In condensed mode, drop the rows we merge/fold away so they neither
  // render standalone nor inflate counts:
  //   - tool_result rows whose tool_call is present (merged onto the call)
  //   - PTY plumbing calls (Codex write_stdin/read_thread_terminal)
  //   - to-do calls, in a chat whose plan the plan box shows instead. A chat
  //     from before plans were stored keeps them: they're its only checklist.
  const hasPlan = useMemo(() => (rawEvents ?? []).some(isPlanRow), [rawEvents]);
  const renderEvents = useMemo(() => {
    if (density !== 'condensed') return flowEvents;
    const callIds = new Set<string>();
    for (const e of flowEvents) {
      if (e.source === 'tool_call' && e.externalToolCallId) callIds.add(e.externalToolCallId);
    }
    return flowEvents.filter((e) => {
      if (e.source === 'tool_result' && e.externalToolCallId && callIds.has(e.externalToolCallId)) {
        return false;
      }
      if (e.source === 'tool_call' && (isPlumbingTool(e.toolName) || (hasPlan && isPlanTool(e.toolName)))) return false;
      return true;
    });
  }, [flowEvents, density, hasPlan]);

  // Condensed (default) folds each completed turn's intermediate activity
  // into a collapsible summary; `full` renders every event. Recomputes
  // when the live turn finishes (isRunning) so it collapses on completion.
  const changesAfter = useMemo(
    () => placeTurnChanges(rawEvents ?? [], new Set(renderEvents.map((event) => event.id)), changes?.turns ?? []),
    [rawEvents, renderEvents, changes],
  );
  const turnEnds = useMemo(() => turnEndIds(rawEvents ?? [], renderEvents), [rawEvents, renderEvents]);
  const nodes = useMemo(
    () => buildTranscriptNodes(renderEvents, {
      isRunning,
      density,
      turnEnds,
      // Turn-level aggregates (the file footer) must account for work a
      // subagent did, even though those events render inside their launch row.
      nestedByParentCallId: subagentEventsByCallId,
      changesAfter,
    }),
    [renderEvents, isRunning, density, subagentEventsByCallId, changesAfter, turnEnds],
  );

  // In a fork, the first thing of its own, which its origin stands above.
  const isInherited = (event: Pick<ChatEventDTO, 'sessionId'>) => !!forkOrigin && event.sessionId !== session.id;
  const firstOwn = forkOrigin ? nodes.find((node) => (node.kind === 'event' ? !isInherited(node.event) : node.kind === 'group' && node.events.some((event) => !isInherited(event)))) : undefined;
  const canFork = !!useContext(ForkContext);
  const forkable = useMemo(
    () => (canFork ? forkableMessages(renderEvents, { isRunning, reader: readerMemberId }) : null),
    [canFork, renderEvents, isRunning, readerMemberId],
  );

  // Each handoff card's fold, summary and next step depend on what came after it.
  const placements = useMemo(() => handoffPlacements(renderEvents, isRunning, turnEnds), [renderEvents, isRunning, turnEnds]);

  // The row the New line goes above, if anything came since the last read.
  // The compact view folds results onto their calls, so a call still running
  // at the last read counts by its result.
  const newAnchor = useMemo(() => newMessagesAnchor(nodes, newSince, {
    readerMemberId,
    resultOf: density === 'condensed' ? (callId) => resultByCallId.get(callId) : undefined,
  }), [nodes, newSince, readerMemberId, density, resultByCallId]);

  // Index lookups for per-event flags (auth banner actionability, last row).
  const eventIndex = useMemo(() => {
    const m = new Map<string, number>();
    renderEvents.forEach((e, i) => m.set(e.id, i));
    return m;
  }, [renderEvents]);
  const lastUserIdx = useMemo(() => {
    for (let i = renderEvents.length - 1; i >= 0; i--) if (renderEvents[i].source === 'user') return i;
    return -1;
  }, [renderEvents]);

  // The reply the last turn ended on, which says how long ago that was. While
  // the agent works, or before it has answered you, there's none.
  const latestReplyId = useMemo(() => {
    if (isRunning) return null;
    for (let i = renderEvents.length - 1; i > lastUserIdx; i--) {
      const e = renderEvents[i];
      if (e.source === 'agent' && e.content && !isNoMessageReply(e.content)) return e.id;
    }
    return null;
  }, [renderEvents, lastUserIdx, isRunning]);

  // Cursor for scroll-up paging + the layout-effect key that fires the
  // re-anchor: the RAW oldest event (unfiltered — that's what the pager
  // sends as `before` and what changes when an older page lands).
  const oldestEventId = rawEvents && rawEvents.length > 0 ? rawEvents[0].id : null;
  // The page loaded last draws no row of its own (background work, a
  // harness's own records), so there is nothing to read or scroll yet.
  const topPageBlank = useMemo(() => {
    const firstDrawn = (rawEvents ?? []).findIndex((e) => eventIndex.has(e.id));
    return firstDrawn === -1 || firstDrawn >= CHAT_PAGE_SIZE;
  }, [rawEvents, eventIndex]);

  // Latest user-event id — when this changes, the user just hit send
  // and the view should snap to the bottom regardless of where they
  // had scrolled.
  const latestUserEventId = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      if (events[i].source === 'user') return events[i].id;
    }
    return null;
  }, [events]);

  const thinkingSince = useMemo(
    () => workingSince({ events: rawEvents ?? [], runningSince, chatStartedAt: session.startedAt }),
    [rawEvents, runningSince, session.startedAt],
  );

  // A Persistent turn sleeps between looks at its work, so say until when.
  const sleepingUntil = useMemo(() => isRunning ? waitingUntil(rawEvents ?? []) : null, [rawEvents, isRunning]);

  return (
    <BackgroundTasksByCallContext.Provider value={taskByCall}>
    <TurnChangesProvider sessionId={session.id} list={changes}>
    <Conversation data-chat-links="" className="flex-1 min-h-0" initial="instant">
      <ConversationContent className="gap-3 px-3.5 pt-3 pb-6 sm:px-5 sm:pt-4 sm:pb-8 max-w-3xl mx-auto" scrollClassName={scrollClassName}>
        <OpenAtLatest sessionId={session.id} ready={!isLoading} />
        <ScrollUpPager
          ready={!isLoading}
          hasOlder={hasOlder}
          isLoadingOlder={isLoadingOlder}
          loadOlder={loadOlder}
          oldestEventId={oldestEventId}
          topPageBlank={topPageBlank}
        />
        {hasOlder && <Button
          type="button"
          disabled={isLoadingOlder}
          onClick={() => void loadOlder()}
          variant="ghost"
          size="xs"
          className="self-center"
        >{isLoadingOlder ? 'Loading…' : 'Load earlier messages'}</Button>}
        {before}
        <LinkedCoordinationMessage sessionId={session.id} />

        {isLoading && !hasEvents && (
          <p className="text-[11px] text-muted-foreground/60 italic">Loading transcript…</p>
        )}

        {nodes.map((node) => {
          if (node.kind === 'group') {
            return (
              <Fragment key={node.id}>
              {node === firstOwn && forkOrigin}
              {newAnchor === node.id && <NewMessagesDivider />}
              <ActivityGroup
                node={node}
                sessionId={isInherited(node.events[0]) ? node.events[0].sessionId : session.id}
                resultByCallId={resultByCallId}
                subagentEventsByCallId={subagentEventsByCallId}
              />
              </Fragment>
            );
          }
          if (node.kind === 'files') {
            return <TurnFilesFooter key={node.id} files={node.files} />;
          }
          if (node.kind === 'changes') {
            return <TurnChanges key={node.id} turn={node.turn} reported={node.reported} />;
          }
          const event = node.event;
          const idx = eventIndex.get(event.id) ?? -1;
          return (
            <Fragment key={event.id}>
            {node === firstOwn && forkOrigin}
            {newAnchor === event.id && <NewMessagesDivider />}
            <div data-event-id={event.id}>
              {eventHeader?.(event)}
              {event.limitFailure ? <LimitLine event={event} /> : <ExecutionEvent
              event={event}
              sessionId={isInherited(event) ? event.sessionId : session.id}
              forkKind={forkable?.get(event.id)}
              // Merge result summaries onto call rows only in condensed
              // mode; in full mode the standalone result row owns it.
              resultByCallId={density === 'condensed' ? resultByCallId : undefined}
              subagentEventsByCallId={subagentEventsByCallId}
              isLast={idx === renderEvents.length - 1}
              isLatestReply={event.id === latestReplyId}
              // For `auth_required`: the trailing `result` event from the
              // same failed turn means `isLast` is false even though no
              // new user message has been sent. Treat the banner as still
              // actionable until the user actually moves past it with a
              // fresh message — i.e. no user event sent after it.
              // Approval cards use the same signal: an expired card offers
              // "ask the agent to retry" only until the user moves on.
              isLatestUnresolved={
                (event.source === 'auth_required' || event.source === 'approval_request') && idx > lastUserIdx && !isInherited(event)
              }
              voiceSent={voiceSentIds?.has(event.id) ?? false}
              clientStatus={clientStatus[event.id]}
              approvalGroup={approvalGroups.get(event.id)}
              handoff={placements.get(event.id)}
            />}
              {eventFooter?.(event)}
            </div>
            </Fragment>
          );
        })}

        {!firstOwn && !isLoading && forkOrigin}
        {isRunning && <WaitingState until={sleepingUntil}><ThinkingState since={thinkingSince} /></WaitingState>}
        {after}
        <ScrollOnSend sessionId={session.id} ready={!isLoading} trigger={latestUserEventId} />
      </ConversationContent>
      {isLoadingOlder && (
        <div className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center">
          <StatusBadge className="flex items-center gap-1.5">
            <Loader2 className="size-3 animate-spin" />
            Loading earlier messages…
          </StatusBadge>
        </div>
      )}
      {/* "Back to latest", centered on the conversation column. The frame
          spans the whole chat column (so the scrollbar sits at its edge),
          so this mirrors the scroller's padding to stay over the messages
          instead of drifting to the far right under the tools box. */}
      <div className={cn('pointer-events-none absolute inset-x-0 bottom-4 flex justify-center', scrollClassName)}>
        <ConversationScrollButton className="static" />
      </div>
    </Conversation>
    </TurnChangesProvider>
    </BackgroundTasksByCallContext.Provider>
  );
}

/**
 * How long a chat holds its latest message in place after it opens. Long
 * enough for what loads just after the transcript (a catch-up fetch, cards
 * and images filling in, bars appearing around it), short enough that a
 * running chat soon follows its new messages smoothly again.
 */
const OPEN_SETTLE_MS = 2_000;

/**
 * Opens each chat at its latest message, with no visible scrolling. People
 * expect to open a chat already at the bottom, not watch it scroll there.
 *
 * Two parts. The snap sets `scrollTop` directly in a layout effect, before
 * the first paint of the loaded transcript. `initial="instant"` alone isn't
 * enough: it only governs the library's first scroll on mount, and
 * ExecutionView doesn't remount between chats, so the first growth of a
 * newly opened chat is a *resize*, which the library animates.
 *
 * The hold then keeps the bottom in place while the chat settles. For a
 * moment after it opens, things still change size: a card above the
 * messages fills in, a bar appears under the transcript, a handoff card or
 * an image at the bottom loads. The library would glide each one into view
 * (its smooth `resize`), and a bar that only shrinks the viewport would leave
 * the latest message hidden under it. For `OPEN_SETTLE_MS` after the snap,
 * every size change of the scroller or its content puts it back at the
 * bottom from the ResizeObserver, which runs after layout and before paint,
 * so no frame shows it anywhere else. A person who scrolls up meanwhile
 * releases the library's lock, and the hold leaves them there.
 *
 * Viewport changes (for example, a growing message box) still need that
 * adjustment after opening. The library only observes the content.
 *
 * When content shrinks and its end lands near the reader, the library takes
 * that for the reader coming back down and follows again, so the next reply
 * would pull them to it. Progress clearing, folding or stepping aside for
 * the keyboard is not the reader moving, so someone who scrolled up stays.
 *
 * Streaming growth after that, sends (`ScrollOnSend`) and the Scroll to
 * latest button keep their smooth behavior: those still go through the
 * library. Fires once per session id, since the instance is reused across
 * chats. `ready` (events settled) ensures `scrollHeight` reflects the loaded
 * transcript before the snap. Renders nothing.
 */
function OpenAtLatest({ sessionId, ready }: { sessionId: string; ready: boolean }) {
  const { scrollRef, contentRef, scrollToBottom, stopScroll, state } = useStickToBottomContext();
  /** The reader has scrolled up from the latest message. */
  const away = useRef(false);
  const openedFor = useRef<string | null>(null);
  const holdUntil = useRef(0);

  useIsoLayoutEffect(() => {
    if (!ready || openedFor.current === sessionId) return;
    const el = scrollRef.current;
    if (!el) return;
    openedFor.current = sessionId;
    holdUntil.current = performance.now() + OPEN_SETTLE_MS;
    el.scrollTop = el.scrollHeight;
    // Tell the library it's at the bottom (scrolling up in the last chat
    // released its lock) and drop any glide still running from that chat.
    void scrollToBottom('instant');
    away.current = false;
  }, [sessionId, ready, scrollRef, scrollToBottom]);

  useEffect(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!scroller || !content) return;
    // When the viewport grows the browser can clamp scrollTop down *before*
    // ResizeObserver runs. A scroll that still ends at the bottom is not
    // the reader scrolling up. Mark it before the library handles it.
    const onScroll = () => {
      if (state.isAtBottom && state.scrollDifference <= 0) state.ignoreScrollToTop = state.scrollTop;
    };
    scroller.addEventListener('scroll', onScroll, { capture: true, passive: true });
    // The library decides whether a scroll left the bottom in a 1 ms timer.
    // This listener is added after its own, so an equal timer reads the result.
    const afterScroll = () => { setTimeout(() => { away.current = !state.isAtBottom; }, 1); };
    scroller.addEventListener('scroll', afterScroll, { passive: true });
    let height = content.offsetHeight;
    const observer = new ResizeObserver(entries => {
      const shrank = content.offsetHeight < height;
      height = content.offsetHeight;
      if (shrank && away.current) stopScroll();
      if (!state.isAtBottom) return;
      if (performance.now() > holdUntil.current && !entries.some(entry => entry.target === scroller)) return;
      scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(scroller);
    observer.observe(content);
    return () => {
      observer.disconnect();
      scroller.removeEventListener('scroll', onScroll, true);
      scroller.removeEventListener('scroll', afterScroll);
    };
  }, [scrollRef, contentRef, stopScroll, state]);

  return null;
}

/** Start a fetch of the previous page once the user scrolls within this
 *  many pixels of the top — preload before they hit the very top so the
 *  older messages are usually already there. */
const SCROLL_UP_THRESHOLD_PX = 400;

/**
 * Infinite scroll-up. The transcript snapshot only loads the most recent
 * page (`CHAT_PAGE_SIZE`); this watches the scroll position and pages
 * older history in as the user nears the top, prepending it to the same
 * events cache.
 *
 * The hard part is keeping the viewport still while content grows ABOVE
 * it. `use-stick-to-bottom` only ever sticks to the *bottom* — on a
 * positive resize while scrolled up it calls a `scrollToBottom` that
 * immediately bails (we're not at the bottom), so it neither helps nor
 * fights us. We capture `scrollHeight/scrollTop` at trigger time and, in
 * a layout effect that runs the moment the older page commits (keyed on
 * the oldest event id), set `scrollTop = newHeight - prevHeight + prevTop`
 * — re-anchoring the exact message the user was reading. The layout
 * effect runs before the library's ResizeObserver fires, and our
 * programmatic scroll lands inside its resize window so it's correctly
 * ignored (no `isAtBottom` flip). Renders nothing.
 */
function ScrollUpPager({
  ready,
  hasOlder,
  isLoadingOlder,
  loadOlder,
  oldestEventId,
  topPageBlank,
}: {
  ready: boolean;
  hasOlder: boolean;
  isLoadingOlder: boolean;
  loadOlder: () => Promise<number>;
  oldestEventId: string | null;
  topPageBlank: boolean;
}) {
  const { scrollRef } = useStickToBottomContext();
  // Scroll metrics captured at trigger time; consumed by the layout
  // effect once the older page renders. Non-null = a load is in flight
  // and its prepend hasn't been anchored yet.
  const pending = useRef<{ prevHeight: number; prevTop: number } | null>(null);
  // Set right after a programmatic re-anchor, cleared by the scroll event it
  // provokes. The height math below assumes every height change happened
  // above the viewport; when a newly-loaded launch row causes previously
  // inline subagent events to collapse into it, height also disappears
  // *below*, so the re-anchor lands short and can even clamp to 0. Without
  // this guard that clamp looks like "user scrolled to the top" and pages
  // again, cascading through the entire history. One skipped scroll event
  // costs nothing; a genuine user scroll still pages normally.
  const justAnchored = useRef(false);

  const loadAnchored = useCallback(() => {
    const el = scrollRef.current;
    if (!el || pending.current) return;
    pending.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop };
    loadOlder()
      .then((added) => {
        // Empty page → no commit will change `oldestEventId`, so the
        // anchor effect won't run to clear this. Release it here.
        if (!added) pending.current = null;
      })
      .catch(() => {
        pending.current = null;
      });
  }, [scrollRef, loadOlder]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      if (justAnchored.current) {
        justAnchored.current = false;
        return;
      }
      if (!ready || !hasOlder || isLoadingOlder) return;
      if (el.scrollTop > SCROLL_UP_THRESHOLD_PX) return;
      loadAnchored();
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [scrollRef, ready, hasOlder, isLoadingOlder, loadAnchored]);

  useReadUntilShown({ blank: topPageBlank, hasOlder, isLoadingOlder, loadOlder: loadAnchored, oldestEventId });

  useIsoLayoutEffect(() => {
    const el = scrollRef.current;
    const p = pending.current;
    if (!el || !p) return;
    el.scrollTop = el.scrollHeight - p.prevHeight + p.prevTop;
    pending.current = null;
    justAnchored.current = true;
  }, [oldestEventId, scrollRef]);

  return null;
}

/**
 * Force-scrolls the conversation to the bottom whenever a new user
 * event lands. The Conversation's stick-to-bottom only auto-scrolls
 * when the user is already pinned to the bottom; without this, sending
 * a message while scrolled up leaves the new turn off-screen.
 *
 * Only a newer message in the chat already on screen counts. Loading a
 * chat or switching to another changes the latest user event too, and
 * that's an open (`OpenAtLatest` lands it), not a send to glide to.
 *
 * Lives inside `<Conversation>` so it can read the StickToBottom
 * context. Renders nothing.
 */
function ScrollOnSend({ sessionId, ready, trigger }: { sessionId: string; ready: boolean; trigger: string | null }) {
  const { scrollToBottom } = useStickToBottomContext();
  const seen = useRef<{ sessionId: string; trigger: string | null } | null>(null);
  useEffect(() => {
    if (!ready) return;
    const last = seen.current;
    seen.current = { sessionId, trigger };
    if (last?.sessionId === sessionId && trigger && trigger !== last.trigger) {
      scrollToBottom();
    }
  }, [sessionId, ready, trigger, scrollToBottom]);
  return null;
}

/**
 * `system`-source events are `type:"system"` telemetry/lifecycle markers
 * the adapter stores as `--- subtype ---` dividers (`init`, `mode`,
 * `thinking_tokens`, `task_started`/`task_notification`, `commands_changed`,
 * …). The set is open-ended — Claude Code / agentex add new subtypes freely
 * — so a denylist is endless whack-a-mole. We allowlist instead: render only
 * subtypes that carry genuine user value: a connected app's interactive
 * result, a server's form and how it ended, and an agent asking the person
 * into its browser and getting it back. Anything not
 * listed is dropped from the transcript but kept in `chat_events` (raw) for
 * debugging. If we later want to surface, say, a compaction boundary, it
 * should get a purpose-built styled affordance — not a raw divider — so add
 * it here only alongside that.
 */
const RENDERABLE_SYSTEM_SUBTYPES = new Set<string>([...MCP_TOOL_RESULT_EVENTS, MCP_FORM_EVENT, MCP_FORM_RESPONSE_EVENT, BROWSER_REQUEST_EVENT, BROWSER_HANDED_BACK_EVENT, GOAL_NOTE_EVENT, FILES_RESTORED_EVENT]);

/**
 * Drop transcript noise:
 *   - `system` events with subtype `init` — agentex always emits one
 *     at session start; the row is useful for the `externalSessionId`
 *     capture but adds nothing to the chat surface.
 *   - `result` events entirely — the row exists for analytics
 *     (cost/usage/stopReason live in `raw`), but the user-visible
 *     "turn complete" signal is the composer re-enabling. Rendering a
 *     pill after every turn just clutters the transcript.
 *   - `agent` events that are Claude Code's synthetic
 *     `No response requested.` placeholder — see the constant above.
 */
export function filterRenderable(events: ChatEventDTO[]): ChatEventDTO[] {
  return events.filter((e) => {
    if (e.source === 'result') return false;
    if (e.source === 'agent' && e.content === NO_RESPONSE_REQUESTED) return false;
    // Empty `thinking` rows carry no prose: current Claude and Codex models
    // return reasoning as a signature only (see
    // docs/agentex-thinking-capture-spec.md). An accordion that expands to
    // nothing is pure noise, so drop them. The renderer shows thinking again
    // the moment prose is present.
    if (e.source === 'thinking' && !(e.content ?? '').trim()) return false;
    if (e.source !== 'system') return true;
    if (decodeChatMessageReceipt(e) || e.content?.startsWith('coordination_')) return true;
    // Allowlist: render a system divider only for subtypes we've opted into
    // (none today). The subtype lives in `content` (the adapter stores
    // `event.subtype` there); `raw.subtype` is unreliable (`'unknown'` for
    // forward-compat events), so prefer `content`.
    // `rawSubtype` is lifted off the payload server-side so the transcript
    // doesn't need `raw` shipped at all. See lib/api/dto/chat-event.ts.
    const subtype = e.content ?? e.rawSubtype ?? '';
    return RENDERABLE_SYSTEM_SUBTYPES.has(subtype);
  });
}

'use client';

import { InlineAction } from '@/components/system/inline-action';

import { Card } from '@/components/system/card';
import { StatusBadge } from '@/components/system/status-badge';
import { Callout } from '@/components/system/callout';
import { ChoiceRow } from '@/components/system/choice-row';

import { Button } from '@/components/system/button';
import { parseSourceMarkers } from '@/lib/chat-sources/reference';
import { MessagePullLinks } from '@/components/chat-ui/references/message-pull-links';
import { SourceText, SourceMetadataProvider, type SourceChipTone } from '@/components/chat-ui/references/source-chip';
import { ConnectedView } from '@/components/mcp-apps/view';
import { MCP_TOOL_RESULT_EVENTS } from '@/lib/mcp-apps/metadata';
import { MCP_FORM_EVENT, MCP_FORM_RESPONSE_EVENT } from '@/lib/mcp-apps/form-events';
import { ConnectedForm } from '@/components/mcp-apps/form/connected-form';
import { ConnectedFormOutcome } from '@/components/mcp-apps/form/form-outcome';
import { Message, MessageContent } from '@/components/ai-elements/message';
import { AgentResponse } from '@/components/chat-ui/messages/agent-response';
import { IncomingDeliveryStatus } from '@/components/chat-ui/coordination/controls';
import { ReturnedChatArchive } from '@/components/chat-ui/coordination/returned-chat-archive';
import { CoordinationApproval, CoordinationText } from '@/components/chat-ui/coordination/approval-card';
import { CopyMessageButton } from '@/components/chat-ui/messages/copy-message-button';
import { MessageEntityChip, type EntityLookup } from '@/components/chat-ui/references/message-entity-chip';
import { MessageFileChip } from '@/components/chat-ui/artifacts/message-file-chip';
import { MessageFileStrip } from '@/components/chat-ui/artifacts/message-file-strip';
import { layoutMessageFiles } from '@/components/chat-ui/artifacts/message-file-strip-layout';
import { isNoMessageReply } from '@/lib/heartbeat/prompt';
import { SenderChip } from '@/components/chat-ui/messages/sender-chip';
import { EditableMessage } from '@/components/chat-ui/forks/editable-message';
import { EditedMark } from '@/components/chat-ui/forks/edited-mark';
import { ForkButton, type ForkKind } from '@/components/chat-ui/forks/fork-actions';
import { ChatMessageLink } from '@/components/chat-ui/messages/chat-message-link';
import { agentMessagePresentation, decodeChatMessageReceipt, messageBody, returnedChatOf } from '@/lib/sessions/chat-message';
import { VoiceSentBadge } from '@/components/chat-ui/messages/voice-sent-badge';
import { EntityEditChip, parseEntityEditTool } from '@/components/chat-ui/edits/entity-edit-chip';
import type { Attachment } from '@/db/types';
import { useClaudeAuthStatus, useClaudeLogin } from '@/hooks/use-claude-login';
import type { ClientEventStatus } from '@/hooks/use-execution';
import { trpc } from '@/lib/trpc/client';
import { useCancelDelivery, useDeliveries, useRetrySend, useSendMessage, useSessionEntities, useSessionEvents } from '@/hooks/use-execution';
import { useHarnessConnection, useRecheckHarnessConnection } from '@/hooks/use-harness-connection';
import { useWorkspaces } from '@/hooks/use-workspaces';
import { displaySkillReferences } from '@/lib/agent-skills/parse-invocation';
import { hot } from '@/lib/_debug/hot-path';
import type { ChatEventRecord } from '@/lib/api/dto/records';
import { sessionsApi } from '@/lib/api/sessions';
import { dispatchOpenReference } from '@/lib/entity-refs/open-event';
import {
	parseEntitySegments,
	type EntitySegment
} from '@/lib/entity-refs/parse-markers';
import { approvalResponseView } from '@/lib/executions/integration-approvals';
import { computeEditDiff } from '@/lib/executions/edit-diff';
import { extractPullRequestUrl } from '@/lib/executions/pr-link';
import { describeToolCall, describeToolResult, fileTargetPath, isSubagentTool, toolDisplayName, type ToolGlyph } from '@/lib/executions/tool-display';
import { decodeBackgroundTaskEvent, isSubagentTaskType } from '@/lib/executor/background-task-event';
import { DEFAULT_HARNESS, harnessDefinition, isKnownHarnessId, type HarnessId } from '@/lib/harness/registry';
import { cn } from '@/lib/utils';
import { useMutation, skipToken, useQuery } from '@tanstack/react-query';
import {
	AlertTriangle,
	ArrowRightLeft,
	ArrowUpRight, Bot,
	Boxes,
	CheckCircle2,
	ChevronRight,
	CircleSlash,
	ClipboardList,
	FilePlus,
	FileText,
	Globe,
	HelpCircle,
	Hourglass,
	ListTodo,
	Loader2,
	LogIn,
	MessageCircleMore,
	MessageSquare,
	Pencil,
	RefreshCw,
	Search,
	ShieldAlert,
	ShieldCheck,
	SquareTerminal,
	Terminal,
	Wrench,
	XCircle,
	ClockArrowUp,
	Repeat
} from 'lucide-react';
import { clockTime, whenShort } from '@/components/chat-ui/queue/send-later-time';
import { useMemo, useState, type ReactNode } from 'react';
import { backgroundTaskOutcomePresentation } from './background-task-presentation';
import { useBackgroundTaskForCall } from './background-task-context';
import { ranInBackground } from '@/lib/executions/main-feed';
import { isSubagentEvent } from '@/lib/executions/subagent';
import { BrowserHandedBack, BrowserRequestCard } from '@/components/chat-ui/approvals/browser-request-card';
import { ConnectionRequestCard } from '@/components/chat-ui/approvals/connection-request-card';
import { RestoreEvent } from '@/components/chat-ui/turn-changes/restore-event';
import { FILES_RESTORED_EVENT } from '@/lib/turn-changes/view';
import { BROWSER_HANDED_BACK_EVENT, BROWSER_REQUEST_EVENT } from '@/lib/browser/request-events';
import { GoalNote } from '@/components/chat-ui/goal/goal-note';
import { GOAL_NOTE_EVENT } from '@/lib/goals/goal';
import { IntegrationApprovalCard } from '@/components/chat-ui/approvals/integration-approval-card';
import { DiffLines, FileChip } from '@/components/chat-ui/artifacts/file-chip';
import { ResultRenderer } from '@/components/chat-ui/handoffs/result-renderer';
import { ReturnedReviewLine } from '@/components/chat-ui/handoffs/review-line';
import type { ReturnedReview } from '@/lib/work-results/review-words';
import type { HandoffPlacement } from '@/components/chat-ui/activity/transcript-grouping';
import { resultEventId } from '@/components/chat-ui/handoffs/presentation';
import { PreparationStatus } from '@/components/chat-ui/handoffs/preparation-status';
import { EmailComposer } from '@/components/chat-ui/email/email-composer';
import { parseEmailDraft } from '@/lib/email/validation';
import { useChatCapabilities } from '@/components/chat-ui/chat-capabilities';

interface ExecutionEventProps {
  event: ChatEventRecord;
  /** Owning session id — needed for actions that re-dispatch into the session. */
  sessionId?: string;
  /** True when this is the literal last event in the transcript. */
  isLast?: boolean;
  /** The agent's latest reply in a chat that isn't working: it says when it came. */
  isLatestReply?: boolean;
  /**
   * True when this event represents an unresolved condition that the
   * user still needs to act on. Computed by the transcript (e.g., an
   * `auth_required` with no subsequent user message). Distinct from
   * `isLast` because trailing system/result events from the same failed
   * turn shouldn't demote the actionable state.
   */
  isLatestUnresolved?: boolean;
  /** How the chat can go back to this message, when it can (`forkableMessages`). */
  forkKind?: ForkKind;
  /** True when this client sent the message via voice this session. */
  voiceSent?: boolean;
  /**
   * Client-only status overlay for optimistic user messages. Present
   * only while a POST is in flight or has failed; cleared once the
   * persisted row arrives. Drives the failed-bubble retry CTA so the
   * user knows their send didn't reach the DB.
   */
  clientStatus?: ClientEventStatus;
  /**
   * Paired `tool_result` rows keyed by `externalToolCallId`. In condensed
   * mode the transcript suppresses standalone result rows and merges the
   * result's summary ("150 lines", "exit 1") onto the matching tool_call
   * row — Conductor-style. Absent in full mode (results render on their
   * own).
   */
  resultByCallId?: Map<string, ChatEventRecord>;
  /**
   * Subagent transcripts keyed by the `tool_use` id of the call that
   * launched them. A subagent-spawning `tool_call` row expands into its
   * child's events instead of leaving them loose in the parent conversation.
   * Passed down recursively so a subagent that spawns its own subagent
   * nests correctly.
   */
  subagentEventsByCallId?: Map<string, ChatEventRecord[]>;
  /**
   * Tool call ids already open above this row in the nesting stack. Nesting
   * recurses through provider-supplied ids, so a duplicated id would render a
   * group inside itself forever and hang the tab. Cheap insurance against
   * malformed data; empty in the normal case.
   */
  nestedAncestorCallIds?: ReadonlySet<string>;
  /**
   * For an `approval_request` leader row: every request row its card
   * covers (a batch of the same integration action folds into one card, see
   * lib/executions/integration-approvals.ts). Absent → the row stands alone.
   */
  approvalGroup?: readonly ChatEventRecord[];
  /** For a handoff row: how it shows given what came after it (transcript-grouping.ts). */
  handoff?: HandoffPlacement;
}

/** The small line above a message the main agent sent from a check-in's note. */
function CheckInOrigin({ sessionId, at }: { sessionId: string; at: string }) {
  const time = new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return (
    <div className="flex text-muted-foreground">
      <ChatMessageLink sessionId={sessionId} label="From" title={`a check-in at ${time}`} direction="incoming" compact />
    </div>
  );
}

/**
 * Render a single chat_events row by its `source`. Source enum values
 * (defined in chat-sessions.md) discriminate styling:
 *
 *   - user / agent — wrap in AI Elements `Message` so we get the same
 *     bubble styling as the rest of the app.
 *   - thinking — collapsed dim italic with expand affordance.
 *   - tool_call / tool_result — collapsible cards, paired visually.
 *   - system / result / background_task / recap / rate_limit / error / unknown — bespoke.
 */
/**
 * Tools that only read or search, under names tool-display doesn't classify
 * (OpenCode's lowercase built-ins, Codex's web search). A PR link in what they
 * return is something they found, not a PR the call made.
 */
const MENTION_ONLY_TOOLS: ReadonlySet<string> = new Set(['read', 'grep', 'glob', 'list', 'webfetch', 'websearch', 'codesearch', 'web_search', 'webSearch']);

export function ExecutionEvent({ event, sessionId, isLatestUnresolved, isLatestReply, forkKind, voiceSent, clientStatus, resultByCallId, subagentEventsByCallId, nestedAncestorCallIds, approvalGroup, handoff }: ExecutionEventProps) {
  hot(`render ExecutionEvent[${event.source}]`);
  const [expanded, setExpanded] = useState(false);
  const capabilities = useChatCapabilities();
  const backgroundTask = useBackgroundTaskForCall(event.source === 'tool_call' ? event.externalToolCallId : null);
  const coordinationMessage = (event.raw as {agentCoordination?: {checkIn?: {at?: string}; pullWatch?: {note?: boolean}; review?: ReturnedReview; deliveryId?: string; content?: string; senderKind?: string; sourceSessionId?: string; sourceEventId?: string; kind?: string; directions?: string; originalRequest?: string; relatedRequestId?: string; lateFollowup?: boolean}} | null)?.agentCoordination;
  // A system-authored outcome retains its saved role and error source, with
  // the same provenance and full-message presentation as other received sends.
  const presentationSource = event.source === 'error' && coordinationMessage ? 'user' : event.source;

  switch (presentationSource) {
    case 'email_draft': {
      const draft = parseEmailDraft(event.content);
      return draft ? <EmailComposer key={event.id} id={event.id} sessionId={event.sessionId} initial={draft} /> : <p className="text-xs text-muted-foreground">Email draft is unavailable.</p>;
    }
    case 'work_result': {
      const id = resultEventId(event);
      return id ? <ResultRenderer resultId={id} placement={handoff} sessionId={sessionId} /> : <p className="text-xs text-muted-foreground">Saved handoff reference is unavailable.</p>;
    }
    case 'user': {
      const metadata = coordinationMessage;
      const sourceId = metadata?.sourceSessionId ?? event.senderSessionId;
      // A check-in's note is for the main agent. What the person reads is its
      // reply, and this says why it spoke and opens what prompted it.
      if (metadata?.checkIn && sourceId) return <CheckInOrigin sessionId={sourceId} at={metadata.checkIn.at ?? event.createdAt} />;
      if (metadata?.review) return (
        <ReturnedReviewLine review={metadata.review} content={metadata.content ?? ''} attachments={event.attachments ?? []}>
          {metadata.deliveryId && sessionId && <IncomingDeliveryStatus sessionId={sessionId} deliveryId={metadata.deliveryId} />}
        </ReturnedReviewLine>
      );
      const origin = metadata ? { body: metadata.content ?? event.content ?? '', originalRequest: metadata.originalRequest ?? null, label: metadata.senderKind === 'human' ? 'Shared by you' : metadata.pullWatch ? 'Pull request watch' : metadata.senderKind === 'system' ? 'Ri coordination update' : metadata.kind === 'request' ? 'Request from' : metadata.kind === 'answer' ? 'Answer from' : 'Message from' }
        : event.senderSessionId ? agentMessagePresentation(event.content ?? '', event.senderSessionId) : null;
      // A schedule's message reads as the message, with the schedule named under it.
      const content = displaySkillReferences(messageBody(event));
      // A result another chat returned: archive that chat right here, once read.
      const returned = origin ? returnedChatOf(event) : null;
      const segments = parseEntitySegments(content);
      const hasMarkers = segments.some((s) => s.kind === 'marker') || content.includes('[[source:');
      const isFailed = clientStatus?.status === 'failed';
      const isSending = clientStatus?.status === 'sending';
      const draw = (edit: ReactNode) => (
        <Card padding="none" surface={origin ? "track" : "plain"} className={cn("group flex flex-col", origin && "max-w-[95%]")}>
          {sourceId ? <SenderChip senderSessionId={sourceId} eventId={metadata?.sourceEventId} label={origin?.label ?? 'Message from'} action={returned && <ReturnedChatArchive sessionId={returned.sessionId} />} /> : origin && <p className="px-3 py-2 text-xs text-muted-foreground">{origin.label}{metadata?.senderKind !== 'system' && ' · Source chat unavailable'}</p>}
          {metadata?.directions && <div className="border-t px-3 py-2 text-xs"><p className="mb-1 font-medium">Your directions</p><CoordinationText text={metadata.directions} /></div>}
          {metadata?.senderKind === 'human' && <p className="px-3 pt-2 text-[11px] font-medium text-muted-foreground">Quoted source material</p>}
          {metadata?.lateFollowup && <p className="px-3 pt-2 text-[11px] text-muted-foreground">Follow-up received after completion</p>}
          <Message from={origin ? 'assistant' : 'user'} className={origin ? 'max-w-full border-t border-border/70 px-3 py-3' : undefined}>
            <MessageContent
              className={cn(
                'text-[12.5px] whitespace-pre-wrap break-words',
                isFailed && 'opacity-70 border border-destructive/40',
              )}
            >
              {origin ? (
                <CoordinationText text={content}>
                  {hasMarkers ? <RenderMessageSegments segments={segments} attachments={event.attachments ?? []} sessionId={sessionId} eventId={event.id} tone="surface" /> : undefined}
                </CoordinationText>
              ) : (
                hasMarkers ? <RenderMessageSegments segments={segments} attachments={event.attachments ?? []} sessionId={sessionId} eventId={event.id} tone="bubble" /> : <MessagePullLinks text={content} />
              )}
            </MessageContent>
          </Message>
          {origin?.originalRequest && <details className="mx-3 mb-2 text-[11px] text-muted-foreground">
            <summary className="w-fit cursor-pointer rounded py-1 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Original request</summary>
            <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-5">{origin.originalRequest}</p>
          </details>}
          {metadata?.deliveryId && !metadata.pullWatch?.note && sessionId && <IncomingDeliveryStatus sessionId={sessionId} deliveryId={metadata.deliveryId} />}
          {voiceSent && <VoiceSentBadge />}
          {event.sentLaterAt && <SentLaterLine sendAt={event.sentLaterAt} sentAt={event.createdAt} afterLimit={event.sentAfterLimit === true} />}
          {event.sentAfterRestart && (
            <div className="self-end mt-0.5 flex items-center gap-1 text-[10.5px] text-muted-foreground/70">
              <RefreshCw size={10} aria-hidden />
              <span>Ri restarted and sent this to carry on</span>
            </div>
          )}
          {event.fromSchedule && !origin && (
            <div className="self-end mt-0.5 flex items-center gap-1 text-[10.5px] text-muted-foreground/70">
              <Repeat size={10} aria-hidden />
              <span>From a schedule: {event.fromSchedule.name}</span>
            </div>
          )}
          {event.earlierVersion && <EditedMark versionId={event.earlierVersion} />}
          <PreparationStatus event={event} />
          {isFailed && sessionId && (
            <FailedSendBadge sessionId={sessionId} eventId={event.id} error={clientStatus?.error} />
          )}
          {isSending && (
            <div className="self-end mt-0.5 flex items-center gap-1 text-[10.5px] text-muted-foreground/70">
              <Loader2 size={10} className="animate-spin" />
              <span>Sending…</span>
            </div>
          )}
          {capabilities.deliveryReceipts && sessionId && !isFailed && !isSending && (
            <DeliveryLine sessionId={sessionId} eventId={event.id} content={content} attachments={event.attachments ?? []} />
          )}
          {event.content && (
            <CopyMessageButton
              text={event.content ? displaySkillReferences(event.content) : event.content}
              eventId={event.id} sessionId={sessionId}
              align={origin ? 'left' : 'right'}
              alwaysVisible={!!origin}
              timestamp={event.createdAt}
              actions={edit}
              className={origin ? 'mx-3 mb-2' : undefined}
            />
          )}
        </Card>
      );
      return <EditableMessage event={event} canEdit={forkKind === 'edit' && !clientStatus}>{draw}</EditableMessage>;
    }

    case 'agent': {
      // The main agent chose not to pass a check-in's note on.
      if (isNoMessageReply(event.content)) return null;
      // A subagent's note is work in progress, not a reply to the person:
      // one quiet line in its log, opened on click, like a thinking row.
      if (isSubagentEvent(event)) {
        const note = (event.content ?? '').trim();
        if (!note) return null;
        return (
          <InlineAction purpose="caption"
            onClick={() => setExpanded((v) => !v)}
            className="group/row w-full text-left"
            data-slot="subagent-note"
          >
            <div className="flex items-center gap-1.5">
              <RowDisclosure expanded={expanded}>
                <MessageSquare size={11} className="opacity-50" />
              </RowDisclosure>
              <span className="truncate">{expanded ? 'Note' : truncate(note, 120)}</span>
            </div>
            {expanded && (
              <div className="mt-1.5 ml-5 border-l border-border/50 pl-3 whitespace-pre-wrap break-words text-muted-foreground/80">
                {note}
              </div>
            )}
          </InlineAction>
        );
      }
      return (
        <div className="group flex flex-col">
          <Message from="assistant">
            <MessageContent className="text-[12.5px] leading-relaxed">
              <AgentResponse text={event.content ?? ''} sessionId={sessionId} />
            </MessageContent>
          </Message>
          {event.content && (
            <CopyMessageButton
              text={event.content}
              eventId={event.id} sessionId={sessionId}
              align="left"
              alwaysVisible
              timestamp={event.createdAt}
              age={isLatestReply ? event.createdAt : null}
              actions={forkKind === 'reply' && <ForkButton eventId={event.id} />}
            />
          )}
        </div>
      );
    }

    case 'thinking': {
      const content = (event.content ?? '').trim();
      // Empty thinking rows (current Claude and Codex models return no
      // reasoning text, see docs/agentex-thinking-capture-spec.md) carry no
      // signal, so don't render a click-to-see-nothing accordion. The
      // transcript also filters these, this is a belt-and-suspenders guard.
      if (!content) return null;
      return (
        <InlineAction purpose="caption"
          onClick={() => setExpanded((v) => !v)}
          className="group/row w-full text-left italic"
        >
          <div className="flex items-center gap-1.5">
            <RowDisclosure expanded={expanded}>
              <MessageCircleMore size={11} className="opacity-50" />
            </RowDisclosure>
            <span className="truncate">{expanded ? 'Thinking' : truncate(content, 88)}</span>
          </div>
          {expanded && (
            <div className="mt-1.5 ml-5 pl-3 border-l border-border/50 whitespace-pre-wrap break-words not-italic text-muted-foreground/80">
              {content}
            </div>
          )}
        </InlineAction>
      );
    }

    case 'tool_call': {
      const d = describeToolCall(event.toolName, event.toolInput);
      // File tools render an interactive FileChip (icon + name + diff
      // counts, hover→diff, click→open in viewer) instead of the plain
      // target text. Reads have no diff; edits/writes/patches do.
      const filePath = fileTargetPath(event.toolName, event.toolInput);
      const editDiff = filePath ? computeEditDiff(event.toolName, event.toolInput) : null;
      // Agent edits to the focused note/task (in-document chat) render a
      // "view changes" chip → diff modal + undo, instead of raw params.
      const entityEdit = parseEntityEditTool(event.toolName, event.toolInput);
      // Merged result summary ("150 lines", "exit 1") from the paired
      // tool_result, when the transcript handed us the pairing map.
      const paired = event.externalToolCallId
        ? resultByCallId?.get(event.externalToolCallId)
        : undefined;
      const resultSummary = paired
        ? describeToolResult(event.toolName, paired.content, paired.toolExitCode)
        : null;
      const pairedError = paired?.toolIsError === true;
      const resultText = paired?.content ?? '';
      // Work the agent left running in the background ends here, on the row
      // that started it, not as a row of its own (lib/executions/main-feed.ts).
      // Its result only says it started, so the task's outcome replaces it.
      const leftRunning = backgroundTask && ranInBackground(event) ? backgroundTask : undefined;
      const leftRunningOutcome = leftRunning && !leftRunning.isActive
        ? backgroundTaskOutcomePresentation(leftRunning.status)
        : null;
      // A PR this call made or touched: a command's output (`gh pr create`) or
      // a GitHub tool's result. Reading, searching and fetching only mention
      // PRs, and a web search that listed one showed it as this call's PR.
      const pr = d.kind === 'read' || d.kind === 'search' || d.kind === 'web' || MENTION_ONLY_TOOLS.has(event.toolName ?? '') ? null
        : extractPullRequestUrl(paired?.content) ??
          extractPullRequestUrl(typeof event.toolInput === 'string' ? event.toolInput : null);
      // A call that spawns nested work owns that work's whole transcript.
      // Those events arrive on this session's stream tagged with this call's
      // id; showing them here is what keeps them out of the parent
      // conversation. Subagent launches (`Agent`) are the common case, but
      // `Skill` nests its tool calls the same way — both read better folded
      // under the thing that caused them.
      // Refuse to descend into a call already open above us. With well-formed
      // data this never triggers; with a duplicated tool id it is the
      // difference between a missing row and a frozen tab.
      const alreadyOpen = Boolean(
        event.externalToolCallId && nestedAncestorCallIds?.has(event.externalToolCallId),
      );
      const nestedEvents = event.externalToolCallId && !alreadyOpen
        ? subagentEventsByCallId?.get(event.externalToolCallId)
        : undefined;
      const hasNested = Boolean(nestedEvents?.length);
      // Only badge it as an agent when it really spawned one; a Skill's
      // nested tool calls are the session's own work, just scoped.
      const nestedIsSubagent = isSubagentTool(event.toolName);
      return (
        <div className="group/row w-full text-[11px]">
          {/* What an agent calls its work can be any length, so on a narrow
              screen the detail or file name goes first, then the label is
              cut. What trails (a PR, a result) always shows. */}
          <div className="flex items-center gap-1.5 min-w-0">
            <Button
              onClick={() => setExpanded((v) => !v)}
              variant="ghost"
              size="xs"
              className="flex min-w-0 shrink items-center gap-1.5"
            >
              <RowDisclosure expanded={expanded}>
                <ToolGlyphIcon glyph={d.glyph} />
              </RowDisclosure>
              <span className={cn('truncate leading-normal', d.mono ? 'font-mono text-foreground/90' : 'font-medium text-foreground/90')}>
                {d.verb}
              </span>
            </Button>
            {entityEdit ? (
              <EntityEditChip entityType={entityEdit.entityType} entityId={entityEdit.entityId} />
            ) : filePath ? (
              <FileChip path={filePath} diff={editDiff} sessionId={event.sessionId} className="gives-way" />
            ) : (
              <>
                {d.target && (
                  <StatusBadge code className="max-w-[40%]">
                    <span className="truncate">{d.target}</span>
                  </StatusBadge>
                )}
                {d.detail && d.detail !== d.target && (
                  <InlineAction code  onClick={() => setExpanded((v) => !v)} className="@container flex-1 text-left">
                    {/* Too narrow to read, it would be a stray letter. */}
                    <span className="block truncate @max-[3rem]:hidden">{d.detail}</span>
                  </InlineAction>
                )}
              </>
            )}
            <div className="ml-auto flex flex-shrink-0 items-center gap-2 pl-1.5">
              {pr && <PrLink url={pr.url} number={pr.number} />}
              {hasNested && (
                <span className="flex items-center gap-1 text-[10.5px] text-muted-foreground/55">
                  {nestedIsSubagent && <Bot size={10} className="flex-shrink-0" />}
                  <span className="tabular-nums">{nestedStepLabel(nestedEvents!)}</span>
                </span>
              )}
              {leftRunning ? (
                <span
                  className={cn(
                    'text-[10.5px]',
                    leftRunningOutcome?.tone === 'failure' ? 'text-red-500' : 'text-muted-foreground/55',
                  )}
                >
                  {leftRunningOutcome?.label ?? 'in background'}
                </span>
              ) : (resultSummary || pairedError) && (
                <span className="tabular-nums text-[10.5px] text-muted-foreground/55">
                  {pairedError && !resultSummary ? 'error' : resultSummary}
                </span>
              )}
            </div>
          </div>
          {expanded && (
            <div className="mt-2 ml-5 space-y-2">
              {filePath && (
                <div className="font-mono text-[10.5px] text-muted-foreground/60 break-all">{filePath}</div>
              )}
              {editDiff && editDiff.lines.length > 0 ? (
                <DiffLines lines={editDiff.lines} className="border-l border-border/40" />
              ) : (
                // A subagent launch's input is the prompt the user already
                // wrote — up to 10.6KB of it in the real corpus. Expanding the
                // row means "show me what the subagent did", so the prompt
                // gets its own disclosure rather than burying the transcript.
                event.toolInput != null && (hasNested ? (
                  <CollapsedToolInput input={event.toolInput} />
                ) : (
                  <pre className="text-[10.5px] text-muted-foreground bg-muted/30 rounded p-2 overflow-x-auto whitespace-pre-wrap break-words">
                    {typeof event.toolInput === 'string' ? event.toolInput : JSON.stringify(event.toolInput, null, 2)}
                  </pre>
                ))
              )}
              {hasNested && (
                <NestedTranscript
                  events={nestedEvents!}
                  sessionId={sessionId}
                  resultByCallId={resultByCallId}
                  subagentEventsByCallId={subagentEventsByCallId}
                  ancestorCallIds={nestedAncestorCallIds}
                  ownCallId={event.externalToolCallId}
                />
              )}
              {/* Left running, its result only said it started: the task's
                  own summary below says how it went. */}
              {paired && resultText && !leftRunning && (
                <pre className="text-[10.5px] text-muted-foreground whitespace-pre-wrap wrap-anywhere font-mono border-l border-border/40 pl-2">
                  {resultText.length > 4000 ? resultText.slice(0, 4000) + '…' : resultText}
                </pre>
              )}
              {leftRunning?.summary && (
                <div className="whitespace-pre-wrap break-words border-l border-border/40 pl-2 text-[10.5px] text-muted-foreground">
                  {leftRunning.summary}
                </div>
              )}
            </div>
          )}
        </div>
      );
    }

    case 'tool_result': {
      // Tool errors are NOT styled red — a failed grep / missing file is
      // usually noise the agent handles itself, not something the user
      // needs alerted to. Same neutral treatment as a normal result; the
      // word "error" + the expandable body is enough for anyone digging in.
      const isError = event.toolIsError === true;
      const text = event.content ?? '';
      return (
        <InlineAction purpose="caption"
          onClick={() => setExpanded((v) => !v)}
          className="w-full text-left"
        >
          <div className="flex items-center gap-1.5 min-w-0 text-muted-foreground/70">
            <ChevronRight size={11} className={cn('flex-shrink-0 transition-transform text-muted-foreground/40', expanded && 'rotate-90')} />
            <span className="flex-shrink-0">{isError ? 'Error' : 'Result'}</span>
            {!expanded && text && (
              <span className="truncate text-muted-foreground/55">{truncate(text, 88)}</span>
            )}
          </div>
          {expanded && text && (
            <pre className="mt-2 ml-5 text-[10.5px] text-muted-foreground whitespace-pre-wrap wrap-anywhere font-mono">
              {text}
            </pre>
          )}
        </InlineAction>
      );
    }

    case 'background_task': {
      const task = decodeBackgroundTaskEvent(event.raw);
      const taskType = task?.taskType;
      const outcome = backgroundTaskOutcomePresentation(task?.status);
      const isSubagent = isSubagentTaskType(taskType);
      const label = `${isSubagent ? 'Subagent' : 'Background task'} ${outcome.label}`;
      const summary = task?.summary ?? event.content ?? '';
      const description = task?.description ?? '';
      const TaskIcon = isSubagent
        ? Bot
        : taskType === 'process' || taskType === 'local_bash'
          ? Terminal
          : Boxes;
      const OutcomeIcon = outcome.tone === 'failure'
        ? XCircle
        : outcome.tone === 'stopped'
          ? CircleSlash
          : CheckCircle2;
      // Muted unless it failed: a green check here sat right above a
      // handoff's "Checked" list and read as part of it.
      const outcomeColor = outcome.tone === 'failure' ? 'text-red-500' : 'text-muted-foreground';

      return (
        <InlineAction purpose="caption"
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="group/row w-full text-left"
        >
          <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground/80">
            <RowDisclosure expanded={expanded}>
              <TaskIcon size={11} className={outcomeColor} />
            </RowDisclosure>
            <span className="shrink-0 font-medium text-foreground/80">{label}</span>
            {description && (
              <span className="truncate text-muted-foreground/60">{description}</span>
            )}
            <span className="ml-auto shrink-0">
              <OutcomeIcon size={11} className={outcomeColor} />
            </span>
          </div>
          {expanded && summary && (
            <div className="mt-1.5 ml-5 whitespace-pre-wrap break-words border-l border-border/50 pl-3 text-muted-foreground/80">
              {summary}
            </div>
          )}
        </InlineAction>
      );
    }

    case 'continuation': {
      // Continued on another device (P4.3): once in the chat, with the
      // handoff the fresh session there started from.
      const info = (event.raw ?? {}) as { from?: string; checkpoint?: { sha?: string }; handoff?: string };
      return (
        <div className="my-2 text-[11px] text-muted-foreground">
          <InlineAction purpose="caption" type="button" onClick={() => setExpanded((v) => !v)} className="flex w-full items-center gap-2">
            <div className="h-px flex-1 bg-border/60" />
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground/80">
              <ArrowRightLeft size={11} />
              {event.content}
            </span>
            {info.from && <span className="text-muted-foreground/70">from {info.from}</span>}
            {info.checkpoint?.sha && <span className="font-mono text-muted-foreground/60">{info.checkpoint.sha.slice(0, 7)}</span>}
            <div className="h-px flex-1 bg-border/60" />
          </InlineAction>
          {expanded && info.handoff && (
            <div className="mx-auto mt-1.5 max-w-2xl whitespace-pre-wrap break-words rounded-md border border-border/60 px-3 py-2 text-[11.5px] text-muted-foreground/90">
              {info.handoff}
            </div>
          )}
        </div>
      );
    }

    case 'system': {
      const coordination = (event.raw as {agentCoordination?: {deliveryId?: string}} | null)?.agentCoordination;
      if (['coordination_proposed', 'coordination_send_failed'].includes(event.content ?? '') && coordination?.deliveryId) return <CoordinationApproval sessionId={event.sessionId} deliveryId={coordination.deliveryId} />;
      if (event.content === 'coordination_decision') return null;
      if (event.content === 'coordination_hold') return <p className="text-center text-[11px] text-muted-foreground">{(coordination as {held?: boolean})?.held ? 'Hold on for this chat' : 'Hold released for this chat'}</p>;
      if (event.content === 'coordination_initialized') return <p className="text-center text-[11px] text-muted-foreground">Coordination permission inherited at chat creation</p>;
      if (event.content === 'coordination_human_direction') return <p className="text-center text-[11px] text-muted-foreground">Human direction joined the assigned turn</p>;
      const receipt = decodeChatMessageReceipt(event);
      if (receipt) {
        return <ChatMessageLink sessionId={receipt.targetSessionId} eventId={receipt.targetEventId} label="Sent to" direction="outgoing" preview={receipt.preview} />;
      }
      if (MCP_TOOL_RESULT_EVENTS.has(event.content ?? '')) return <ConnectedView captureId={event.id} chatId={event.sessionId} />;
      if (event.content === MCP_FORM_EVENT) return <ConnectedForm formId={event.id} />;
      if (event.content === MCP_FORM_RESPONSE_EVENT) return <ConnectedFormOutcome raw={event.raw} />;
      if (event.content === FILES_RESTORED_EVENT) return <RestoreEvent restoreId={event.id} />;
      if (event.content === BROWSER_REQUEST_EVENT) return <BrowserRequestCard event={event} sessionId={sessionId} />;
      if (event.content === BROWSER_HANDED_BACK_EVENT) return <BrowserHandedBack raw={event.raw} />;
      if (event.content === GOAL_NOTE_EVENT) return <GoalNote raw={event.raw} />;
      return (
        <div className="flex items-center gap-2 my-1 text-[10px] text-muted-foreground/70">
          <div className="flex-1 h-px bg-border/60" />
          <span className="italic">{event.content ?? 'system'}</span>
          <div className="flex-1 h-px bg-border/60" />
        </div>
      );
    }

    case 'rate_limit':
      return (
        <div className="flex">
          <StatusBadge tone="warning">{event.content ?? 'Rate limit'}</StatusBadge>
        </div>
      );

    case 'error':
      return (
        <Callout padding="sm" density="compact" tone={"error"} >
          <div className="flex items-center gap-1.5 font-medium">
            <AlertTriangle size={11} />
            <span>Error</span>
          </div>
          {event.content && <div className="mt-1 text-foreground/80">{event.content}</div>}
        </Callout>
      );

    case 'auth_required':
      return (
        <AuthRequiredBanner
          event={event}
          sessionId={sessionId}
          isActionable={isLatestUnresolved ?? false}
        />
      );

    case 'approval_request':
      return (
        <IntegrationApprovalCard
          rows={approvalGroup ?? [event]}
          sessionId={sessionId}
          isLatest={isLatestUnresolved ?? false}
        />
      );

    case 'approval_response': {
      // The user's answer on an approval card, at the point in the
      // conversation where they gave it (right-aligned: it's their turn).
      const outcome = approvalResponseView(event)?.outcome;
      const tone = outcome === 'deny' ? 'danger' : outcome === 'settled' ? 'neutral' : 'success';
      return (
        <div className="flex justify-end">
          <StatusBadge tone={tone}>
            {outcome === 'deny' ? <ShieldAlert /> : <ShieldCheck />}
            <span>{event.content ?? (outcome === 'deny' ? 'Denied' : 'Approved')}</span>
          </StatusBadge>
        </div>
      );
    }

    case 'connection_request':
      return <ConnectionRequestCard event={event} sessionId={sessionId} />;

    case 'connection_response': {
      // The user's answer on a Connect card, where they gave it (right-aligned: their turn).
      const declined = event.toolIsError === true;
      return (
        <div className="flex justify-end">
          <StatusBadge tone={declined ? 'neutral' : 'success'}>
            {declined ? <CircleSlash /> : <ShieldCheck />}
            <span>{event.content ?? (declined ? 'Not now' : 'Connected')}</span>
          </StatusBadge>
        </div>
      );
    }

    case 'recap':
      return (
        <div className="flex items-center gap-2 my-2 text-[10px] text-muted-foreground/80">
          <div className="flex-1 h-px bg-border" />
          <RefreshCw size={11} />
          <span>{event.content ?? 'Resumed'}</span>
          <div className="flex-1 h-px bg-border" />
        </div>
      );

    case 'permission_request': {
      const tool = event.toolName ? toolDisplayName(event.toolName) : 'tool';
      const summary = summarizeToolInput(event.toolInput);
      return (
        <Callout padding="sm" density="compact" tone={"info"} >
          <div className="flex items-center gap-1.5 text-[11px]">
            <ShieldCheck size={11} className="text-blue-500" />
            <span className="shrink-0 text-foreground/90">Permission requested</span>
            <span className="max-w-[40%] shrink-0 truncate text-muted-foreground/60 font-mono">{tool}</span>
            {summary && <span className="text-muted-foreground/70 truncate">{summary}</span>}
          </div>
          {event.content && (
            <div className="mt-1 ml-5 text-[11px] text-muted-foreground/80">
              {event.content}
            </div>
          )}
        </Callout>
      );
    }

    case 'permission_response': {
      const allowed = !event.toolIsError;
      return (
        <StatusBadge tone={allowed ? 'success' : 'danger'}>
          {allowed ? <ShieldCheck /> : <ShieldAlert />}
          <span className="shrink-0">{allowed ? 'Allowed' : 'Denied'}</span>
          {event.content && event.content !== (allowed ? 'allowed' : 'denied') && (
            <span className="font-normal opacity-80">: {event.content}</span>
          )}
        </StatusBadge>
      );
    }

    case 'question_request': {
      const questions = extractQuestions(event.toolInput);
      const first = questions[0];
      return (
        <Card padding="sm" density="compact" >
          <div className="flex items-center gap-1.5 text-[11px]">
            <HelpCircle size={11} className="text-foreground/80" />
            <span className="text-foreground/90">Question</span>
            {questions.length > 1 && (
              <span className="text-muted-foreground/70">({questions.length} parts)</span>
            )}
          </div>
          {first && (
            <div className="mt-1 ml-5 text-[11px] text-muted-foreground/80">
              {first.header || first.question}
            </div>
          )}
        </Card>
      );
    }

    case 'question_response': {
      const text = event.content ?? '';
      return (
        <ChoiceRow density="compact"  aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="group/row w-full flex-col items-stretch text-left"
        >
          <div className="flex min-w-0 items-center gap-1.5 text-[11px]">
            <RowDisclosure expanded={expanded}>
              <HelpCircle size={11} className="text-foreground/80" />
            </RowDisclosure>
            <span className="shrink-0 text-foreground/90">Your answer</span>
            {!expanded && text && (
              <span className="text-muted-foreground/70 truncate">{truncate(text, 80)}</span>
            )}
          </div>
          {expanded && text && (
            <pre className="mt-1.5 ml-5 text-[10.5px] text-muted-foreground whitespace-pre-wrap break-words">
              {text}
            </pre>
          )}
        </ChoiceRow>
      );
    }

    default:
      // `unknown` (agentex forward-compat fallback) and any other
      // source the transcript doesn't have explicit styling for is
      // internal noise — the user should never see "[unknown] …" in
      // their chat feed. The row is still persisted in chat_events
      // for debugging via the raw JSON, just not rendered.
      return null;
  }
}

/** What the runner stored on an `auth_required` event (src/lib/runner/parse.ts). */
interface AuthRequiredMeta {
  httpStatus?: number | null;
  reason?: string | null;
  loginCommand?: string | null;
  providerType?: string | null;
}

/**
 * Inline marker for an `auth_required` event. Two visual modes:
 *
 *   - **Actionable** (`isActionable={true}`): full amber callout with
 *     reason copy and a button. Claude signs in from the app, so its
 *     button morphs by state:
 *       - not logged in: "Log in"
 *       - logged in: "Resend" (re-dispatches the last user message)
 *     Every other harness signs in through its own CLI in a terminal
 *     (Antigravity: `agy`), so its callout names that command, checks the
 *     sign-in again on request, and offers Resend once it holds.
 *
 *   - **Historical** (`isActionable={false}`): single-line muted chip,
 *     no button. Shown when the user has moved past this event (sent
 *     another message after it). Keeps the historical record without
 *     visually crowding the transcript.
 *
 * `isActionable` is computed at the transcript level (see
 * `ExecutionTranscript`) — it tracks "is there an unresolved auth issue
 * here that the user still needs to address," not just "is this the
 * last row." Trailing system / result events from the same failed turn
 * don't demote the actionable state.
 */
function AuthRequiredBanner({
  event,
  sessionId,
  isActionable,
}: {
  event: ChatEventRecord;
  sessionId?: string;
  isActionable: boolean;
}) {
  const meta = (event.toolInput ?? {}) as AuthRequiredMeta;
  const providerLabel = formatProviderLabel(meta.providerType);

  // Historical: tiny muted chip, no button. The event is preserved for
  // transcript completeness but reframed positively — by the time it's
  // demoted to historical, the user has already moved past it (sent
  // another message after re-authing), so the user-facing read is "yep,
  // we're logged in to <agent>." Soft check icon, no warning color.
  if (!isActionable) {
    return (
      <div className="flex items-center gap-1.5 my-1 text-[10px] text-muted-foreground/70">
        <div className="flex-1 h-px bg-border/40" />
        <ShieldCheck size={10} className="opacity-70" />
        <span>Logged in to {providerLabel}</span>
        <div className="flex-1 h-px bg-border/40" />
      </div>
    );
  }
  // Events written before providers were recorded on them all came from Claude.
  if (meta.providerType && meta.providerType !== 'claude') {
    return (
      <CliSignInBanner
        harness={isKnownHarnessId(meta.providerType) ? meta.providerType : null}
        providerLabel={providerLabel}
        loginCommand={meta.loginCommand ?? null}
        sessionId={sessionId}
      />
    );
  }
  return <ClaudeAuthRequiredBanner event={event} meta={meta} sessionId={sessionId} />;
}

function ClaudeAuthRequiredBanner({
  event,
  meta,
  sessionId,
}: {
  event: ChatEventRecord;
  meta: AuthRequiredMeta;
  sessionId?: string;
}) {
  const login = useClaudeLogin();
  const { data: authStatus, isLoading } = useClaudeAuthStatus(true);
  const recheck = useRecheckHarnessConnection();
  const isLoggedIn = authStatus?.loggedIn === true;

  const reason = meta.reason ?? null;
  const sublabel = (() => {
    switch (reason) {
      case 'expired': return 'Your access token expired.';
      case 'revoked': return 'Your access token was revoked.';
      case 'missing': return 'No credentials found for Claude.';
      case 'scope':   return 'Your token is missing a required scope.';
      case 'disabled_org': return 'Your API key belongs to a disabled organization.';
      case 'routines_disabled': return 'Routines are disabled by your org policy.';
      case 'invalid': return 'Your credentials were rejected.';
      default:        return event.content ?? 'Claude needs to log in again.';
    }
  })();

  const errorMessage = login.error
    ? (login.error.message || 'Login failed. Try again.')
    : null;

  // An inconclusive check is separate from a confirmed need to log in.
  if (authStatus?.loggedIn === undefined) {
    const checking = isLoading || recheck.isPending;
    return (
      <Callout padding="md" density="row" tone="neutral">
        <div className="flex items-center justify-between gap-2">
          <span>{checking ? 'Checking Claude sign-in…' : 'Ri could not confirm the Claude sign-in.'}</span>
          <Button size="xs" variant="secondary" disabled={checking} onClick={() => recheck.mutate('claude')}>Check again</Button>
        </div>
      </Callout>
    );
  }
  if (isLoggedIn && !!sessionId) {
    return <AuthRestoredBanner sessionId={sessionId} />;
  }

  return (
    <Callout padding="md" density="row" tone={"warning"} >
      <div className="flex items-start gap-2">
        <AlertTriangle size={12} className="mt-0.5 text-amber-500" />
        <div className="flex-1 min-w-0">
          <div className="font-medium text-foreground">Claude needs to log in again</div>
          <div className="mt-0.5 text-muted-foreground">{sublabel}</div>
          {errorMessage && (
            <div className="mt-1 text-destructive">{errorMessage}</div>
          )}
        </div>
        <Button
          type="button"
          onClick={() => login.mutate()}
          disabled={login.isPending}
          variant="primary"
          size="xs"
          className="inline-flex items-center gap-1.5"
        >
          {login.isPending ? (
            <>
              <Loader2 size={11} className="animate-spin" />
              <span>Waiting for login…</span>
            </>
          ) : (
            <>
              <LogIn size={11} />
              <span>Log in</span>
            </>
          )}
        </Button>
      </div>
    </Callout>
  );
}

/**
 * Sign-in recovery for a harness that signs in through its own CLI. The app
 * can't run that sign-in for the user (Antigravity's opens a browser from an
 * interactive terminal), so the banner names the command, re-reads the
 * harness's sign-in on request, and offers Resend once it holds.
 */
function CliSignInBanner({
  harness,
  providerLabel,
  loginCommand,
  sessionId,
}: {
  /** Null for a provider this build has no harness entry for. */
  harness: HarnessId | null;
  providerLabel: string;
  loginCommand: string | null;
  sessionId?: string;
}) {
  // A disabled query still returns whatever its key has cached, so the
  // placeholder id is only read when `harness` is real.
  const { connection, isLoading } = useHarnessConnection(harness ?? DEFAULT_HARNESS, harness !== null, true);
  const recheck = useRecheckHarnessConnection();
  const command = loginCommand ?? (harness ? harnessDefinition(harness).loginCommand : null);
  // A cached success may predate this failure. Only a fresh, explicit check
  // can establish that authentication was restored.
  const signedIn = harness !== null && !isLoading && connection.connected
    && recheck.isSuccess && recheck.variables === harness;

  if (signedIn && sessionId) return <AuthRestoredBanner sessionId={sessionId} />;

  return (
    <Callout padding="md" density="row" tone={"warning"} >
      <div className="flex items-start gap-2">
        <AlertTriangle size={12} className="mt-0.5 text-amber-500" />
        <div className="flex-1 min-w-0">
          <div className="font-medium text-foreground">{providerLabel} needs you to sign in</div>
          <div className="mt-0.5 text-muted-foreground">
            {command ? (
              <>
                Run <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10.5px] text-foreground/90">{command}</code>{' '}
                in a terminal and finish signing in, then check again.
              </>
            ) : (
              <>Sign in to {providerLabel} in a terminal, then check again.</>
            )}
          </div>
          {recheck.isError && (
            <div className="mt-1 text-destructive">Could not check the sign-in. Try again.</div>
          )}
        </div>
        {harness && (
          <Button
            type="button"
            onClick={() => recheck.mutate(harness)}
            disabled={recheck.isPending}
            variant="primary"
            size="xs"
            className="inline-flex items-center gap-1.5"
          >
            {recheck.isPending ? (
              <>
                <Loader2 size={11} className="animate-spin" />
                <span>Checking…</span>
              </>
            ) : (
              <>
                <RefreshCw size={11} />
                <span>Check again</span>
              </>
            )}
          </Button>
        )}
      </div>
    </Callout>
  );
}

/** Sign-in is back: the only thing left is to retry the message that failed. */
function AuthRestoredBanner({ sessionId }: { sessionId: string }) {
  return (
    <Callout padding="md" density="row" tone={"success"} >
      <div className="flex items-start gap-2">
        <ShieldCheck size={12} className="mt-0.5 text-emerald-500" />
        <div className="flex-1 min-w-0">
          <div className="font-medium text-foreground">Authentication restored</div>
          <div className="mt-0.5 text-muted-foreground">
            Resend your message to continue.
          </div>
        </div>
        <ResendLastMessageButton sessionId={sessionId} />
      </div>
    </Callout>
  );
}

/**
 * Re-dispatches the most recent user-source event back into the session.
 * Lives next to the banner — the user's last typed message is what
 * Claude rejected, and now that auth is restored, sending the same bytes
 * again is the natural recovery.
 *
 * Reads from the existing useSessionEvents cache, so no extra network
 * call to find the message content.
 */
function ResendLastMessageButton({ sessionId }: { sessionId: string }) {
  const { data: events } = useSessionEvents(sessionId);
  const lastUser = useLastUserEvent(events);
  const resend = useMutation({
    mutationFn: () =>
      sessionsApi.sendMessage(sessionId, lastUser?.content ?? '', {
        attachments: lastUser?.attachments ?? undefined,
        // Shares what the original shared for @scratchpad, never the pad now.
        resendOf: lastUser?.id,
      }),
  });

  if (!lastUser || !(lastUser.content ?? '').trim()) return null;

  return (
    <Button
      type="button"
      onClick={() => resend.mutate()}
      disabled={resend.isPending}
      variant="primary"
      size="xs"
      className="inline-flex items-center gap-1.5"
    >
      {resend.isPending ? (
        <>
          <Loader2 size={11} className="animate-spin" />
          <span>Resending…</span>
        </>
      ) : (
        <>
          <RefreshCw size={11} />
          <span>Resend</span>
        </>
      )}
    </Button>
  );
}

/**
 * Inline retry affordance under a user bubble whose POST never reached
 * the DB. The optimistic placeholder is still in cache (we no longer
 * silently roll it back); this badge re-fires the same eventId so the
 * same DOM node transitions failed → sending → sent.
 */
function FailedSendBadge({
  sessionId,
  eventId,
  error,
}: {
  sessionId: string;
  eventId: string;
  error?: string;
}) {
  const retry = useRetrySend(sessionId);
  return (
    <div className="self-end mt-0.5 flex flex-col items-end gap-0.5">
      <div className="flex items-center gap-1.5 text-[10.5px] text-destructive">
        <AlertTriangle size={11} />
        <span>{error ? `Send failed: ${error}` : 'Send failed'}</span>
      </div>
      <Button
        type="button"
        onClick={() => retry.mutate({ eventId })}
        disabled={retry.isPending}
        variant="secondary"
        size="xs"
        tone="danger"
        className="inline-flex items-center gap-1"
      >
        {retry.isPending ? (
          <>
            <Loader2 size={10} className="animate-spin" />
            <span>Retrying…</span>
          </>
        ) : (
          <>
            <RefreshCw size={10} />
            <span>Retry</span>
          </>
        )}
      </Button>
    </div>
  );
}

/**
 * Where a message sent to a device elsewhere stands (docs/homes-spec.md
 * §3.5, P3.2). Nothing once it's delivered, or for a chat at home, where a
 * message reaches the harness as it's sent. Waiting and on its way can be
 * withdrawn while still in the home's queue. Not delivered and uncertain
 * offer Send again, which sends it as a new message: an uncertain one may
 * have reached the agent, so it says so first.
 */
function DeliveryLine({
  sessionId,
  eventId,
  content,
  attachments,
}: {
  sessionId: string;
  eventId: string;
  content: string;
  attachments: Attachment[];
}) {
  const { data: deliveries } = useDeliveries(sessionId);
  const cancel = useCancelDelivery(sessionId);
  const send = useSendMessage(sessionId);
  const delivery = deliveries?.[eventId];
  if (!delivery || delivery.state === 'delivered') return null;
  const name = delivery.deviceName;

  let text: string;
  let tone: 'muted' | 'warn' = 'muted';
  switch (delivery.state) {
    case 'waiting':
      text = delivery.runsAgents
        ? `Waiting for ${name}. Your message is saved.`
        : `Waiting for ${name}, which doesn't run agents yet. Your message is saved.`;
      break;
    case 'sending':
      text = delivery.connected ? `Sending to ${name}…` : `Sent to ${name}, which disconnected before confirming it.`;
      break;
    case 'not_delivered':
      text = `Not delivered to ${name}.${delivery.reason ? ` ${delivery.reason}` : ''}`;
      tone = 'warn';
      break;
    case 'uncertain':
      text = `Delivery to ${name} couldn't be confirmed.${delivery.reason ? ` ${delivery.reason}` : ''} Check whether it answered before sending again.`;
      tone = 'warn';
      break;
    case 'held':
      // Moving to another device (P4.2): it goes there once it arrives.
      text = delivery.reason ?? `Held while this moves to ${name}. It goes there once it arrives.`;
      if (delivery.reason) tone = 'warn';
      break;
  }

  const again = delivery.state === 'not_delivered' || delivery.state === 'uncertain';
  return (
    <div className={cn('self-end mt-0.5 flex max-w-[85%] flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5 text-[10.5px] text-right', tone === 'warn' ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground/75')}>
      {delivery.state === 'sending' && delivery.connected && <Loader2 size={10} className="animate-spin" />}
      {tone === 'warn' && <AlertTriangle size={10} />}
      <span>{text}</span>
      {delivery.cancellable && (
        <Button
          type="button"
          onClick={() => cancel.mutate(eventId)}
          disabled={cancel.isPending}
          variant="ghost"
          size="xs"
        >
          {cancel.isPending ? 'Withdrawing…' : 'Cancel'}
        </Button>
      )}
      {again && (
        <Button
          type="button"
          onClick={() => send.mutate({ content, attachments })}
          disabled={send.isPending}
          variant="secondary"
          size="xs"
          className="inline-flex items-center gap-1"
        >
          <RefreshCw size={9} />
          Send again
        </Button>
      )}
    </div>
  );
}

function useLastUserEvent(events: ChatEventRecord[] | undefined): ChatEventRecord | null {
  if (!events) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].source === 'user') return events[i];
  }
  return null;
}

/**
 * Friendly display name for a provider type emitted by agentex. Falls
 * back to "Claude" when missing (events written before the provider was
 * recorded on them all came from Claude), and to a title-cased version of
 * whatever else shows up for forward-compat.
 */
function formatProviderLabel(providerType: string | null | undefined): string {
  if (!providerType) return 'Claude'; // Historical events predate multiple harnesses.
  if (isKnownHarnessId(providerType)) return harnessDefinition(providerType).name;
  return providerType.charAt(0).toUpperCase() + providerType.slice(1);
}

const TOOL_GLYPH_ICONS: Record<ToolGlyph, typeof Wrench> = {
  read: FileText,
  edit: Pencil,
  write: FilePlus,
  bash: Terminal,
  search: Search,
  web: Globe,
  task: Bot,
  plan: ClipboardList,
  todo: ListTodo,
  question: HelpCircle,
  terminal: SquareTerminal,
  wait: Hourglass,
  tool: Wrench,
};

/** Small monochrome icon for a humanized tool call. */
function ToolGlyphIcon({ glyph }: { glyph: ToolGlyph }) {
  const Icon = TOOL_GLYPH_ICONS[glyph] ?? Wrench;
  return <Icon size={11} className="flex-shrink-0 text-muted-foreground/60" />;
}

/**
 * Disclosure affordance for an expandable row. Shows the row's own glyph
 * by default; on row-hover (the parent carries `group/row`) or while
 * expanded, swaps to a chevron — so a row isn't cluttered with both a
 * chevron and an icon side by side.
 */
function RowDisclosure({ children, expanded }: { children: ReactNode; expanded: boolean }) {
  return (
    <span className="relative inline-flex h-3 w-3 flex-shrink-0 items-center justify-center">
      <span
        className={cn(
          'flex items-center justify-center transition-opacity',
          expanded ? 'opacity-0' : 'opacity-100 group-hover/row:opacity-0',
        )}
      >
        {children}
      </span>
      <ChevronRight
        size={11}
        className={cn(
          'absolute inset-0 m-auto text-muted-foreground/50 transition-all',
          expanded ? 'opacity-100 rotate-90' : 'opacity-0 group-hover/row:opacity-100',
        )}
      />
    </span>
  );
}

/** "PR #N ↗" external link — opens the pull request in a new tab. */
function PrLink({ url, number }: { url: string; number: number }) {
  return (
    <Button asChild variant="secondary" size="xs" className="inline-flex flex-shrink-0 items-center gap-0.5"><a href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}>
      PR #{number}
      <ArrowUpRight size={10} className="text-muted-foreground/70" />
    </a></Button>
  );
}

/**
 * Compact weight for collapsed nested work: how many things it actually did.
 * Tool results are excluded because in condensed mode they fold onto their
 * call, so counting both would double every step.
 */
function nestedStepLabel(events: ChatEventRecord[]): string {
  const steps = events.filter((e) => e.source !== 'tool_result').length;
  return `${steps} ${steps === 1 ? 'step' : 'steps'}`;
}

/**
 * The transcript of work nested under a tool call — a subagent's whole
 * session, or a Skill's scoped tool calls. This is the nested-actor boundary
 * made visible: everything in here was produced by the child, so it reads as
 * its work rather than as the session answering the user.
 *
 * Mirrors the parent transcript's condensed behavior — when the caller hands
 * down a `resultByCallId` map (which the transcript only does in condensed
 * mode), paired `tool_result` rows fold onto their call instead of rendering
 * standalone. `subagentEventsByCallId` is passed straight through so a
 * subagent that spawns its own subagent nests the same way.
 */
export function NestedTranscript({
  events,
  sessionId,
  resultByCallId,
  subagentEventsByCallId,
  ancestorCallIds,
  ownCallId,
}: {
  events: ChatEventRecord[];
  sessionId?: string;
  resultByCallId?: Map<string, ChatEventRecord>;
  subagentEventsByCallId?: Map<string, ChatEventRecord[]>;
  ancestorCallIds?: ReadonlySet<string>;
  ownCallId: string | null;
}) {
  const condensed = Boolean(resultByCallId);
  const nestedAncestorCallIds = useMemo(
    () => (ownCallId ? new Set([...(ancestorCallIds ?? []), ownCallId]) : ancestorCallIds),
    [ancestorCallIds, ownCallId],
  );
  const rows = useMemo(() => {
    if (!condensed) return events;
    const callIds = new Set<string>();
    for (const e of events) {
      if (e.source === 'tool_call' && e.externalToolCallId) callIds.add(e.externalToolCallId);
    }
    return events.filter(
      (e) => !(e.source === 'tool_result' && e.externalToolCallId && callIds.has(e.externalToolCallId)),
    );
  }, [events, condensed]);

  return (
    <div className="flex flex-col gap-2 border-l border-border/40 pl-3">
      {rows.map((child) => (
        <ExecutionEvent
          key={child.id}
          event={child}
          sessionId={sessionId}
          resultByCallId={resultByCallId}
          subagentEventsByCallId={subagentEventsByCallId}
          nestedAncestorCallIds={nestedAncestorCallIds}
        />
      ))}
    </div>
  );
}

/** The launch prompt, behind its own disclosure so it never buries the run. */
function CollapsedToolInput({ input }: { input: unknown }) {
  const [open, setOpen] = useState(false);
  const text = typeof input === 'string' ? input : JSON.stringify(input, null, 2);
  return (
    <div>
      <Button
        type="button"
        onClick={() => setOpen((v) => !v)}
        variant="ghost"
        size="xs"
        className="flex items-center gap-1"
      >
        <ChevronRight size={10} className={cn('transition-transform', open && 'rotate-90')} />
        Prompt
      </Button>
      {open && (
        <pre className="mt-1 text-[10.5px] text-muted-foreground bg-muted/30 rounded p-2 overflow-x-auto whitespace-pre-wrap break-words">
          {text}
        </pre>
      )}
    </div>
  );
}

function truncate(str: string, max: number): string {
  const trimmed = str.replace(/\s+/g, ' ').trim();
  return trimmed.length > max ? trimmed.slice(0, max - 1) + '…' : trimmed;
}

function summarizeToolInput(input: unknown): string {
  if (input == null) return '';
  if (typeof input === 'string') return truncate(input, 60);
  if (typeof input === 'object') {
    const o = input as Record<string, unknown>;
    for (const key of ['file_path', 'path', 'command', 'pattern', 'url', 'query']) {
      const v = o[key];
      if (typeof v === 'string') return truncate(v, 60);
    }
    return truncate(JSON.stringify(o), 60);
  }
  return '';
}

interface MinimalQuestion { question: string; header?: string }

function extractQuestions(input: unknown): MinimalQuestion[] {
  if (!input || typeof input !== 'object') return [];
  const wrapper = input as { questions?: unknown };
  const arr = wrapper.questions;
  if (!Array.isArray(arr)) return [];
  return arr.filter(
    (q): q is MinimalQuestion =>
      !!q && typeof q === 'object' && typeof (q as MinimalQuestion).question === 'string',
  );
}

/**
 * Render a message body that contains entity markers. Splits the
 * string into segments, swaps file markers for `MessageFileChip` and
 * task/note/scratchpad markers for `MessageEntityChip`. Pictures and PDFs
 * show as a row of thumbnails below the words (`layoutMessageFiles`).
 * Tasks/notes look up against `useSessionEntities`; the scratchpad text
 * comes from `useScratchpad`, the pad of the chat's workstream.
 */
function RenderMessageSegments({
  segments,
  attachments,
  sessionId,
  eventId,
  tone,
}: {
  segments: EntitySegment[];
  attachments: Attachment[];
  sessionId?: string;
  /** The message these segments belong to, whose `@scratchpad` copy a chip shows. */
  eventId?: string;
  tone: SourceChipTone;
}) {
  hot('render RenderMessageSegments');
  const entitiesQuery = useSessionEntities(sessionId ?? null);
  // A scratchpad chip shows what this message shared, kept when it was sent,
  // never the pad as it is now (docs/scratchpad.md). The copy never changes.
  const mentionsPad = segments.some((s) => s.kind === 'marker' && s.marker.kind === 'scratchpad');
  const sharedPad = useQuery({
    ...trpc.sessions.sharedScratchpadGet.queryOptions(
      mentionsPad && sessionId && eventId ? { params: { id: sessionId }, query: { messageId: eventId } } : skipToken,
    ),
    // A copy never changes once kept. "Not shared" is asked again whenever
    // the transcript shows it, since the message may only just have been saved.
    staleTime: (query) => (query.state.data?.body == null ? 0 : Infinity),
  });
  // Agent chips draw from the rail's own list, already in the cache.
  const agentsQuery = useWorkspaces({ status: 'active' });
  const attachmentMap = new Map(attachments.map((a) => [a.fileName, a]));
  const files = layoutMessageFiles(segments, attachmentMap);

  const lookup: EntityLookup = {
    tasksById: new Map((entitiesQuery.data?.tasks ?? []).map((t) => [t.id, t])),
    notesById: new Map((entitiesQuery.data?.notes ?? []).map((n) => [n.id, n])),
    agentsById: new Map((agentsQuery.data ?? []).map((w) => [w.id, w])),
    scratchpad: sharedPad.data === undefined ? undefined : sharedPad.data.body,
    loaded: entitiesQuery.isSuccess,
  };

  return (
    <SourceMetadataProvider chatId={sessionId} refs={segments.flatMap(segment => segment.kind === 'text' ? parseSourceMarkers(segment.text).flatMap(part => part.type === 'source' && part.valid ? [part.encoded] : []) : [])}>
      <div className="min-w-0">
        <MessageFileStrip files={files.strip}>
          {/* One flowing block: the bubble is a flex column, and chips belong inline with the words around them. */}
          {files.inline.length > 0 && <div className="min-w-0">
            {files.inline.map((seg, i) => {
              if (seg.kind === 'text') {
                return <SourceText key={i} text={seg.text} resolve={false} tone={tone} />;
              }
              const m = seg.marker;
              if (m.kind === 'file') {
                const att = attachmentMap.get(m.fileName);
                // Unknown attachment — fall back to literal token.
                return att ? <MessageFileChip key={i} attachment={att} tone={tone} /> : <span key={i}>{seg.raw}</span>;
              }
              return (
                <MessageEntityChip
                  key={i}
                  marker={m}
                  lookup={lookup}
                  tone={tone}
                  onOpen={(marker) => dispatchOpenReference(marker)}
                />
              );
            })}
          </div>}
        </MessageFileStrip>
      </div>
    </SourceMetadataProvider>
  );
}

/**
 * Under a message the person scheduled (docs/send-later.md): when it went,
 * so the history makes sense later, and that it went late if the home was
 * off when its time came.
 */
function SentLaterLine({ sendAt, sentAt, afterLimit }: { sendAt: string; sentAt: string; afterLimit: boolean }) {
  const late = Date.parse(sentAt) - Date.parse(sendAt) > 5 * 60_000;
  const said = late ? `Sent at ${whenShort(sentAt)}, set for ${whenShort(sendAt)}`
    : afterLimit ? `Sent when the limit reset, at ${clockTime(sendAt)}`
    : `Sent later, at ${clockTime(sendAt)}`;
  return (
    <div className="self-end mt-0.5 flex items-center gap-1 text-[10.5px] text-muted-foreground/70">
      <ClockArrowUp size={10} aria-hidden />
      <span>{said}</span>
    </div>
  );
}

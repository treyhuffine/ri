import type { Serialize } from '@trpc/server/unstable-core-do-not-import';
/**
 * Wire shape for a chat event.
 *
 * `chat_events.raw` is the provider's original payload, kept for
 * forward-compatibility. It is also 80% of every transcript page: measured on
 * a real 100-row page, `raw` was 424.8KB of 529KB, and across the whole table
 * it is 1.44GB against 68MB of `content`. Almost none of it is read.
 *
 * Provider fields read from `raw`:
 *
 *   - the transcript reads `raw.subtype` (and only as a fallback behind
 *     `content`, for `system` rows)
 *   - the execution HUD reads `raw.usage` on `result` rows and `raw.model` on
 *     `system` rows, for the token counter and model label
 *   - `decodeBackgroundTaskEvent` reads the whole object, but returns null
 *     for anything that isn't a background-task envelope
 *   - app-owned handoff events and operation messages retain their small
 *     result reference or delivery envelope so they survive reloads
 *   - a connected app form's recorded end keeps the app, outcome and
 *     reason its card reads, so the transcript says what happened
 *
 * So the first two become derived scalars, and `raw` survives only where the
 * decoder can actually use it. The condition is expressed *as* a decoder call
 * rather than by re-testing `type`/`providerType` here: that keeps this
 * projection exactly in step with the decoder's own rules, so a row that used
 * to decode still decodes and a row that didn't still returns null. If the
 * decoder ever learns a new envelope, this follows automatically.
 *
 * Measured effect: `raw` is retained on 26.5% of rows and 97.4% of its bytes
 * are dropped.
 */

import type { ChatEventRecord } from '@/db/types';
import { decodeBackgroundTaskEvent } from '@/lib/executor/background-task-event';
import { decodePlan, isPlanRow } from '@/lib/executions/plan';
import { MCP_FORM_RESPONSE_EVENT } from '@/lib/mcp-apps/form-events';
import { BROWSER_HANDED_BACK_EVENT, BROWSER_REQUEST_EVENT, browserHandedBackView, browserRequestView } from '@/lib/browser/request-events';
import { GOAL_NOTE_EVENT } from '@/lib/goals/goal';
import { isChatRateLimitFailure } from '@/lib/harness/rate-limit-failure';
import { scheduleOrigin } from '@/lib/sessions/schedule-message';
import { decodeChatMessageReceipt } from '@/lib/sessions/chat-message';

export type ChatEventDTO = Serialize<Omit<ChatEventRecord, 'raw'> & {
  /** Retained Team history keeps insertion order, independent of provider clock skew. */
  insertionCursor?: number;
  /** A provider's usage limit stopped the turn here (docs/send-later.md). */
  limitFailure?: true;
  /** The person's scheduled message, sent when its time came: when it was meant to go. */
  sentLaterAt?: string;
  /** It was the Continue Ri queued for a usage limit's reset. */
  sentAfterLimit?: true;
  /** Ri sent it to take a goal up again after a restart (docs/goals.md). */
  sentAfterRestart?: true;
  /** The person changed this message, and the closed chat that has it as it was (forks/edit.ts). */
  earlierVersion?: string;
  /** A schedule sent it (its `[from trigger …]` header): which one. */
  fromSchedule?: { name: string; triggerId: string };
  /** Provider payload, present only when it is actually decodable. */
  raw: ChatEventRecord['raw'] | null;
  /** `raw.subtype`, lifted so the transcript never needs the full object. */
  rawSubtype: string | null;
  /** `raw.model` — the active model id, read off `system` rows by the HUD. */
  rawModel: string | null;
  /** `raw.usage` — token counts, read off `result` rows by the HUD. */
  rawUsage?: unknown;
}>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

/** Project one row onto the wire shape. */
export function toChatEventDTO(row: ChatEventRecord): ChatEventDTO {
  const raw = asRecord(row.raw);
  const sentReceipt = decodeChatMessageReceipt(row);
  const sentLater = row.source === 'user' ? asRecord(raw?.sentLater) : null;
  return {
    ...row,
    ...(isChatRateLimitFailure(row) ? { limitFailure: true as const } : {}),
    ...(str(sentLater?.sendAt) ? { sentLaterAt: str(sentLater!.sendAt)! } : {}),
    ...(str(sentLater?.sendAt) && sentLater?.afterLimit === true ? { sentAfterLimit: true as const } : {}),
    ...(row.source === 'user' && raw?.afterRestart === true ? { sentAfterRestart: true as const } : {}),
    ...(row.source === 'user' && str(asRecord(raw?.edited)?.version) ? { earlierVersion: str(asRecord(raw!.edited)!.version)! } : {}),
    ...(row.source === 'user' && scheduleOrigin(row.content) ? { fromSchedule: scheduleOrigin(row.content)! } : {}),
    // Background tasks and device continuations retain their existing payloads.
    raw: decodeBackgroundTaskEvent(row.raw) || row.source === 'continuation' ? row.raw
      : isPlanRow(row) ? decodePlan(row.raw)
      : raw?.agentCoordination && typeof raw.agentCoordination === 'object' ? { agentCoordination: raw.agentCoordination }
      : sentReceipt ? { chatMessageSent: sentReceipt }
      : row.source === 'work_result' && str(raw?.resultId) ? { resultId: raw!.resultId }
      : raw?.resultOperation && typeof raw.resultOperation === 'object' ? { resultOperation: raw.resultOperation }
      // A form's recorded end: which app, how it ended, and why it could not show.
      : row.source === 'system' && row.content === MCP_FORM_RESPONSE_EVENT && raw ? { app: str(raw.app), outcome: str(raw.outcome), reason: str(raw.reason) }
      : row.source === 'system' && row.content === BROWSER_REQUEST_EVENT ? browserRequestView(raw)
      : row.source === 'system' && row.content === BROWSER_HANDED_BACK_EVENT ? browserHandedBackView(raw)
      : row.source === 'system' && row.content === GOAL_NOTE_EVENT ? { text: str(raw?.text) }
      : null,
    rawSubtype: str(raw?.subtype),
    rawModel: str(raw?.model),
    rawUsage: raw?.usage ?? null,
  };
}

export function toChatEventDTOs(rows: readonly ChatEventRecord[]): ChatEventDTO[] {
  return rows.map(toChatEventDTO);
}

/**
 * A part revised in place (OpenCode's text grows under one id): whether
 * `incoming` is a newer revision than `cached`, so it should replace it.
 * An older or equal one never does (P3 re-check).
 */
export function isNewerRevision(incoming: Pick<ChatEventDTO, 'partRevision'>, cached: Pick<ChatEventDTO, 'partRevision'>): boolean {
  return incoming.partRevision != null && (cached.partRevision == null || incoming.partRevision > cached.partRevision);
}

/** Snapshot, pagination and live frames use one transcript ordering rule. */
export function compareTranscriptEvents(a: ChatEventDTO, b: ChatEventDTO): number {
  if (a.insertionCursor != null || b.insertionCursor != null) return (a.insertionCursor ?? Infinity) - (b.insertionCursor ?? Infinity);
  return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

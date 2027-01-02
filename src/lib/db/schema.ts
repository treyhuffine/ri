import {
  sqliteTable,
  text,
  integer,
  real,
  index,
  uniqueIndex,
  primaryKey,
  check,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import type { SnakeizeKeys } from '@/lib/case/keys';
import { TASK_STATUSES } from '@/lib/tasks/lifecycle';
import { PERMISSION_MODES } from '@/lib/permissions/modes';
import { KNOWN_HARNESS_IDS } from '@/lib/harness/registry';
import type { ChatTurnStatus } from '@/lib/sessions/turn-status';
import type { ChatGoal } from '@/lib/goals/goal';
import type { ForkedFrom, RewoundTo } from '@/lib/forks/types';
import type { ChatLimitState } from '@/lib/sessions/chat-limit-state';
import type { HarnessId } from '@/lib/harness/registry';
import type { ExplicitHarnessSelection } from '@/lib/harness/options';
import type { ReturnedReview } from '@/lib/work-results/review-words';

// ─── Attachments ──────────────────────────────────────────────
// Generic file reference stored on any entity that can carry uploads.
// Files live in `<brain>/attachments/<fileName>`. See
// `src/lib/attachments/save.ts` for the write path and
// `src/lib/attachments/derive.ts` for the body→manifest sync.
//
// `Attachment` is the camelCase shape the app uses. `StoredAttachment` is
// the snake_case shape on disk in JSON columns — the app never sees this
// directly; `queries.ts` hydrates on read and dehydrates on write via
// `camelizeKeys` / `snakeizeKeys`. Keeping storage snake_case matches the
// SQL column convention so a direct DB inspection looks consistent.

export interface Attachment {
  /** UUIDv7-based storage filename, e.g. `01HXYZ.png`. Immutable. */
  fileName: string;
  /** Human-facing name from upload time, e.g. `Screenshot 2026-04-21.png`. */
  originalName: string;
  /** Normalized MIME type, e.g. `image/png`, `audio/webm`. */
  mimeType: string;
  /** File size in bytes. */
  size: number;
  /** ISO timestamp captured when the file was written to disk. */
  uploadedAt: string;
}

/** On-disk shape of an attachment inside a JSON column. */
export type StoredAttachment = SnakeizeKeys<Attachment>;

const timestamps = {
  createdAt: text()
    .notNull()
    .default(sql`(datetime('now'))`),
  updatedAt: text()
    .notNull()
    .default(sql`(datetime('now'))`)
    .$onUpdate(() => sql`(datetime('now'))`),
};

/**
 * Pins an integration scope to one account. The engine's connection natural key is
 * `(ownerId, providerId, accountId, authConfigId)` — so `accountId` alone is NOT unique when the
 * same account is connected through two OAuth clients. We carry `authConfigId` too so the pin always
 * resolves to exactly one connection. `authConfigId` undefined = the provider's default client.
 */
export interface WorkspaceIntegrationScopeAccount {
  /** Stable engine accountId — survives disconnect/reconnect of the same account. */
  accountId: string;
  /** The AuthConfig (OAuth client) that minted the pinned connection; undefined = default client. */
  authConfigId?: string;
}

/**
 * One entry in a workspace's integration allowlist (docs/integrations-workspace-scoping-spec.md §4).
 * `toolkitId` is the service grain (e.g. `gmail`, `google_calendar`, `mcp_linear`). `accounts`
 * limits the service to a set of account pins:
 *   - omitted / empty → every connected account, including ones connected later
 *   - one pin → hard-pinned to that account (the model never chooses)
 *   - two or more → the model may choose, but only within this set
 * Stored as a JSON array on the workspace row; resolved to live connection ids at session-build
 * time. Read it through `scopePins` (src/lib/integrations/scope-pins.ts), which also understands the
 * legacy single `account` field.
 */
export interface WorkspaceIntegrationScope {
  toolkitId: string;
  accounts?: WorkspaceIntegrationScopeAccount[];
  /**
   * @deprecated Legacy single-account pin, written before multi-account scopes. Still read (it is
   * normalized into `accounts` on read and on every write), never written.
   */
  account?: WorkspaceIntegrationScopeAccount;
}

// Stored chats, triggers and runs use every harness known to the registry,
// including ones hidden by rollout flags. SQLite gets no CHECK for a text
// enum, so adding a harness changes TypeScript types, not the SQL schema.
const HARNESS_VALUES = KNOWN_HARNESS_IDS;

// ─── User State ────────────────────────────────────────────────

export const userState = sqliteTable('user_state', {
  id: integer().primaryKey(),
  ...timestamps,
  agentCoordinationPolicy: text({ enum: ['ask', 'allow'] }),
  name: text(),
  activeAreaId: text().references(() => areas.id),
  activeParentTaskId: text(),
  activeEnergy: text({ enum: ['deep', 'light'] }),
  availableMinutes: integer(),
  // Working-hours window (local HH:MM) the deck sizes/slots tasks within.
  // Null → getWorkdayBounds() resolves the 9–6 fallback; the window is a
  // policy, so it lives in the app layer, not a schema default.
  workdayStart: text(),
  workdayEnd: text(),
  // IANA timezone (e.g. 'America/New_York'). Null → fall back to the
  // browser's detected zone in the UI; paired with the workday window so the
  // deck plans the day in the user's actual local time.
  timezone: text(),
  description: text().notNull().default(''),
  // Shared handoff and review workflow guidance. NULL means unset.
  workResultGuidance: text(),
  // Null → readers resolve `?? true` at read time, so users who never
  // touched the toggle follow the current product default.
  voiceAutoSend: integer({ mode: 'boolean' }),
  // Null → resolveVoiceModel() auto-picks an available provider. Model ids
  // churn, so no schema literal.
  voiceModel: text(),
  // Whether a usage-limit stop queues "Continue where you left off." for its
  // reset (docs/send-later.md). The limit line's checkbox sets it. Null →
  // readers resolve `?? true`, the product default.
  limitAutoContinue: integer({ mode: 'boolean' }),
  // The computer new chats start on when a start names none and the agent
  // has no default of its own, if the agent is set up there
  // (docs/multi-device-spec.md, item 4). Null → the computer running Ri, as
  // before. Readers ignore one that no longer runs agents.
  defaultDeviceId: text(),
  // The global default model: the harness, model, variant and effort
  // new chats, executions and background calls start on. Its own value, not a
  // copy of that harness's own default in `harness_settings` (used when
  // something picks that harness without a model). Changed only on
  // purpose (Settings' "Default model", a model menu's "Make default",
  // first-run setup), never by sending or starting a chat
  // (docs/default-selection.md). Nullable for a home that never chose; chat
  // creation resolves null to concrete values.
  defaultHarness: text({ enum: HARNESS_VALUES }),
  defaultModel: text(),
  defaultVariant: text(),
  defaultEffort: text({ enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }),
  defaultServiceTier: text(),
  // Claude Code's Ultracode, on top of whatever effort is set. NULL is off.
  defaultUltracode: integer({ mode: 'boolean' }),
  // Personal shortcuts, independent of visibility and model defaults.
  modelFavorites: text({ mode: 'json' }).$type<Array<{ harness: (typeof HARNESS_VALUES)[number]; modelId: string }>>(),
  // Monthly spend ceiling in USD for scheduled + manual runs combined.
  // Null means no budget enforced. When `currentMonthSpend()` crosses
  // thresholds, dispatch behavior changes: <75% no-op, 75–99% warn in
  // TopHud, ≥100% scheduled runs auto-pause (`triggers.disabledReason =
  // 'budget_exceeded'`) and manual sends require an explicit confirm.
  // See docs/async-agents-v1.md §4.7.
  monthlyBudgetUsd: real(),
  /** Per-disposition stream triage autonomy (see StreamAutonomyConfig).
   *  Null = spec starting levels. The graduation engine only ever OFFERS a
   *  raise (the user's acceptance writes it); demotion writes automatically. */
  streamAutonomy: text({ mode: 'json' }).$type<StreamAutonomyConfig>(),
  onboardedAt: text(),
  // Days of no activity before an execution goes inactive and folds away in
  // the rail. Null → the product default (resolveInactiveAfterDays, 7 days),
  // 0 → never. A preference, so no schema default. See
  // src/lib/sessions/inactive.ts.
  executionInactiveAfterDays: integer(),
  // What the user calls the app's main chat (the coordinator). Null → the
  // product default (resolveCoordinatorName, APP_NAME), so a rename of the
  // app still reaches everyone who never chose. A preference, so no schema
  // default. See src/lib/coordinator/name.ts.
  coordinatorName: text(),
  // How the coordinator looks wherever it's drawn (src/lib/coordinator/look.ts):
  // an image (uploaded, or art made in the app) wins over an emoji, which sits
  // on the color. All null → the Ri mark for the default name, else its
  // initial on the theme's primary. Preferences, so no schema defaults.
  coordinatorEmoji: text(),
  coordinatorImage: text({ mode: 'json' }).$type<StoredAttachment>(),
  coordinatorColor: text(),
  // When first-run setup (docs/main-chat-onboarding.md) was finished. Null →
  // an empty main chat opens with it.
  coordinatorIntroducedAt: text(),
  // Unused. Setup was once a conversation that recorded each answer here.
  // It's one card now, whose rows show the settings themselves.
  onboarding: text({ mode: 'json' }).$type<Record<string, unknown>>(),
  // Which levels highlight Usage in the top bar (docs/subscription-usage.md).
  // NULL follows each level's product default. Preferences, never DB defaults.
  usageWarningAboveZero: integer({ mode: 'boolean' }),
  usageWarning50: integer({ mode: 'boolean' }),
  usageWarning80: integer({ mode: 'boolean' }),
  usageWarning90: integer({ mode: 'boolean' }),
  // Chats end each turn with a status line (docs/chat-status-lines.md). A
  // trial: NULL follows the product default (on), read through
  // `chatStatusLinesEnabled`. Turning it off clears every status.
  chatStatusLines: integer({ mode: 'boolean' }),
});

// ─── Scratchpad ───────────────────────────────────────────────

// The person's own scratchpad: working memory beside every screen
// (docs/scratchpad.md). One row (id 1) in a personal Home, Markdown as the
// editor wrote it. Its own table, not a user_state column, because
// get_user_state and the deck read that row, and nothing reads the
// scratchpad unless the person asks. `updatedAt` is when it last changed.
export const scratchpad = sqliteTable('scratchpad', {
  id: integer().primaryKey(),
  ...timestamps,
  body: text().notNull(),
});

// ─── Harness Settings ─────────────────────────────────────────

export const harnessSettings = sqliteTable('harness_settings', {
  id: text().primaryKey(),
  ...timestamps,
  harness: text({ enum: HARNESS_VALUES }).notNull().unique(),
  enabledModels: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
  /**
   * Exact model ids the user typed in rather than picked from the catalog.
   * They join the catalog for validation and always sit inside
   * `enabledModels`, so a pinned id (`claude-opus-4-8`) reaches the provider
   * verbatim instead of being resolved through a tier alias.
   */
  customModels: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
  /**
   * The bundled catalog this row last reconciled against. A curated bundled
   * model absent from here shipped after the user last looked and auto-joins
   * `enabledModels`; a model the user turned off is already in here and stays
   * off. NULL means the row predates reconciliation (see
   * `PRE_RECONCILE_BUNDLED_IDS`). No default: NULL is a meaningful sentinel.
   */
  knownModels: text({ mode: 'json' }).$type<string[]>(),
  defaultModel: text(),
  defaultVariant: text(),
  defaultEffort: text({ enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }),
  defaultServiceTier: text(),
  defaultUltracode: integer({ mode: 'boolean' }),
  catalogRefreshedAt: text(),
});

// Usage is separate from settings: choosing a model must not change defaults
// or remount an open settings form by bumping its updatedAt.
export const harnessModelUsage = sqliteTable('harness_model_usage', {
  id: text().primaryKey(),
  ...timestamps,
  harness: text({ enum: HARNESS_VALUES }).notNull(),
  model: text().notNull(),
  lastUsedAt: text().notNull(),
}, (table) => [uniqueIndex('idx_harness_model_usage_model').on(table.harness, table.model)]);

export const harnessOperations = sqliteTable(
  'harness_operations',
  {
    id: text().primaryKey(),
    ...timestamps,
    harness: text({ enum: ['opencode'] }).notNull(),
    operation: text({ enum: ['disconnect_upstream_provider'] }).notNull(),
    upstreamProviderId: text().notNull(),
    status: text({ enum: ['pending', 'completed', 'failed'] }).notNull(),
    replacementHarness: text({ enum: HARNESS_VALUES }),
    replacementModel: text(),
    lastErrorCode: text(),
  },
  (table) => [index('idx_harness_operations_status').on(table.status, table.updatedAt)],
);

// ─── Areas ────────────────────────────────────────────────────

export const areas = sqliteTable('areas', {
  id: text().primaryKey(),
  ...timestamps,
  name: text().notNull(),
  description: text(),
  emoji: text(),
  attachments: text({ mode: 'json' }).$type<StoredAttachment[]>().default([]),
  notes: text(),
  userContext: text(),
  status: text({ enum: ['active', 'inactive', 'archived'] }).notNull(),
  sortOrder: integer().notNull().default(0),
});

// ─── Stream ───────────────────────────────────────────────────

export const stream = sqliteTable(
  'stream',
  {
    id: text().primaryKey(),
    ...timestamps,
    rawText: text().notNull(),
    /** Which in-app surface/flow produced the item. Decoupled from media type. */
    source: text({ enum: ['capture', 'chat', 'webhook'] }).notNull(),
    /** Original media format. Voice/image items were transcribed/OCR'd into `raw_text`. */
    media: text({ enum: ['text', 'voice', 'image'] }).notNull(),
    /** How the item entered the system. `internal` = user action in the app. */
    origin: text({ enum: ['internal', 'webhook', 'api'] }).notNull(),
    /** External system that sent it (e.g. `pocket`). Null when origin='internal'. */
    externalSource: text(),
    /** Upstream id for dedupe on at-least-once deliveries. Null when origin='internal'. */
    externalId: text(),
    /** Full inbound payload for audit/replay. Null when origin='internal'. */
    externalPayload: text(),
    /**
     * Lifecycle status. Text enums are type-level only in SQLite, so new
     * values are additive without a migration. Readers must tolerate all six.
     *   pending    — captured, awaiting triage
     *   proposed   — one or more suggest-mode triage decisions await the user
     *   promoted   — produced or joined one or more entities (see stream_links)
     *   reviewed   — the journal disposition: kept as a thought, nothing owed
     *   dismissed  — noise / already covered; soft, reversible
     *   incubating — kept for later; returns to pending at resurface_at
     */
    status: text({ enum: ['pending', 'proposed', 'promoted', 'dismissed', 'reviewed', 'incubating'] })
      .notNull(),
    dismissedBy: text(),
    /** Incubation: when an `incubating` item should return to `pending`. */
    resurfaceAt: text(),
    /** Files attached to this stream item (e.g. raw audio when transcription
     *  failed or no STT provider was available). Derived on write from any
     *  references present in `raw_text`. */
    attachments: text({ mode: 'json' }).$type<StoredAttachment[]>().default([]),
  },
  (table) => [
    uniqueIndex('stream_external_id_uq')
      .on(table.externalSource, table.externalId)
      .where(sql`${table.externalSource} IS NOT NULL AND ${table.externalId} IS NOT NULL`),
  ],
);

// ─── Stream Triage ────────────────────────────────────────────
// The reconciliation layer over the stream ledger. One pass = one sweep
// (agent session or lane-1 urgency check). One decision = one disposition
// applied to (or proposed for) one or more stream items. `stream_links` is
// the many-to-many provenance source of truth between captures and the
// entities they produced. See docs/streaming-spec-tasks.md.

/**
 * Draft payload carried on a triage decision — everything needed to apply it.
 * Extraction fields (title, body, dates) are asserted by the agent; judgment
 * fields (energy, effort) are proposals the human corrects. `evidence` is
 * REQUIRED whenever hardDeadline/reminderAt is set (enforced in the query
 * layer): the exact source words, so the agent can never invent a deadline.
 */
export interface TriageDraft {
  title?: string;
  body?: string;
  description?: string;
  /** Task promotion only. `consider` parks it as a possibility, `todo` commits
   * it to the queue. Defaults to `todo`. Consider drops commitment-bearing
   * fields (deadline/reminder). */
  status?: 'consider' | 'todo';
  areaId?: string | null;
  parentId?: string | null;
  taskId?: string | null;
  energy?: 'deep' | 'light' | null;
  effort?: 'trivial' | 'small' | 'medium' | 'large' | 'epic' | null;
  hardDeadline?: string | null;
  reminderAt?: string | null;
  /** Exact source words supporting any date/urgency claim. */
  evidence?: string;
  /** Optimistic concurrency guard for merges into an existing entity. */
  expectedTargetUpdatedAt?: string;
  /** Incubate disposition: when the item should resurface. */
  resurfaceAt?: string;
  /** Merge-into-task: create a subtask instead of appending context. */
  asSubtask?: boolean;
}

/**
 * Per-disposition autonomy config stored on `user_state.stream_autonomy`.
 * Absent keys fall back to the starting levels in the spec (everything
 * `suggest` except journal, which runs `auto_digest` once Phase 2 ships).
 * `killSwitch: true` forces every disposition back to suggest instantly.
 */
export interface StreamAutonomyConfig {
  killSwitch?: boolean;
  levels?: Partial<Record<TriageDisposition, StreamAutonomyLevel>>;
}

export type StreamAutonomyLevel = 'suggest' | 'auto_digest' | 'silent';

export type TriageDisposition =
  | 'promote_task'
  | 'promote_note'
  | 'merge_task'
  | 'merge_note'
  | 'combine_task'
  | 'combine_note'
  | 'journal'
  | 'dismiss'
  | 'incubate';

export const triagePasses = sqliteTable(
  'triage_passes',
  {
    id: text().primaryKey(),
    ...timestamps,
    /** What started the sweep. `urgency` = lane-1 single-item fast path. */
    trigger: text({ enum: ['debounce', 'schedule', 'threshold', 'manual', 'urgency', 'weekly'] }).notNull(),
    /** Doubles as the single-flight lock: a `running` pass younger than the
     *  staleness window blocks new sweeps. A failed sweep leaves items
     *  pending, never half-disposed. */
    status: text({ enum: ['running', 'completed', 'failed'] }).notNull(),
    /** Chat session that ran the sweep, null for lane-1-only passes. */
    sessionId: text(),
    itemsSeen: integer().notNull().default(0),
    autoApplied: integer().notNull().default(0),
    proposed: integer().notNull().default(0),
    /** Agent's one-paragraph account of what it did and why — feeds the digest. */
    summary: text(),
    completedAt: text(),
    /** When the user last saw this pass's digest (calm unread handling). */
    digestSeenAt: text(),
  },
  (table) => [index('idx_triage_passes_status').on(table.status, table.createdAt)],
);

export const triageDecisions = sqliteTable(
  'triage_decisions',
  {
    id: text().primaryKey(),
    ...timestamps,
    /** Null for manual UI triage — the user's own routing is recorded here
     *  too (actor='user'), which bootstraps acceptance telemetry before the
     *  agent ever acts. */
    passId: text().references(() => triagePasses.id),
    /** Usually one; several for combine. Splitting one capture into many
     *  outcomes = multiple decision rows sharing the same single item id. */
    streamItemIds: text({ mode: 'json' }).$type<string[]>().notNull(),
    disposition: text({
      enum: [
        'promote_task',
        'promote_note',
        'merge_task',
        'merge_note',
        'combine_task',
        'combine_note',
        'journal',
        'dismiss',
        'incubate',
      ],
    }).notNull(),
    targetType: text({ enum: ['task', 'note'] }),
    /** Existing entity for merge; the created entity once executed. */
    targetId: text(),
    draft: text({ mode: 'json' }).$type<TriageDraft>(),
    /** Agent self-report. Internal policy signal ONLY — never shown to the
     *  user, never gates autonomy (measured acceptance does). */
    confidence: real(),
    /** One sentence, shown in the review UI. */
    rationale: text(),
    /**
     *   proposed  — suggest mode, awaiting the user
     *   executed  — applied by policy (auto tier); counts as accepted after
     *               7 days without correction or undo
     *   accepted  — user explicitly confirmed
     *   corrected — user changed disposition/target/draft materially; the
     *               action that actually ran lives on a new actor='user' row
     *   undone    — user reversed it
     */
    state: text({ enum: ['proposed', 'executed', 'accepted', 'corrected', 'undone'] }).notNull(),
    correctedDisposition: text(),
    actor: text({ enum: ['agent', 'user'] }).notNull(),
    decidedAt: text(),
    undoneAt: text(),
    /** Version created by an applied merge/append — the undo handle. */
    entityVersionId: text(),
  },
  (table) => [
    index('idx_triage_decisions_pass').on(table.passId),
    index('idx_triage_decisions_state').on(table.state, table.createdAt),
    index('idx_triage_decisions_disposition').on(table.disposition, table.state),
  ],
);

export const streamLinks = sqliteTable(
  'stream_links',
  {
    id: text().primaryKey(),
    ...timestamps,
    streamId: text()
      .notNull()
      .references(() => stream.id),
    entityType: text({ enum: ['task', 'note'] }).notNull(),
    entityId: text().notNull(),
    relation: text({ enum: ['created', 'merged_into', 'combined_into'] }).notNull(),
    /** Null for rows backfilled from the legacy stamp columns. */
    decisionId: text().references(() => triageDecisions.id),
  },
  (table) => [
    index('idx_stream_links_stream').on(table.streamId),
    index('idx_stream_links_entity').on(table.entityType, table.entityId),
  ],
);

// ─── Tasks ────────────────────────────────────────────────────

/**
 * Where a shared task or note in My Ri stands at its team. `active`: it's this
 * person's to work on (assigned, or added deliberately). `released`: no
 * longer assigned and never added, so it left their work. `unavailable`:
 * deleted at the team, or the team can't be read any more. Private planning
 * stays in every state.
 */
export const SHARED_SOURCE_STATES = ['active', 'released', 'unavailable'] as const;

/** What the home last read of a shared task at its team. */
export interface SharedTaskSource {
  /** Opaque shared-field cursor, including revision counters for same-second writes. */
  syncCursor?: string;
  /** Assigned to this person at the last read. */
  assigned: boolean;
  /** When this person chose Add to my work, or null. */
  addedAt: string | null;
  /** The team's revision of the cached body, for revision-checked writes. */
  bodyRevision: number;
  /** The team's count of status changes, for status commands. */
  statusChangedCount: number;
  /** The team record's own last change. */
  updatedAt: string;
  /** When this home last read it. */
  syncedAt: string;
  area: { id: string; name: string } | null;
  assignee: { id: string; name: string } | null;
  /** When the team said the record no longer exists. A pass stops asking for it. */
  goneAt?: string | null;
}

/** What the home last read of a shared note it saved. */
export interface SharedNoteSource {
  syncCursor?: string;
  addedAt: string;
  bodyRevision: number;
  updatedAt: string;
  syncedAt: string;
  area: { id: string; name: string } | null;
  /** When the team said the note no longer exists. A pass stops asking for it. */
  goneAt?: string | null;
}

export const tasks = sqliteTable(
  'tasks',
  {
    id: text().primaryKey(),
    ...timestamps,
    parentId: text().references((): AnySQLiteColumn => tasks.id),
    areaId: text().references(() => areas.id),
    // Canonical workspace this task pertains to. Distinct from `area_id`:
    // areas are user-facing buckets ("Health"), workspaces are codebases
    // on disk. Auto-populated when a task is created from inside an
    // execution session (defaults from `chat_sessions.workspace_id`).
    workspaceId: text().references((): AnySQLiteColumn => workspaces.id, { onDelete: 'set null' }),
    rawInput: text().notNull(),
    streamItemId: text().references(() => stream.id),
    title: text().notNull(),
    description: text(),
    body: text(),
    userContext: text(),
    aiContext: text(),
    outcome: text(),
    lastProgressAt: text(),
    energy: text({ enum: ['deep', 'light'] }),
    effort: text({ enum: ['trivial', 'small', 'medium', 'large', 'epic'] }),
    contextTags: text({ mode: 'json' }).$type<string[]>().default([]),
    hardDeadline: text(),
    reminderAt: text(),
    resurfaceAfter: text(),
    attachments: text({ mode: 'json' }).$type<StoredAttachment[]>().default([]),
    foldedHeadings: text({ mode: 'json' }).$type<string[]>().default([]),
    // Canonical lifecycle status. Enum is type-level only in SQLite (no CHECK),
    // so `active` bytes from before the lifecycle model can still be READ back
    // and are normalized to `todo` at the read boundary until the backfill
    // (scripts/backfill-task-lifecycle.ts) rewrites them.
    //
    // Initial status policy lives in the query layer (createTask writes
    // 'todo'), per the repo rule — no DB default, so a writer that forgets
    // the field fails loudly instead of silently minting policy.
    status: text({ enum: TASK_STATUSES }).notNull(),
    // Monotonic counter, incremented on every status change. Its only job is
    // optimistic concurrency: a transition may pass the count it last saw so
    // one of two racing transitions wins and the other gets a stable conflict.
    statusChangedCount: integer().notNull().default(0),
    // ISO timestamp the task entered its CURRENT status — powers current-state
    // age (how long In progress / Blocked). Null for legacy rows until their
    // first semantic transition: their state-entry time is unknown, not zero.
    statusChangedAt: text(),
    sortKey: text(),
    blockedOn: text(),
    blockedSince: text(),
    recurrence: text(),
    nextRecurrenceAt: text(),
    targetFrequency: integer(),
    timesDeferred: integer().notNull().default(0),
    lastSurfacedAt: text(),
    completedAt: text(),
    lastViewedAt: text(),
    // In a team space, the member the task is assigned to (docs/homes-spec.md
    // §9.1). Null when nobody is, and always in a personal home. Members are
    // marked removed, never deleted, so their references keep pointing at them.
    assigneeMemberId: text().references((): AnySQLiteColumn => members.id),
    // Counts changes to `body`. `updateTask` bumps it in the same statement
    // that changes the body, the only place a body is written. A write may
    // name the revision it edited, and is refused when the body moved on
    // since (docs/homes-spec.md §9.3, P6.4).
    bodyRevision: integer().notNull().default(0),
    // A shared task in My Ri (docs/homes-spec.md §9.3, P7.2): its team and
    // the team's own id for it, one row per pair. Its shared fields (title,
    // description, body, outcome, status, deadline, attachments) cache the
    // team's and change only through the team. The rest of the row is this
    // person's private planning. Null for a personal task.
    sourceTeamId: text().references((): AnySQLiteColumn => teamConnections.id),
    sourceTaskId: text(),
    sourceState: text({ enum: SHARED_SOURCE_STATES }),
    source: text({ mode: 'json' }).$type<SharedTaskSource>(),
  },
  (table) => [
    index('idx_tasks_assignee').on(table.assigneeMemberId),
    uniqueIndex('uniq_tasks_source').on(table.sourceTeamId, table.sourceTaskId).where(sql`${table.sourceTeamId} IS NOT NULL`),
    index('idx_tasks_status').on(table.status),
    index('idx_tasks_area_id').on(table.areaId),
    index('idx_tasks_workspace_id').on(table.workspaceId),
    index('idx_tasks_parent_id').on(table.parentId),
    index('idx_tasks_sort_key').on(table.sortKey),
    index('idx_tasks_status_sort').on(table.status, table.sortKey),
  ],
);

// ─── Task Completions ─────────────────────────────────────────

export const taskCompletions = sqliteTable(
  'task_completions',
  {
    id: text().primaryKey(),
    ...timestamps,
    taskId: text()
      .notNull()
      .references(() => tasks.id),
    completedAt: text()
      .notNull()
      .default(sql`(datetime('now'))`),
    note: text(),
  },
  (table) => [index('idx_task_completions_task_id').on(table.taskId)],
);

// ─── Task Status Changes ──────────────────────────────────────
// Append-only ledger of every semantic status change (lifecycle transition).
// Its job is twofold: durable idempotency (a retried command with the same
// task-scoped key returns the ORIGINAL recorded result instead of re-applying)
// and provenance/history (who/what moved the task, when, and why). Never
// updated in place. See src/lib/tasks/lifecycle.ts and the query chokepoint.

/** Replayable outcome of a status-change command, stored so a lost response can
 * be reconstructed byte-for-byte on retry. */
export interface LifecycleCommandResult {
  /** Canonical status the task held before the command. */
  fromStatus: string;
  /** Canonical status the task holds after the command. */
  toStatus: string;
  /** The task's status_changed_count after the command applied. */
  statusChangedCount: number;
  /** True when the command was a recurrence completion (recorded an occurrence
   * and reset to todo rather than closing). */
  recurring?: boolean;
  /** Next occurrence timestamp when the command advanced a recurrence. */
  nextRecurrenceAt?: string | null;
  /** Workstream (execution) associated by an agent-start variant, when any. */
  executionId?: string | null;
}

export const taskStatusChanges = sqliteTable(
  'task_status_changes',
  {
    id: text().primaryKey(),
    ...timestamps,
    taskId: text()
      .notNull()
      .references((): AnySQLiteColumn => tasks.id, { onDelete: 'cascade' }),
    // Caller-supplied durable key. Unique PER TASK so a retry of the exact same
    // command replays; the same key on a different task is a different command.
    idempotencyKey: text().notNull(),
    // Semantic command name (a LifecycleCommand). Freeform text, kept additive.
    command: text().notNull(),
    // Canonical states either side of the transition (text, not the enum, so a
    // legacy source value recorded during the compatibility window is legible).
    fromStatus: text().notNull(),
    toStatus: text().notNull(),
    // The task's status_changed_count AFTER this command applied.
    statusChangedCount: integer().notNull(),
    // Who authored it: human (UI / trusted CLI), ai (agent via MCP), system.
    actorSource: text({ enum: ['human', 'ai', 'system'] }).notNull(),
    // In a team space, the member who made the change, or whose agent did.
    // No delete rule: deleting a member who has history is refused, so who did
    // what is never quietly erased.
    actorMemberId: text().references((): AnySQLiteColumn => members.id),
    // Optional provenance, attributed when known.
    actorSessionId: text().references((): AnySQLiteColumn => chatSessions.id, {
      onDelete: 'set null',
    }),
    executionId: text().references((): AnySQLiteColumn => executions.id, {
      onDelete: 'set null',
    }),
    runId: text().references((): AnySQLiteColumn => runs.id, { onDelete: 'set null' }),
    reason: text(),
    // Full replayable result (see LifecycleCommandResult).
    result: text({ mode: 'json' }).$type<LifecycleCommandResult>().notNull(),
  },
  (table) => [
    // The idempotency chokepoint: one row per (task, key). A retry hits this
    // and returns `result` instead of re-applying.
    uniqueIndex('uniq_task_status_changes_task_key').on(table.taskId, table.idempotencyKey),
    // History for a task, newest first.
    index('idx_task_status_changes_task').on(table.taskId, table.createdAt),
  ],
);

// ─── Decks ────────────────────────────────────────────────────

export const decks = sqliteTable(
  'decks',
  {
    id: text().primaryKey(),
    ...timestamps,
    context: text(),
    contextTags: text({ mode: 'json' }).$type<string[]>().default([]),
    framing: text(),
    items: text({ mode: 'json' }).$type<DeckEntry[]>().notNull().default([]),
    alternatives: text({ mode: 'json' }).$type<DeckAlternative[]>().notNull().default([]),
    searchContext: text(),
    model: text(),

    // ─── Proactive deck: day boundary, version lineage, change log ───
    // `forDate` is the local day this deck is *for* (YYYY-MM-DD), distinct
    // from createdAt (when it was generated — could be the prior night).
    // Defines "today's deck."
    forDate: text(),
    // Version chain: exactly one row per (forDate) has supersededAt = NULL —
    // that's the active deck for that day. A regen or mid-day reshape stamps
    // the prior active row's supersededAt and inserts a new active row, so
    // every earlier version survives for one-tap revert.
    supersededAt: text(),
    replacesDeckId: text(),
    // What produced this version. Set by createDeckVersion ('manual' when the
    // caller does not say otherwise).
    origin: text({ enum: ['morning', 'first_open', 'midday', 'manual'] }).notNull(),
    // The deltas that produced this version — drives the "what changed" brief
    // and the bumped lane without diffing. See `DeckChange`.
    changes: text({ mode: 'json' }).$type<DeckChange[]>().notNull().default([]),
    // The calendar busy-blocks this deck was sized/slotted against. Lets the
    // mid-day reconcile (Phase 3) diff live calendar vs. what the deck assumed
    // and adapt only to genuine external changes. Empty until a calendar
    // integration registers a provider.
    calendarSnapshot: text({ mode: 'json' }).$type<CalendarBlock[]>().notNull().default([]),
    // What the person has had in front of them on this version, by `restKey`
    // (src/lib/deck/rest.ts). Kept after "Not today" takes something off, since
    // that's passing it over too. Empty for a deck nobody opened.
    shown: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
  },
  (table) => [
    // Hot path: "the active deck for day X" (forDate = ? AND supersededAt IS NULL).
    index('idx_decks_for_date_active').on(table.forDate, table.supersededAt),
  ],
);

export type DeckOrigin = NonNullable<typeof decks.$inferSelect.origin>;

export interface DeckItem {
  taskId: string;
  rationale: string;
  continuityContext: string | null;
  source: 'ai' | 'user';
  // NOTE: per-item calendar slots (slotStart/slotEnd/...) were removed in the
  // calendar retrenchment — the deck is a ranked stack, not a schedule. Old
  // rows may still carry the JSON keys; they're ignored. See
  // docs/calendar-view-spec.md "Retrenchment".
}

/**
 * A chat that waits on the person, in the same order as their tasks
 * (docs/deck-chats.md). It's drawn from the chat as it is now, so it leaves
 * the deck once it's answered. This says only which one, and why it's here.
 */
export interface DeckChatItem {
  /** The tab that asks. */
  chatId: string;
  /** Why now: what answering it gets going. */
  rationale: string;
  /** Which of its asks this was about (`ChatTurnStatus.at`). */
  askedAt: string;
  source: 'ai' | 'user';
}

export type DeckEntry = DeckItem | DeckChatItem;

export interface DeckAlternative {
  taskId: string;
  reason: string;
}

/**
 * One entry in a deck version's change log. Drives the "what changed since
 * yesterday" brief and the bumped lane. Source-agnostic so mid-day calendar
 * reshapes (Phase 3) and manual edits reuse the same record shape.
 *
 * - carried   — was on the previous deck, kept on today's deck
 * - deferred  — was on the previous deck, pushed to later (→ bumped lane)
 * - dropped   — was on the previous deck, no longer relevant (→ bumped lane)
 * - added     — new to today's deck, not on the previous one
 * - reordered — same membership, moved position
 * - bumped    — knocked off by an external change (Phase 3, e.g. a meeting)
 */
export interface DeckChange {
  kind: 'carried' | 'deferred' | 'dropped' | 'added' | 'reordered' | 'bumped';
  taskId: string;
  /** Task title at the time of the change — denormalized so the "what changed"
   *  brief and bumped lane render even after the task is completed or deleted. */
  title?: string;
  reason: string;
  source: 'reconcile' | 'calendar' | 'user';
  /** How the change-router decided to surface this change. Absent = treat as
   *  digest (the morning-reconcile default). `interrupt` raises a banner. */
  channel?: 'absorb' | 'digest' | 'interrupt';
}

/**
 * A busy block on the user's calendar for a given day. The deck is sized and
 * slotted against these (Phase 2) and the mid-day reconcile diffs against them
 * (Phase 3). Provided by a calendar integration via the provider seam in
 * `src/lib/deck/calendar.ts`; empty until one is registered.
 */
export interface CalendarBlock {
  /** ISO datetime (start of the busy block). */
  start: string;
  /** ISO datetime (end of the busy block). */
  end: string;
  title: string;
  /** Provider id the block came from, e.g. 'google', 'stub'. */
  source: string;
}

// ─── API Keys ─────────────────────────────────────────────────

// What a key is for (docs/homes-build.md, "Devices"). `sign_in`: a browser,
// the phone app or a CLI signs in with it and acts as the owner. `worker`:
// the key a device's worker runs agents with, issued by enrolling it. It
// reaches only the worker routes, and a device runs agents while it has an
// active one. `ai_client`: in a team space, a member's own AI assistant
// (Codex, Claude Code), issued by Connect your AI (docs/homes-spec.md §9.8).
// On a personal Home, it has no device or member and reaches only content
// tools on the home MCP. In a team it reaches the team's MCP and
// its files, acting as that member's agent. It is never a sign-in.
// Callers always say which: there is no default.
export const API_KEY_ROLES = ['sign_in', 'worker', 'ai_client', 'app_client'] as const;

// ─── Personal app sources (docs/personal-apps.md "Building and changing apps") ───
//
// Where each personal app's source lives, so Ri can build it, change it and fix it. An app Ri made
// with New app is a git repository in the apps folder. An app Ri didn't make is recorded by its
// folder or git URL, with how to build and deploy it. A change in progress has its own working
// copy and branch, so the folder the running app came from is never edited.
export const appSources = sqliteTable('app_sources', {
  id: text().primaryKey(),
  ...timestamps,
  name: text().notNull(),
  /** The app's git repository on this computer. Null for an app known only by its git URL. */
  folder: text(),
  gitUrl: text(),
  /** How to build and deploy an app Ri didn't make, in the person's words. */
  notes: text(),
  /** Ri made it (New app) or added it (the catalog), so Ri installs and changes it with the kit's commands. */
  createdByRi: integer({ mode: 'boolean' }).notNull(),
  /** The personal app (its connections' shared app id) once Ri connects to it. */
  personalAppId: text(),
  /** The address Ri installed it at. */
  url: text(),
  /** A change in progress: its working copy and branch. */
  changeFolder: text(),
  changeBranch: text(),
  /**
   * A change Update opened to merge a catalog version into the person's own changes: that version's
   * commit. The person already asked for the update, so Ri applies the change by itself once the
   * builder's commit includes it (src/lib/apps/update-apply.ts).
   */
  changeUpdateCommit: text(),
  /** An app added from Ri's catalog (src/lib/apps/catalog.json): its entry's ID. */
  catalogId: text(),
  /** The catalog version the app includes, and the upstream commit it resolved to. */
  catalogVersion: text(),
  catalogCommit: text(),
  /**
   * When the person removed it: Ri uninstalled its service and disconnected it, and kept its folder
   * and data. Adding it again (the catalog, or New app with its name) clears this and installs it.
   */
  removedAt: text(),
});

// ─── App hub (docs/personal-apps.md "The hub") ─────────────────────────────
//
// A personal app connects to Ri's integrations endpoint with OAuth to borrow the person's
// accounts and Ri's own services. Each app is an OAuth client that registered itself
// (`hub_apps`), with the grant the person chose for it: which accounts, which tools on each, and
// which of Ri's services. Its tokens (`hub_tokens`) expire and refresh, and every call is in the
// audit log (`hub_calls`) with what started it.

/** One account an app may use, and the tools it may call on it. */
export interface HubGrantAccount {
  /** The engine connection, which is the account. */
  connectionId: string;
  toolkitId: string;
  /** Tool names as the hub serves them (`gmail__search_messages`). */
  tools: string[];
}
export interface HubGrant {
  accounts: HubGrantAccount[];
  /** Ri's own services (`src/lib/integrations/hub/ri-services.ts`). */
  services: string[];
}

export const hubApps = sqliteTable(
  'hub_apps',
  {
    id: text().primaryKey(),
    ...timestamps,
    /** The OAuth client ID the app registered (`src/lib/oauth/clients.ts`). One row per client. */
    clientId: text().notNull(),
    /** sha256 of the client ID, which can be long, for the unique index. */
    clientKey: text().notNull().unique(),
    name: text().notNull(),
    /** What the app says about itself at registration. Shown, never trusted for access. */
    softwareId: text(),
    clientUri: text(),
    purpose: text(),
    /** What the app asked for (its OAuth scope): capabilities and tools. Pre-selects the consent screen. */
    requested: text(),
    grant: text({ mode: 'json' }).$type<HubGrant>().notNull(),
    /** Bumps on every change to the grant, so a token issued before a narrowing is rechecked. */
    grantRevision: integer().notNull().default(0),
    revokedAt: text(),
    lastUsedAt: text(),
  },
);

export const hubTokens = sqliteTable(
  'hub_tokens',
  {
    id: text().primaryKey(),
    ...timestamps,
    appId: text().notNull().references(() => hubApps.id, { onDelete: 'cascade' }),
    accessHash: text().notNull().unique(),
    accessExpiresAt: text().notNull(),
    refreshHash: text().notNull().unique(),
    refreshExpiresAt: text().notNull(),
    /** Set when used or revoked. A used refresh token presented again revokes the app's tokens (RFC 9700 §4.14.2). */
    refreshedAt: text(),
    revokedAt: text(),
  },
  (table) => [index('idx_hub_tokens_app').on(table.appId)],
);

/**
 * An app's write waiting for the person, and once they decide, its answer. The ID is what the hub
 * answers with (`approvalId`). An approved request lets the app make that exact call once within
 * 24 hours, so a job retrying on its own clock never races the window, and it survives a restart
 * of Ri (docs/personal-apps.md "The hub").
 */
export const hubApprovals = sqliteTable(
  'hub_approvals',
  {
    id: text().primaryKey(),
    ...timestamps,
    appId: text().notNull().references(() => hubApps.id, { onDelete: 'cascade' }),
    /** The exact call: owner, action, account, input digest and action version, and the app. */
    callKey: text().notNull(),
    actionId: text().notNull(),
    connectionId: text().notNull(),
    ownerId: text().notNull(),
    providerId: text().notNull(),
    risk: text().notNull(),
    /** What the call would do, redacted. */
    preview: text({ mode: 'json' }).$type<unknown>(),
    account: text(),
    /** The chat whose card shows it, when a chat started the call. */
    sessionId: text(),
    startedBy: text({ mode: 'json' }).$type<{ kind: 'chat' | 'person' | 'job' | 'app'; id?: string; label?: string }>().notNull(),
    status: text({ enum: ['pending', 'approved', 'denied', 'used', 'dropped'] }).notNull(),
    decidedAt: text(),
    /** Until when an approved call may run. */
    expiresAt: text(),
  },
  (table) => [index('idx_hub_approvals_app_status').on(table.appId, table.status), index('idx_hub_approvals_key').on(table.callKey)],
);

export const hubCalls = sqliteTable(
  'hub_calls',
  {
    id: text().primaryKey(),
    ...timestamps,
    appId: text().notNull().references(() => hubApps.id, { onDelete: 'cascade' }),
    tool: text().notNull(),
    connectionId: text(),
    /** ok, approval_required, denied, error, ... */
    status: text().notNull(),
    /** What started the call: a chat, the person on the app's screen, one of the app's jobs, or the app on its own. */
    startedByKind: text({ enum: ['chat', 'person', 'job', 'app'] }).notNull(),
    startedById: text(),
    startedByLabel: text(),
    error: text(),
  },
  (table) => [index('idx_hub_calls_app_created').on(table.appId, table.createdAt)],
);


export const apiKeys = sqliteTable(
  'api_keys',
  {
    id: text().primaryKey(),
    ...timestamps,
    name: text().notNull(),
    description: text(),
    prefix: text().notNull(),
    suffix: text().notNull(),
    hash: text().notNull().unique(),
    env: text({ enum: ['live', 'test'] }).notNull(),
    expiresAt: text(),
    lastUsedAt: text(),
    lastUsedIp: text(),
    lastUsedUserAgent: text(),
    revokedAt: text(),
    revokedReason: text(),
    // The device this key belongs to (docs/homes-spec.md §5.1). Every key
    // used for device sign-in has one: pairing makes it with its first key.
    // AI clients have no device. Also null for the home's own key between
    // its creation and the home's identity, which gives it the home's device. Identity only:
    // a key never gains the authority to run work from its device.
    deviceId: text().references((): AnySQLiteColumn => devices.id, { onDelete: 'set null' }),
    role: text({ enum: API_KEY_ROLES }).notNull(),
    // In a team space, the member this sign-in belongs to (docs/homes-spec.md
    // §9.1). A member has one per client, each revocable on its own. A team
    // key without one is the host's own key, which is never a member.
    memberId: text().references((): AnySQLiteColumn => members.id),
    // For an `ai_client` key, the outside agent it was made for (an
    // `AiClientKind` in src/lib/external-ai/clients.ts: `codex`, `cursor`, ...),
    // so Settings lists and revokes keys per client. Null for every other key,
    // and for AI client keys made before clients were recorded. For a retired
    // `app_client` key, the local app it was made for.
    client: text(),
  },
  (table) => [
    index('idx_api_keys_hash').on(table.hash),
    index('idx_api_keys_device').on(table.deviceId),
    index('idx_api_keys_member').on(table.memberId),
    index('idx_api_keys_prefix').on(table.prefix),
    index('idx_api_keys_revoked').on(table.revokedAt),
    // One worker per device: enrolling again revokes the earlier key first.
    uniqueIndex('uniq_api_keys_device_worker')
      .on(table.deviceId)
      .where(sql`${table.role} = 'worker' AND ${table.revokedAt} IS NULL`),
  ],
);

// ─── Home and devices ───────────────────────────────────────
// docs/homes-spec.md §2.2 and §5.1. `home` is this home's identity: one row,
// made at boot by `ensureHomeIdentity` (src/lib/home/identity.ts). Its id
// never changes when the home's address or machine does. `devices` holds
// everything that reaches this home: the home's own machine, the computers
// that run its agents, and the phones and browsers paired to it. Each api
// key belongs to one. A device runs agents when it's the home, or while
// it has an active worker key (`api_keys.role`). Which row a machine is
// lives in its `<config>/machine.json`, which backups never carry, so a
// restored copy can't take itself for the original host.

export const DEVICE_KINDS = ['computer', 'phone', 'tablet', 'service', 'other'] as const;

export const devices = sqliteTable(
  'devices',
  {
    id: text().primaryKey(),
    ...timestamps,
    // What people call it, e.g. "Mac Mini". Editable. A hostname, address or
    // tunnel URL never identifies a device (spec §3.3).
    name: text().notNull(),
    // What it is, as the person said when pairing it. A label: it grants nothing.
    kind: text({ enum: DEVICE_KINDS }).notNull(),
    // Reported facts, for display and diagnostics only.
    platform: text(),
    hostname: text(),
    status: text({ enum: ['active', 'revoked'] }).notNull(),
    revokedAt: text(),
    lastSeenAt: text(),
    // What its worker last reported (docs/homes-build.md, P2.2). Null until a
    // worker reports, and for the home's own device, whose runner is in
    // process.
    workerProtocol: integer(),
    workerVersion: text(),
    harnesses: text({ mode: 'json' }).$type<WorkerHarnessReport[]>(),
    reportedState: text({ enum: ['awake', 'asleep', 'stopped'] }),
    // The highest contiguous position of this device's worker journal the
    // home has stored (P2.3). Events at or below it are replays.
    ackedEventSeq: integer().notNull().default(0),
  },
  (table) => [index('idx_devices_status').on(table.status)],
);

// ─── Device grants ────────────────────────────────────────────
// A grant is a short-lived, single-use secret the home issues to an owner
// (docs/homes-build.md, P2.2). Redeeming a `pair` grant, the code in a
// pairing link, signs a device in with a key of its own. Redeeming an
// `enroll` grant makes a device run agents: the home issues it a new worker
// key. Redeeming an `associate` grant moves a browser's viewing key to the
// device whose worker asked for it. Only the secret's hash is stored.
export const deviceGrants = sqliteTable(
  'device_grants',
  {
    id: text().primaryKey(),
    ...timestamps,
    kind: text({ enum: ['pair', 'enroll', 'associate'] }).notNull(),
    hash: text().notNull().unique(),
    // The device the grant is for. A pair or enroll grant may name none, and
    // then redeeming it makes a new device.
    deviceId: text().references(() => devices.id, { onDelete: 'cascade' }),
    // A name for the device a pair or enroll grant will make.
    deviceName: text(),
    // What the device a pair grant will make is. An enrolled one is a computer.
    deviceKind: text({ enum: DEVICE_KINDS }),
    createdByApiKeyId: text().references(() => apiKeys.id, { onDelete: 'set null' }),
    expiresAt: text().notNull(),
    redeemedAt: text(),
    redeemedByApiKeyId: text().references(() => apiKeys.id, { onDelete: 'set null' }),
  },
  (table) => [index('idx_device_grants_device').on(table.deviceId)],
);

// ─── Worker commands ──────────────────────────────────────────
// What the home asked a device to do (docs/homes-build.md, P2 protocol and
// P2.3). Written in the same transaction as what it acts on, before it's
// streamed. `seq` is the device's stream order, set when the command is
// first streamed, so a command cancelled while queued leaves no gap.
export const WORKER_COMMAND_KINDS = [
  'prepare',
  'send',
  'recycle',
  'interrupt',
  'stop_task',
  'clear_goal',
  'generate_title',
  'set_title',
  'stop',
  'answer_pending_input',
  'run_script',
  'write_setup',
  'git',
  // Stop everything an execution runs there, for a transfer (P4.2).
  'quiesce',
] as const;

export const WORKER_COMMAND_STATES = ['queued', 'sent', 'delivered', 'failed', 'cancelled', 'uncertain', 'stale'] as const;

export interface WorkerCommandActor {
  source: 'human' | 'ai' | 'system';
  sessionId?: string | null;
  apiKeyId?: string | null;
  memberId?: string | null;
}

export const workerCommands = sqliteTable(
  'worker_commands',
  {
    id: text().primaryKey(),
    ...timestamps,
    deviceId: text()
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    seq: integer(),
    executionId: text(),
    chatSessionId: text(),
    // The placement generation the home had when it queued the command.
    generation: integer(),
    kind: text({ enum: WORKER_COMMAND_KINDS }).notNull(),
    payload: text({ mode: 'json' }).$type<unknown>().notNull(),
    actor: text({ mode: 'json' }).$type<WorkerCommandActor>().notNull(),
    state: text({ enum: WORKER_COMMAND_STATES }).notNull(),
    attempts: integer().notNull().default(0),
    sentAt: text(),
    deliveredAt: text(),
    finishedAt: text(),
    result: text({ mode: 'json' }).$type<unknown>(),
    error: text(),
    // For a send: the user's chat event it delivers. Unique, so one message
    // queues one send however many paths try (P2.4).
    sourceEventId: text(),
  },
  (table) => [
    uniqueIndex('uniq_worker_commands_source_event')
      .on(table.sourceEventId)
      .where(sql`${table.sourceEventId} IS NOT NULL`),
    uniqueIndex('uniq_worker_commands_device_seq')
      .on(table.deviceId, table.seq)
      .where(sql`${table.seq} IS NOT NULL`),
    index('idx_worker_commands_device_state').on(table.deviceId, table.state),
    index('idx_worker_commands_chat').on(table.chatSessionId),
  ],
);

// ─── Execution placements ─────────────────────────────────────
// Where an execution runs (docs/homes-build.md, P0.3 Placement, and P2.4).
// One open placement per execution: the owner, whose generation every
// execution-scoped command carries. An execution with no row runs on the
// home's own device at generation 1, which is every execution made before
// this build. A continuation ends one placement and opens the next (P4).
export const executionPlacements = sqliteTable(
  'execution_placements',
  {
    id: text().primaryKey(),
    ...timestamps,
    executionId: text()
      .notNull()
      .references((): AnySQLiteColumn => executions.id, { onDelete: 'cascade' }),
    deviceId: text()
      .notNull()
      .references(() => devices.id),
    generation: integer().notNull(),
    // On that device. Set when its worktree is prepared.
    worktreePath: text(),
    // The commit the placement started from, for a continuation.
    checkpointSha: text(),
    startReason: text({ enum: ['created', 'adopted', 'continued'] }).notNull(),
    endedAt: text(),
    endReason: text({ enum: ['transferred', 'archived'] }),
  },
  (table) => [
    uniqueIndex('uniq_execution_placements_generation').on(table.executionId, table.generation),
    uniqueIndex('uniq_execution_placements_open')
      .on(table.executionId)
      .where(sql`${table.endedAt} IS NULL`),
    index('idx_execution_placements_device').on(table.deviceId),
  ],
);

// ─── Transfers ─────────────────────────────────────────────────
// Continue here (docs/homes-spec.md §8.2, P4.2): moving an execution to
// another device. The row is the transfer's record and its lock: one
// active transfer per execution, and messages sent meanwhile are held on it
// (`held_event_ids`) and delivered once where the work ends up. Kept after it
// finishes, whichever way.
export const TRANSFER_STAGES = ['preparing', 'stopping', 'saving', 'setting_up', 'continuing', 'done'] as const;
export const TRANSFER_STATES = ['active', 'succeeded', 'failed', 'cancelled'] as const;

export const executionTransfers = sqliteTable(
  'execution_transfers',
  {
    id: text().primaryKey(),
    ...timestamps,
    executionId: text()
      .notNull()
      .references((): AnySQLiteColumn => executions.id, { onDelete: 'cascade' }),
    fromDeviceId: text()
      .notNull()
      .references(() => devices.id),
    toDeviceId: text()
      .notNull()
      .references(() => devices.id),
    // The placement it moves from. The destination's is set when ownership
    // changes, and never before.
    fromGeneration: integer().notNull(),
    toGeneration: integer(),
    stage: text({ enum: TRANSFER_STAGES }).notNull(),
    state: text({ enum: TRANSFER_STATES }).notNull(),
    // Untracked files the person chose to take along. Tracked changes always go.
    includeUntracked: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
    // Messages sent while it ran, delivered once where the work ends up.
    heldEventIds: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
    // The last chat event the source produced before it stopped.
    conversationCheckpointEventId: text(),
    // The Git checkpoint: the branch, the remote it's published on, the commit.
    branch: text(),
    remote: text(),
    checkpointSha: text(),
    // The destination's folder once the work arrives, and before that only one
    // the move made there, which may still need its setup (`moveStoppedInFolder`).
    targetWorktreePath: text(),
    // What the destination session starts from (§8.3).
    handoff: text(),
    failedStage: text({ enum: TRANSFER_STAGES }),
    error: text(),
    finishedAt: text(),
    requestedByApiKeyId: text(),
  },
  (table) => [
    index('idx_execution_transfers_execution').on(table.executionId),
    uniqueIndex('uniq_execution_transfers_active')
      .on(table.executionId)
      .where(sql`${table.state} = 'active'`),
  ],
);

// ─── Native sessions ──────────────────────────────────────────
// The harness sessions behind a chat, over time (§5.1, P4.3).
// `chat_sessions.external_session_id` is the current binding; this keeps
// the earlier ones, with the device and placement each ran under, when a
// continuation starts a fresh session somewhere else.
export const nativeSessions = sqliteTable(
  'native_sessions',
  {
    id: text().primaryKey(),
    ...timestamps,
    chatSessionId: text()
      .notNull()
      .references((): AnySQLiteColumn => chatSessions.id, { onDelete: 'cascade' }),
    deviceId: text().references(() => devices.id, { onDelete: 'set null' }),
    placementId: text().references(() => executionPlacements.id, { onDelete: 'set null' }),
    harness: text().notNull(),
    nativeSessionId: text().notNull(),
    startedAt: text().notNull(),
    endedAt: text(),
    endReason: text({ enum: ['replaced', 'continued', 'archived'] }),
  },
  (table) => [
    index('idx_native_sessions_chat').on(table.chatSessionId),
    uniqueIndex('uniq_native_sessions_open')
      .on(table.chatSessionId)
      .where(sql`${table.endedAt} IS NULL`),
  ],
);

// ─── Review checkouts ─────────────────────────────────────────
// Open code here (§8.1, P4.1): a published commit of an execution checked
// out on another device for review, in a folder of its own. The folder
// and whatever the person edits in it belong to that device. This is the
// home's record of it, for the label ("abc1234 from MacBook") and Refresh.
export const reviewCheckouts = sqliteTable(
  'review_checkouts',
  {
    id: text().primaryKey(),
    ...timestamps,
    executionId: text()
      .notNull()
      .references((): AnySQLiteColumn => executions.id, { onDelete: 'cascade' }),
    deviceId: text()
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    // The device the reviewed work runs on, when it was opened.
    sourceDeviceId: text().references(() => devices.id, { onDelete: 'set null' }),
    path: text().notNull(),
    branch: text().notNull(),
    commitSha: text().notNull(),
    // Last seen with local edits: refresh leaves it as it is.
    dirty: integer({ mode: 'boolean' }).notNull(),
  },
  (table) => [uniqueIndex('uniq_review_checkouts_execution_device').on(table.executionId, table.deviceId)],
);

export const home = sqliteTable('home', {
  id: text().primaryKey(),
  ...timestamps,
  // A fact set at creation: a personal home, or a team space.
  kind: text({ enum: ['personal', 'team'] }).notNull(),
  name: text().notNull(),
  // The Home's own color, one of the mark palette (src/lib/home/home-color.ts):
  // My Ri's as its owner picked it, a team's as its owner picked it for
  // everyone. Null until someone picks, which keeps the plain mark.
  color: text(),
  // The device whose in-process runner serves this home. It changes only
  // when the home moves to another machine.
  hostDeviceId: text()
    .notNull()
    .references(() => devices.id),
});

// ─── Team members and grants ──────────────────────────────────
// docs/homes-spec.md §9.1. Only a team space has members: a personal home's
// tables stay empty. A member is a person with a stable id, whatever clients
// they sign in on (each an `api_keys` row with `member_id`). Membership is
// separate from device pairing and worker enrollment: a member's key never
// runs work, and a personal key is never a member's.
//
// Roles and status are policy, so they have no schema default: the query
// layer sets them (docs/schema-defaults.md).

export const MEMBER_ROLES = ['owner', 'member'] as const;
export const MEMBER_STATUSES = ['active', 'removed'] as const;

export const members = sqliteTable(
  'members',
  {
    id: text().primaryKey(),
    ...timestamps,
    // What the team calls them. Editable, and never identity.
    name: text().notNull(),
    role: text({ enum: MEMBER_ROLES }).notNull(),
    status: text({ enum: MEMBER_STATUSES }).notNull(),
    removedAt: text(),
    // The team creation that made this member its owner, so a retried
    // creation finds the same owner instead of making a second.
    creationId: text(),
  },
  (table) => [
    index('idx_members_status').on(table.status),
    uniqueIndex('uniq_members_creation').on(table.creationId).where(sql`${table.creationId} IS NOT NULL`),
  ],
);

// ─── Team connections (a personal home's view of its teams) ───
// A personal home connects to a team space as one of its members
// (docs/homes-spec.md §9.3, P7). The team is the authority for its shared
// work. The home keeps which team, where it is and who this person is
// there, plus a cache of the shared tasks and notes this person has, with
// their private planning beside them. The key the home signs in with is
// sealed under `<config>/teams`, never in this database. Always empty in a
// team.
//
// Status is policy, so it has no schema default: the query layer sets it.

export const TEAM_CONNECTION_STATUSES = ['active', 'revoked', 'disconnected'] as const;

/** Private conveniences, never synchronized to a team or included in its history. */
export const personalAreaDefaults = sqliteTable('personal_area_defaults', {
  id: text().primaryKey(),
  ...timestamps,
  teamId: text().notNull().references(() => teamConnections.id, { onDelete: 'cascade' }),
  sourceAreaId: text(),
  areaId: text().notNull().references(() => areas.id, { onDelete: 'cascade' }),
}, (t) => [
  uniqueIndex('uniq_personal_area_default_team').on(t.teamId).where(sql`${t.sourceAreaId} IS NULL`),
  uniqueIndex('uniq_personal_area_default_source').on(t.teamId, t.sourceAreaId).where(sql`${t.sourceAreaId} IS NOT NULL`),
]);

export const referenceAreaChoices = sqliteTable('reference_area_choices', {
  id: text().primaryKey(),
  ...timestamps,
  entityType: text({ enum: ['task', 'note'] }).notNull(),
  entityId: text().notNull(),
  // No row means legacy/unknown. A manual clear is a choice too.
  choice: text({ enum: ['unselected', 'default', 'manual'] }).notNull(),
}, (t) => [uniqueIndex('uniq_reference_area_choice').on(t.entityType, t.entityId)]);

export const teamConnections = sqliteTable('team_connections', {
  // The team's own home id: stable across its addresses and renames.
  id: text().primaryKey(),
  ...timestamps,
  name: text().notNull(),
  // The team's HTTPS URL, independent of its stable id.
  url: text().notNull(),
  // This person's member id there. Joining from My Ri and connecting an
  // existing team sign-in both keep the same member.
  memberId: text().notNull(),
  memberName: text().notNull(),
  role: text({ enum: MEMBER_ROLES }).notNull(),
  // `revoked`: the team stopped accepting this home's key (removal or sign
  // out), so nothing is fetched or written. `disconnected`: this person
  // chose to stop. Either way the private planning stays.
  status: text({ enum: TEAM_CONNECTION_STATUSES }).notNull(),
  lastSyncedAt: text(),
  lastError: text(),
  lastErrorAt: text(),
  // The team's own color as the last pass read it (its `home.color`). Null
  // when it has none, or runs a Ri too old to say.
  teamColor: text(),
  // This person's own color for the team, which wins over the team's in My Ri
  // and its spaces. Null follows the team's.
  colorOverride: text(),
});

// A team grant is a single-use secret that admits someone (§9.1, §3.1):
//
// - `setup`: finishes a team provisioned on a server by its operator. The
//   person who opens it names the team and becomes its owner.
// - `invite`: admits a new member, who confirms their name. Expires, and an
//   owner can revoke it before it's used.
// - `sign_in`: signs an existing member in on another client.
//
// Only the secret's hash is stored, as for device grants.
export const TEAM_GRANT_KINDS = ['setup', 'invite', 'sign_in'] as const;

export const teamGrants = sqliteTable(
  'team_grants',
  {
    id: text().primaryKey(),
    ...timestamps,
    kind: text({ enum: TEAM_GRANT_KINDS }).notNull(),
    hash: text().notNull().unique(),
    // `sign_in`: the member it signs in. `invite` and `setup`: the member it
    // made, once used.
    memberId: text().references((): AnySQLiteColumn => members.id, { onDelete: 'cascade' }),
    // `invite`: the role the new member gets.
    role: text({ enum: MEMBER_ROLES }),
    createdByMemberId: text().references((): AnySQLiteColumn => members.id, { onDelete: 'set null' }),
    expiresAt: text().notNull(),
    redeemedAt: text(),
    redeemedByApiKeyId: text().references((): AnySQLiteColumn => apiKeys.id, { onDelete: 'set null' }),
    revokedAt: text(),
  },
  (table) => [
    index('idx_team_grants_kind').on(table.kind, table.redeemedAt, table.revokedAt),
    index('idx_team_grants_member').on(table.memberId),
  ],
);

// A shared-work change made through the team's MCP, recorded with the change
// itself (docs/homes-spec.md §9.8). A client that lost the response sends the
// same idempotency key again and gets this outcome back instead of a second
// change. The same key with a different request is refused. One per member,
// tool and key.
export const sharedOperationReceipts = sqliteTable(
  'shared_operation_receipts',
  {
    id: text().primaryKey(),
    ...timestamps,
    memberId: text().notNull().references((): AnySQLiteColumn => members.id),
    // The client that made it.
    apiKeyId: text().references((): AnySQLiteColumn => apiKeys.id, { onDelete: 'set null' }),
    action: text().notNull(),
    idempotencyKey: text().notNull(),
    // A hash of the request, normalized, without its idempotency key.
    intentHash: text().notNull(),
    entityType: text({ enum: ['task', 'note', 'area'] }).notNull(),
    entityId: text().notNull(),
    // What the tool returned the first time.
    outcome: text({ mode: 'json' }).$type<unknown>().notNull(),
  },
  (table) => [
    uniqueIndex('uniq_shared_operation_receipts_key').on(table.memberId, table.action, table.idempotencyKey),
    index('idx_shared_operation_receipts_entity').on(table.entityType, table.entityId),
  ],
);

// A team's own AI (docs/homes-spec.md §9.9, P8.4): off until its owner
// turns it on with a model-provider key provisioned for the team. One row.
// The key itself is sealed under `<config>/team-ai`, never here: this keeps
// what Settings may show and how it last went. Subscription is the default,
// API billing is an explicit choice, and failed auth never changes accounts.
export const TEAM_AI_HARNESSES = KNOWN_HARNESS_IDS;
export const TEAM_AI_PROVIDERS = ['anthropic'] as const;
export const TEAM_AI_AUTH_MODES = ['subscription', 'api_key'] as const;

export const teamAiSettings = sqliteTable('team_ai_settings', {
  id: text().primaryKey(),
  ...timestamps,
  enabled: integer({ mode: 'boolean' }).notNull(),
  // The one runtime qualified to keep to the team's tools (§9.9).
  harness: text({ enum: TEAM_AI_HARNESSES }).notNull(),
  provider: text({ enum: TEAM_AI_PROVIDERS }).notNull(),
  model: text(),
  // NULL means no explicit choice: use the host subscription.
  authMode: text({ enum: TEAM_AI_AUTH_MODES }),
  // What the owner calls the account, shown in Settings. Never the key.
  credentialLabel: text(),
  credentialSetAt: text(),
  // The team's main conversation, made the first time Team AI is turned on.
  mainChatSessionId: text().references((): AnySQLiteColumn => chatSessions.id, { onDelete: 'set null' }),
  lastError: text(),
  lastErrorAt: text(),
  lastOkAt: text(),
  updatedByMemberId: text().references((): AnySQLiteColumn => members.id),
  });

/** Viewer preferences belong to a member, independently of shared work and other members. */
export const memberPreferences = sqliteTable('member_preferences', {
  id: text().primaryKey(),
  ...timestamps,
  memberId: text().notNull().references((): AnySQLiteColumn => members.id, { onDelete: 'cascade' }),
  voiceAutoSend: integer({ mode: 'boolean' }),
  voiceModel: text(),
  modelFavorites: text({ mode: 'json' }).$type<NonNullable<(typeof userState.$inferSelect)['modelFavorites']>>(),
  currentMainChats: text({ mode: 'json' }).$type<Record<string, string>>().notNull().default({}),
}, table => [uniqueIndex('uniq_member_preferences').on(table.memberId)]);

export const memberChatViews = sqliteTable('member_chat_views', {
  id: text().primaryKey(), ...timestamps,
  memberId: text().notNull().references((): AnySQLiteColumn => members.id, { onDelete: 'cascade' }),
  chatSessionId: text().notNull().references((): AnySQLiteColumn => chatSessions.id, { onDelete: 'cascade' }),
  lastViewedAt: text(), unreadMarkerAt: text(),
}, table => [uniqueIndex('uniq_member_chat_view').on(table.memberId, table.chatSessionId)]);

export const memberExecutionViews = sqliteTable('member_execution_views', {
  id: text().primaryKey(), ...timestamps,
  memberId: text().notNull().references((): AnySQLiteColumn => members.id, { onDelete: 'cascade' }),
  executionId: text().notNull().references((): AnySQLiteColumn => executions.id, { onDelete: 'cascade' }),
  pinnedAt: text(),
}, table => [uniqueIndex('uniq_member_execution_view').on(table.memberId, table.executionId)]);

/** Human work in a shared agent folder has an author even without a chat. */
export const teamActivity = sqliteTable('team_activity', {
  id: text().primaryKey(),
  ...timestamps,
  workspaceId: text().notNull().references((): AnySQLiteColumn => workspaces.id, { onDelete: 'cascade' }),
  memberId: text().notNull().references((): AnySQLiteColumn => members.id),
  apiKeyId: text().notNull().references((): AnySQLiteColumn => apiKeys.id),
  kind: text({ enum: ['file_change', 'terminal_open', 'terminal_control', 'git_change', 'preview_change', 'execution_review'] }).notNull(),
  resource: text().notNull(),
  operation: text().notNull(),
}, table => [index('idx_team_activity_workspace_created').on(table.workspaceId, table.createdAt, table.id)]);

// One member's message to a team's AI, and the turn it gets (docs/homes-spec.md
// §9.9, P8.5). Sends are durable and kept in order: one turn runs at a time
// in each chat, in the order they were accepted, each as the member who sent
// it. A retried send finds its row by the member's own id for it, so a lost
// response never makes a second turn. A turn that was running when the team
// stopped is `interrupted`, never run again on its own.
export const TEAM_CHAT_TURN_STATUSES = ['queued', 'running', 'done', 'failed', 'cancelled', 'interrupted'] as const;

export const teamChatTurns = sqliteTable(
  'team_chat_turns',
  {
    id: text().primaryKey(),
    ...timestamps,
    chatSessionId: text().notNull().references((): AnySQLiteColumn => chatSessions.id, { onDelete: 'cascade' }),
    memberId: text().notNull().references((): AnySQLiteColumn => members.id),
    // The member's own id for this send, for retries.
    clientSendId: text().notNull(),
    // A revoked client cannot leave queued native work authorized indefinitely.
    requestingApiKeyId: text().references((): AnySQLiteColumn => apiKeys.id),
    // The message's row in chat_events.
    messageEventId: text().notNull(),
    // Accepted order within the chat.
    seq: integer().notNull(),
    status: text({ enum: TEAM_CHAT_TURN_STATUSES }).notNull(),
    startedAt: text(),
    finishedAt: text(),
    error: text(),
  },
  (table) => [
    uniqueIndex('uniq_team_chat_turns_send').on(table.chatSessionId, table.memberId, table.clientSendId),
    uniqueIndex('uniq_team_chat_turns_seq').on(table.chatSessionId, table.seq),
    index('idx_team_chat_turns_status').on(table.status, table.chatSessionId, table.seq),
    index('idx_team_chat_turns_message').on(table.chatSessionId, table.messageEventId),
  ],
);

// ─── Workspace setups ─────────────────────────────────────────
// An agent's folder on each device it runs on (docs/homes-spec.md §4.1,
// §4.2): where the person chose it is, and what the device found when it
// last checked. The home's records are the only place it's kept, and the
// device checks it before it prepares work there. (The UI calls a
// workspace an agent.)

export const workspaceSetups = sqliteTable(
  'workspace_setups',
  {
    id: text().primaryKey(),
    ...timestamps,
    workspaceId: text()
      .notNull()
      .references((): AnySQLiteColumn => workspaces.id, { onDelete: 'cascade' }),
    deviceId: text()
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    // The agent's project folder on that device. The home's records are the
    // only place it's kept (docs/homes-spec.md §4.1): the device checks it.
    sourcePath: text().notNull(),
    // Whether the device found it when it last checked. Null until it has.
    found: integer({ mode: 'boolean' }),
    // Its linked folders on that device, as the home resolves them from
    // `reference_folders` and `folder_links` with the device's last check.
    // Derived: written only by `recomputeWorkspaceSetups`, never edited.
    references: text({ mode: 'json' }).$type<SetupReferenceReport[]>().notNull().default([]),
    // `ready` once the device found the project folder and every linked
    // folder is chosen and found, `unchecked` until it has looked (work can
    // start: it checks again before it prepares).
    status: text({ enum: ['ready', 'unchecked', 'missing_folder', 'missing_reference'] }).notNull(),
    problem: text(),
    // When the device last checked it, or when it was last changed.
    reportedAt: text().notNull(),
  },
  (table) => [
    uniqueIndex('uniq_workspace_setups_workspace_device').on(table.workspaceId, table.deviceId),
    index('idx_workspace_setups_device').on(table.deviceId),
  ],
);

/**
 * One harness as a worker found it on its device: the view the harness
 * runtime gives (src/lib/harness/runtime.ts `HarnessRuntimeView`), as JSON.
 */
export interface WorkerHarnessReport {
  harness: string;
  binary: { status: string; command?: string | null; version?: string | null; error?: string };
  capabilities: Record<string, { supported: boolean; status?: string; reason?: string | null }>;
  /** Explicitly granted team auth only. Opaque revision, never a credential or account token. */
  auth?: { mode: 'subscription' | 'api_key'; revision: string; available: boolean };
}

/** One linked folder of an agent on a device, as the home resolves it (`recomputeWorkspaceSetups`). */
export interface SetupReferenceReport {
  alias: string;
  value?: string | { agentId: string } | null;
  form: 'path' | 'agent' | 'omitted' | 'unconfigured';
  path: string | null;
  exists: boolean;
  problem: string | null;
}

// ─── Workspaces ───────────────────────────────────────────────
// A workspace is a folder on disk the user organizes around. For git
// workspaces, every execution session gets its own worktree so concurrent
// sessions don't step on each other. Non-git workspaces share `cwd`.

export const workspaces = sqliteTable(
  'workspaces',
  {
    id: text().primaryKey(),
    ...timestamps,
    agentCoordinationPolicy: text({ enum: ['ask', 'allow'] }),
    name: text().notNull(),
    slug: text().notNull().unique(),
    emoji: text(),
    attachments: text({ mode: 'json' }).$type<StoredAttachment[]>().default([]),
    cwd: text().notNull(),
    // Fact, not policy: callers detect it from the filesystem and must
    // always say. No default and no ?? fallback, a forgotten value is a bug.
    isGit: integer({ mode: 'boolean' }).notNull(),
    baseBranch: text(),
    remoteName: text(),
    worktreeRoot: text(),
    // Globs to copy from `cwd` into each new session's worktree at creation
    // time. Picomatch dialect, dot-aware. `.env*` is the default so secrets
    // travel with the worktree without symlinking back to source. The committed
    // beamd project config (`beamd.yaml`) is tracked, so git already puts it in
    // the worktree; add the gitignored local override (`beamd.local.yaml`) to
    // this list if you want that to travel too.
    filesToCopy: text({ mode: 'json' }).$type<string[]>().notNull(),
    // Integration allowlist for this workspace's executions (service-grain, optional account set).
    // Empty = no integrations for executions. See docs/integrations-workspace-scoping-spec.md.
    integrationScopes: text({ mode: 'json' })
      .$type<WorkspaceIntegrationScope[]>()
      .notNull()
      .default([]),
    // Worktree lifecycle scripts (all optional). Ri runs each as `sh -lc` in
    // the execution's worktree, with $RI_SOURCE_CHECKOUT_PATH /
    // $RI_WORKTREE_PATH / $RI_BRANCH_NAME exported. Ri stays
    // strategy-agnostic — the project decides what these do (install deps, copy
    // caches, run migrations, codegen, …).
    //   setupCommand    — runs once after the worktree is created (post file-copy).
    //   teardownCommand — runs on archive, before the worktree is removed.
    setupCommand: text(),
    teardownCommand: text(),
    // The dev command that *starts* the worktree's server for previews. Ri runs
    // it in the worktree, auto-assigns a stable port (injected as `PORT`), and
    // confirms it's listening. How a preview is *reached* (localhost vs a remote
    // provider) is a global setting, not a per-workspace mode — see
    // `preview_targets` + docs/preview-system-spec.md. (Renamed from
    // `previewCommand`; matches `preview_targets.startCommand`.)
    startCommand: text(),
    areaId: text().references(() => areas.id, { onDelete: 'set null' }),
    // What this agent is for, in a sentence (the UI calls a workspace an
    // agent). Null means unset. Capped in the query layer.
    purpose: text(),
    // Standing instructions for this agent's chats: delivered to its main chat
    // and to every execution it starts. Null means none. Capped in the query
    // layer.
    instructions: text(),
    // The device this agent's new executions run on, as the person chose
    // with "Make this the default" (docs/homes-spec.md §3.3, P3.1). Null means
    // never chosen: resolved at read time to the home when its setup is
    // usable, otherwise the first device set up for the agent. A one-off
    // "Run on" choice never changes it.
    defaultDeviceId: text().references((): AnySQLiteColumn => devices.id, { onDelete: 'set null' }),
    // Local handoff and review guidance, layered after the shared preference.
    workResultGuidance: text(),
    // Null keeps inheritance: automatic review is off until this agent opts in.
    reviewBeforeHandoff: integer({ mode: 'boolean' }),
    // Reviewer settings are independent of authoring and global preferences.
    reviewDefaults: text({ mode: 'json' }).$type<Partial<{
      harness: HarnessId | null;
      model: string | null;
      variant: string | null;
      effort: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | null;
    }>>(),
    position: integer().notNull().default(0),
    collapsed: integer({ mode: 'boolean' }).notNull(),
    // When true, the Live-session explainer modal is skipped for this workspace
    // and the Zap action starts a Live execution directly. Per-workspace because
    // the risk it warns about (no isolation, commits land on the checked-out
    // branch) is a property of the specific repo, not a global preference. Users
    // opt in via the modal's "Don't ask again" checkbox and can re-arm it from
    // workspace settings.
    skipLiveConfirm: integer({ mode: 'boolean' }).notNull(),
    // Whether this workspace's executions get the agent browser (creator
    // defaults it on). ANDs with the global capability gate (auth config `browserEnabled` /
    // `isBrowserEnabled()`): a workspace execution browses only when both the
    // app and this workspace allow it. See docs/browser-capability-proposal.md.
    browserEnabled: integer({ mode: 'boolean' }).notNull(),
    // The browser profile whose sign-ins it uses (`browser_profiles`). Null is
    // the person's own: they sign in once and every agent is signed in
    // (docs/shared-home-browser.md, "Profiles"). Not a foreign key: an agent
    // whose profile is missing must stay signed out, never fall back to theirs.
    browserProfileId: text(),
    status: text({ enum: ['active', 'archived'] }).notNull(),
    archivedAt: text(),
    createdByMemberId: text().references((): AnySQLiteColumn => members.id),
  },
  (table) => [
    index('idx_workspaces_status_position').on(table.status, table.position),
    index('idx_workspaces_area_id').on(table.areaId),
  ],
);

// ─── Browser profiles ─────────────────────────────────────────
// A set of sign-ins the person named, such as "Work", kept apart from their
// own. Its cookies are in a folder by the same id on this computer, which
// backups leave out, so one that was restored is signed out of everything.
export const browserProfiles = sqliteTable('browser_profiles', {
  id: text().primaryKey(),
  ...timestamps,
  name: text().notNull(),
});

// ─── Reference folders ────────────────────────────────────────
// A folder beside a workspace that its agents work with: a sibling repo, a docs
// directory, an installed dependency's source. The agent is told the folder
// exists and why, which is the actual gap — it can already read any absolute
// path, it just never knows to look. Editable unless marked read only. See
// docs/reference-folders-spec.md.
//
// Points at either another workspace (`targetWorkspaceId`) or a bare path on
// disk (`path`), never both. Forcing every consultable folder to be a full
// workspace drags in worktrees, previews, and integration scopes for something
// that only needs to be grepped.
//
// `workspaceId` NULL means the reference is global and visible from every
// workspace, matching the brain-level convention in `triggers`.

export const referenceFolders = sqliteTable(
  'reference_folders',
  {
    id: text().primaryKey(),
    ...timestamps,
    // Owning workspace. NULL = global (visible everywhere).
    workspaceId: text().references(() => workspaces.id, { onDelete: 'cascade' }),
    // What the user types after `@`. Lowercase `[a-z0-9][a-z0-9._-]*`, so the
    // mention parser never has to disambiguate an alias from a path.
    alias: text().notNull(),
    // Retired by the homes build: the home's path for a folder, which moved
    // to `folder_links` with every other device's. Read only by the boot
    // step that moves it (`moveFolderRecords`). Kept to the next baseline
    // squash.
    path: text(),
    // Workspace target. Resolved to that workspace's `cwd` at read time so the
    // reference survives the folder moving. Mutually exclusive with `path`.
    // Nothing resolves to a live worktree or branch — a reference points at a
    // folder and the agent gets whatever is in it.
    targetWorkspaceId: text().references((): AnySQLiteColumn => workspaces.id, {
      onDelete: 'cascade',
    }),
    // Optional note rendered under the path in the agent's prompt. Adding a
    // reference should be one field, so this is only for when the alias and
    // path don't already say why you'd look there.
    description: text(),
    position: integer().notNull().default(0),
    status: text({ enum: ['active', 'archived'] }).notNull(),
    archivedAt: text(),
    // True keeps agents from changing anything in the folder: the prompt says
    // so, and Claude's editing tools are denied there. Null means the person
    // never chose, resolved by `isReadOnly` at read time, so folders linked
    // before this column follow the current default (editable).
    readOnly: integer({ mode: 'boolean' }),
  },
  (table) => [
    index('idx_reference_folders_workspace').on(table.workspaceId, table.status),
    index('idx_reference_folders_target').on(table.targetWorkspaceId),
    // Alias uniqueness is per scope. Two partial indexes rather than one
    // UNIQUE(workspace_id, alias), because SQLite treats every NULL as
    // distinct and would let duplicate global aliases through.
    uniqueIndex('uniq_reference_folders_global_alias')
      .on(table.alias)
      .where(sql`${table.workspaceId} IS NULL AND ${table.status} = 'active'`),
    uniqueIndex('uniq_reference_folders_workspace_alias')
      .on(table.workspaceId, table.alias)
      .where(sql`${table.workspaceId} IS NOT NULL AND ${table.status} = 'active'`),
  ],
);

/**
 * Where a linked folder is on one device (docs/homes-spec.md §4.1): the
 * home's record, the only one kept. A linked folder for every agent has one
 * place per device, shared by every agent there. A linked folder that's
 * another agent has no links: it's that agent's project folder there.
 */
export const folderLinks = sqliteTable(
  'folder_links',
  {
    id: text().primaryKey(),
    ...timestamps,
    deviceId: text()
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    referenceFolderId: text()
      .notNull()
      .references(() => referenceFolders.id, { onDelete: 'cascade' }),
    // Where it is on that device. Null: that device goes without it.
    path: text(),
    // Whether the device found it when it last checked. Null until it has.
    found: integer({ mode: 'boolean' }),
    checkedAt: text(),
  },
  (table) => [
    uniqueIndex('uniq_folder_links_device_reference').on(table.deviceId, table.referenceFolderId),
    index('idx_folder_links_reference').on(table.referenceFolderId),
  ],
);

// ─── Executions ───────────────────────────────────────────────
// A durable work artifact anchored to a workspace: the worktree, branch,
// base SHA, PR linkage, provisioning state, and "take over locally"
// lifecycle. Distinct from a chat_session, which is a single conversation
// against the artifact — one execution can host many chats over its life
// (e.g. a recurring trigger starts a fresh chat each fire against the
// same worktree). See `docs/executions-spec.md`.
//
// These columns were lifted off `chat_sessions`; a chat now points at its
// execution via `chat_sessions.execution_id` (nullable — coordinator and
// content chats have no execution).

export const executions = sqliteTable(
  'executions',
  {
    id: text().primaryKey(),
    ...timestamps,
    agentCoordinationPolicy: text({ enum: ['ask', 'allow'] }),
    userId: text().notNull().default('local'),

    // What this execution is anchored to. Required — executions are
    // workspace work artifacts. CASCADE: workspace deletion takes its
    // executions with it. The transitive cascade to chats is broken at
    // `chat_sessions.execution_id` (SET NULL) so transcripts survive the
    // workspace deletion as orphaned-but-readable history.
    workspaceId: text()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),

    // Optional label. Most executions don't need one; recurring trigger
    // executions might be labeled "morning-triage" etc. for the UI.
    label: text(),
    labelRevision: integer().notNull().default(0),

    // Durable git state — lifted from chat_sessions. All nullable because
    // executions exist before worktree provisioning completes (and non-git
    // workspaces never get these set — the agent runs from `workspace.cwd`).
    worktreePath: text(),
    branchName: text(),
    baseSha: text(),

    // Explicit PR link override — lifted from chat_sessions. See the column
    // comment on the (now-legacy) chat_sessions.pr_number for semantics.
    prNumber: integer(),

    // Worktree provisioning state — lifted from chat_sessions. `setup_error`
    // holds the last failure (null once the worktree exists); `setup_started_at`
    // anchors the "creating worktree… Ns" counter to the current attempt.
    setupError: text(),
    setupStartedAt: text(),
    // Non-fatal provisioning note. Distinct from `setup_error`, which is
    // terminal and blocks the session: this records that setup SUCCEEDED but
    // with a caveat worth showing — the common one being "couldn't reach the
    // remote, so this worktree started from your local branch and may be
    // behind." Silently rooting at stale code is the failure mode this exists
    // to prevent. Cleared on each provisioning attempt.
    setupWarning: text(),

    // Setup *script* state (the workspace's `setupCommand`). Runs in the
    // BACKGROUND once the worktree is ready, so chat is available immediately —
    // distinct from the (faster) worktree provisioning above. `setupScriptStatus`
    // drives the "Running setup script…" indicator; `setupScriptError` holds the
    // last failure's output tail. Null status = no script / not started.
    setupScriptStatus: text({ enum: ['running', 'done', 'failed'] }),
    setupScriptError: text(),

    // Retired: "take over locally" (P4.5, docs/homes-spec.md §8.2). Continue
    // here replaced it, and nothing reads or writes these now. They stay
    // until the next baseline squash drops them: SQLite can't drop a
    // foreign-key column in place, so dropping them now means rebuilding
    // `executions`, which this history doesn't need.
    takeoverStartedAt: text(),
    takeoverBaseSha: text(),
    takeoverBranch: text(),
    takeoverToken: text(),
    takeoverTokenExpiresAt: text(),
    takeoverChatSessionId: text().references((): AnySQLiteColumn => chatSessions.id, {
      onDelete: 'set null',
    }),

    // Manually-pasted preview URLs (BYO tunnel — ngrok/cloudflared/whatever).
    // The user runs their own tunnel and pastes the URL; Ri stores it and
    // the ManualProvider serves it for the preview. A small list so a
    // multi-service worktree can carry one URL per service (`service: null`
    // is the default/only service). See docs/preview-system-spec.md §6 and
    // the `PreviewUrl` shape below.
    previewUrls: text({ mode: 'json' }).$type<PreviewUrl[]>().notNull().default([]),

    status: text({ enum: ['active', 'archived'] }).notNull(),

    archivedAt: text(),

    // Ownership (which task(s) this execution is doing) lives in the
    // `execution_tasks` join table, not a column here, so an execution can own
    // several tasks (a batch with shared context) and a task can be worked by
    // several executions.

    // Rail pin — a transient working-set marker, non-null iff pinned. The
    // value is *when* it was pinned, which orders the rail's "Pinned" group
    // (most-recently-pinned first) and stays stable as agents work (a pin is
    // a fixed anchor, not something that should reshuffle by activity).
    //
    // Deliberately a pin, NOT a priority/favorite: it means "keep this
    // reachable while I bounce between things", not "this matters forever".
    // Archiving clears it (see `archiveExecution`) so a pin never outlives
    // the active work it points at and the group can't rot into a graveyard.
    pinnedAt: text(),
    createdByMemberId: text().references((): AnySQLiteColumn => members.id),
  },
  (table) => [
    index('idx_executions_workspace_status').on(table.workspaceId, table.status),
    uniqueIndex('uniq_executions_takeover_token')
      .on(table.takeoverToken)
      .where(sql`${table.takeoverToken} IS NOT NULL`),
  ],
);

// ─── Execution scratchpads ────────────────────────────────────
// A workstream's scratchpad: Markdown the person jots while the work runs
// (the next ask, what's left, a question for later). One per execution,
// shared by every chat tab in it, so switching or closing a tab never hides
// it (docs/scratchpad.md, "A workstream's pad"). Its own table, as the
// personal pad has, so nothing that reads executions or chats (lists, the
// rail, agent actions) carries the person's working memory. Agents see it
// only when a message mentions it (`[[scratchpad]]`). A row exists once
// something was written. `updatedAt` is when it last changed.
export const executionScratchpads = sqliteTable('execution_scratchpads', {
  executionId: text()
    .primaryKey()
    .references(() => executions.id, { onDelete: 'cascade' }),
  ...timestamps,
  body: text().notNull(),
});

// ─── A scratchpad as shared with one message ──────────────────
// What a workstream's pad said when the person sent or queued a message that
// mentions it (`@scratchpad`), keyed by the message's id (a queued message
// keeps its id when it's sent). The agent gets this, never the live pad, so
// what's shared is what the person chose when they sent it, and a message
// that waits in the queue doesn't pick up what they wrote afterwards. Only
// the person's own messages get one: a message an agent writes never carries
// the pad (docs/scratchpad.md, "A workstream's pad").
export const messageScratchpads = sqliteTable(
  'message_scratchpads',
  {
    messageId: text().primaryKey(),
    ...timestamps,
    chatSessionId: text()
      .notNull()
      .references((): AnySQLiteColumn => chatSessions.id, { onDelete: 'cascade' }),
    body: text().notNull(),
  },
  (table) => [index('idx_message_scratchpads_chat').on(table.chatSessionId)],
);

// ─── Execution ↔ Task ownership ───────────────────────────────
// Many-to-many: an execution can own several tasks (a batch that shares
// context), and a task can be worked by several executions (several attempts =
// one In progress outcome). Taskless quick work simply has no rows here.
// Distinct from references/mentions (chat_refs), which are context, not
// ownership. If this ever proves clunky it collapses cleanly back to a single
// executions.task_id column.

export const executionTasks = sqliteTable(
  'execution_tasks',
  {
    id: text().primaryKey(),
    ...timestamps,
    executionId: text()
      .notNull()
      .references((): AnySQLiteColumn => executions.id, { onDelete: 'cascade' }),
    taskId: text()
      .notNull()
      .references((): AnySQLiteColumn => tasks.id, { onDelete: 'cascade' }),
  },
  (table) => [
    // One association row per (execution, task); re-attaching the same pair is a
    // no-op, not a duplicate.
    uniqueIndex('uniq_execution_tasks_pair').on(table.executionId, table.taskId),
    // "workstreams associated with task T" (the live-work guard) and "tasks a workstream is associated with".
    index('idx_execution_tasks_task').on(table.taskId),
    index('idx_execution_tasks_execution').on(table.executionId),
  ],
);

// ─── Execution Reviews ────────────────────────────────────────
// Durable review-through for agent output. A review is recorded against the
// EXACT output event being judged, so reading output (which only moves unread
// state) never counts as review, and new output after the last reviewed output
// creates a fresh Review obligation. Append-only; the newest row for an output
// event is its current disposition.

export const executionReviews = sqliteTable(
  'execution_reviews',
  {
    id: text().primaryKey(),
    ...timestamps,
    executionId: text()
      .notNull()
      .references(() => executions.id, { onDelete: 'cascade' }),
    // The chat_events output event this review dispositions. Not a FK so a
    // pruned transcript event cannot orphan the review record.
    outputEventId: text().notNull(),
    disposition: text({ enum: ['accepted', 'changes_requested', 'dismissed'] }).notNull(),
    actorSource: text({ enum: ['human', 'ai', 'system'] }).notNull(),
    actorSessionId: text().references((): AnySQLiteColumn => chatSessions.id, { onDelete: 'set null' }),
    note: text(),
  },
  (table) => [
    index('idx_execution_reviews_execution').on(table.executionId, table.createdAt),
    index('idx_execution_reviews_output').on(table.outputEventId),
  ],
);

// Durable handoff snapshots. These feature-owned rows never change task lifecycle.
export type WorkResultLink =
  | { kind: 'url'; label: string; url: string }
  | { kind: 'preview'; label: string; previewTargetId: string; path?: string };

/**
 * What helps a person understand, check and steer a handoff, shown under the
 * chat's final message: where to open it, the calls the agent made without
 * asking, the checks only the person can make, what the agent verified and
 * couldn't (folded), and what the person can say next: one go step or a
 * decision between options.
 */
export interface WorkResultWalkthrough {
  /** Server-captured changes. A review belongs to these patches, even after a force push. */
  changes?: {
    repo: string; branch: string; headSha: string; baseSha: string;
    number?: number; base?: string; fileName: string; digest: string;
  }[];
  /** Where the person can use the work now: a running local app, a beamd link, a preview, staging. */
  tryIt?: WorkResultLink[];
  /** Choices the agent made without asking that the person might want otherwise, each with what it means for them. */
  calls?: { call: string; why?: string }[];
  /** Checks only the person can make, each with what they should see. */
  steps?: { step: string; expect?: string }[];
  checked?: string[];
  notChecked?: string[];
  /** The step the agent takes when the person says go. `message` is sent to the chat as theirs. */
  nextStep?: { label: string; message: string };
  /** A choice the person makes before the agent goes on. Each option's `message` is sent to the chat as theirs. Takes the place of `nextStep`. */
  decision?: { question: string; options: { label: string; detail?: string; message: string; recommended?: boolean }[] };
  /** Markdown for commits, files, tests and IDs. */
  details?: string;
}

export interface WorkResultCodeRevision {
  commitSha: string | null;
  workingTreeState: 'clean' | 'dirty' | 'unknown';
  capturedAt: string;
  checkpointRef?: string;
}

export type WorkResultReviewSelection = {
  harness: ExplicitHarnessSelection['providerId'] | null;
  model: string | null;
  variant: string | null;
  effort: ExplicitHarnessSelection['effort'];
  /** Absent on legacy saved assignments, which retain native defaults. */
  serviceTier?: ExplicitHarnessSelection['serviceTier'];
  /** Absent on assignments saved before it was its own setting. */
  ultracode?: ExplicitHarnessSelection['ultracode'];
  explicit?: {
    harness?: ExplicitHarnessSelection['providerId'];
    model?: string | null;
    variant?: string | null;
    effort?: ExplicitHarnessSelection['effort'];
  };
};

export interface WorkResultReviewScope {
  requested: {
    resultId: string;
    codeRevision?: WorkResultCodeRevision | null;
    repository?: string | null;
    baseSha?: string | null;
    attachments: StoredAttachment[];
    capturedAt: string;
    limitations?: string[];
  };
  observed?: {
    codeRevision?: WorkResultCodeRevision | null;
    repository?: string | null;
    baseSha?: string | null;
    attachments?: StoredAttachment[];
    capturedAt?: string;
    drift?: boolean | null;
    limitations?: string[];
  };
  /** Evidence supplied by a reporter, kept distinct from server observations. */
  reported?: WorkResultReviewScope['observed'];
}

export interface WorkResultReviewProvenance {
  method: 'native_review' | 'fresh_session' | 'reported_review';
  independence: 'observed' | 'reported' | 'unknown';
  observedHarness?: ExplicitHarnessSelection['providerId'] | null;
  observedModel?: string | null;
  observedEffort?: ExplicitHarnessSelection['effort'];
  nativeReviewId?: string | null;
  /** Historical server-observed identities remain after nullable runtime FKs prune. */
  reviewerSessionId?: string;
  runtimeRunId?: string;
  reporterSessionId?: string;
  reusedReviewId?: string;
  /** Server-owned opt-in policy identity, retained independently of the authoring chat. */
  automaticWorkspaceId?: string;
  /** The assignment from another chat the asking chat was working on, which stays open until this comes back. */
  assignmentId?: string;
  automaticRequestId?: string;
  limitations?: string[];
}

/** Exact retained inspection selected when feedback was submitted. */
export interface WorkResultFeedbackContext {
  reviewId?: string;
  attachmentFileName?: string;
  previewTargetId?: string;
}

export const workResults = sqliteTable('work_results', {
  id: text().primaryKey(),
  ...timestamps,
  userId: text().notNull().default('local'),
  actorSource: text({ enum: ['human', 'ai', 'system'] }).notNull(),
  actorUserId: text().notNull(),
  actorMemberId: text().references(() => members.id),
  actorSessionId: text().references((): AnySQLiteColumn => chatSessions.id, { onDelete: 'set null' }),
  sourceChatSessionId: text().references((): AnySQLiteColumn => chatSessions.id, { onDelete: 'set null' }),
  sourceExecutionId: text().references((): AnySQLiteColumn => executions.id, { onDelete: 'set null' }),
  sourceEventId: text().references((): AnySQLiteColumn => chatEvents.id, { onDelete: 'set null' }),
  requestHash: text().notNull(),
  title: text(),
  body: text().notNull(),
  attention: text(),
  attachments: text({ mode: 'json' }).$type<StoredAttachment[]>().notNull().default([]),
  links: text({ mode: 'json' }).$type<WorkResultLink[]>().notNull().default([]),
  codeRevision: text({ mode: 'json' }).$type<WorkResultCodeRevision>(),
  supersedesId: text().references((): AnySQLiteColumn => workResults.id, { onDelete: 'restrict' }),
  walkthrough: text({ mode: 'json' }).$type<WorkResultWalkthrough>(),
}, (table) => [
  index('idx_work_results_source_chat').on(table.sourceChatSessionId, table.createdAt, table.id),
  index('idx_work_results_source_execution').on(table.sourceExecutionId, table.createdAt, table.id),
  // Deleting a session's chat_events checks this FK once per event, which scans the table without it.
  index('idx_work_results_source_event').on(table.sourceEventId),
  index('idx_work_results_user').on(table.userId, table.createdAt, table.id),
  uniqueIndex('uniq_work_results_successor').on(table.supersedesId).where(sql`${table.supersedesId} IS NOT NULL`),
  // Historical CHECK names stay stable because renaming them would rebuild the table.
  check('results_no_self_supersession', sql`${table.supersedesId} IS NULL OR ${table.supersedesId} <> ${table.id}`),
]);

export const workResultTasks = sqliteTable('work_result_tasks', {
  id: text().primaryKey(),
  ...timestamps,
  resultId: text().notNull().references(() => workResults.id, { onDelete: 'restrict' }),
  taskId: text().notNull().references(() => tasks.id, { onDelete: 'cascade' }),
}, (table) => [
  uniqueIndex('uniq_work_result_tasks_pair').on(table.resultId, table.taskId),
  index('idx_work_result_tasks_task').on(table.taskId, table.resultId),
]);

export const workResultDecisions = sqliteTable('work_result_decisions', {
  id: text().primaryKey(),
  ...timestamps,
  userId: text().notNull().default('local'),
  resultId: text().notNull().references(() => workResults.id, { onDelete: 'restrict' }),
  requestHash: text().notNull(),
  disposition: text({ enum: ['accepted', 'changes_requested', 'dismissed'] }).notNull(),
  actorSource: text({ enum: ['human', 'ai', 'system'] }).notNull(),
  actorUserId: text().notNull(),
  actorMemberId: text().references(() => members.id),
  actorSessionId: text().references((): AnySQLiteColumn => chatSessions.id, { onDelete: 'set null' }),
  note: text(),
  attachments: text({ mode: 'json' }).$type<StoredAttachment[]>().notNull().default([]),
  context: text({ mode: 'json' }).$type<WorkResultFeedbackContext>(),
  feedbackSessionId: text().references((): AnySQLiteColumn => chatSessions.id, { onDelete: 'set null' }),
  // A soft message reference preserves delivery identity after transcript pruning.
  feedbackMessageId: text(),
}, (table) => [
  index('idx_work_result_decisions_result').on(table.resultId, table.createdAt, table.id),
  uniqueIndex('uniq_work_result_decision_feedback').on(table.feedbackSessionId, table.feedbackMessageId)
    .where(sql`${table.feedbackSessionId} IS NOT NULL AND ${table.feedbackMessageId} IS NOT NULL`),
]);

export const workResultAiReviews = sqliteTable('work_result_ai_reviews', {
  id: text().primaryKey(),
  ...timestamps,
  userId: text().notNull().default('local'),
  resultId: text().notNull().references(() => workResults.id, { onDelete: 'restrict' }),
  actorSource: text({ enum: ['human', 'ai', 'system'] }).notNull(),
  actorUserId: text().notNull(),
  actorMemberId: text().references(() => members.id),
  requestingApiKeyId: text().references(() => apiKeys.id),
  actorSessionId: text().references((): AnySQLiteColumn => chatSessions.id, { onDelete: 'set null' }),
  requestHash: text().notNull(),
  focus: text(),
  brief: text(),
  selection: text({ mode: 'json' }).$type<WorkResultReviewSelection>().notNull(),
  scope: text({ mode: 'json' }).$type<WorkResultReviewScope>().notNull(),
  provenance: text({ mode: 'json' }).$type<WorkResultReviewProvenance>().notNull(),
  reviewerSessionId: text().references((): AnySQLiteColumn => chatSessions.id, { onDelete: 'set null' }),
  runId: text().references((): AnySQLiteColumn => runs.id, { onDelete: 'set null' }),
  reportResultId: text().unique().references(() => workResults.id, { onDelete: 'restrict' }),
  status: text({ enum: ['queued', 'running', 'completed', 'failed', 'cancelled'] }).notNull(),
  statusReason: text(),
}, (table) => [
  index('idx_work_result_ai_reviews_result').on(table.resultId, table.createdAt, table.id),
  index('idx_work_result_ai_reviews_session').on(table.reviewerSessionId),
  index('idx_work_result_ai_reviews_run').on(table.runId),
  uniqueIndex('uniq_work_result_ai_review_active').on(table.resultId)
    .where(sql`${table.status} IN ('queued', 'running')`),
  // Retain historical CHECK names to keep the forward migration rowid-safe.
  check('result_ai_review_distinct_report', sql`${table.reportResultId} IS NULL OR ${table.reportResultId} <> ${table.resultId}`),
  check('result_ai_review_completed_report', sql`${table.status} <> 'completed' OR ${table.reportResultId} IS NOT NULL`),
]);

/**
 * One manually-pasted preview URL on an execution. `service` scopes it to a
 * named service in a multi-service worktree (`null` = the default/only app).
 * `label` is optional human text for the picker ("staging", "ngrok").
 */
export interface PreviewUrl {
  service: string | null;
  url: string;
  label: string | null;
}

// ─── Preview Targets ──────────────────────────────────────────
// The per-worktree (per-execution, optionally per-service) *desired-state*
// record for the preview system: how to (re)start the dev server, the
// stable port it should listen on, and the DNS label its tunnel is named
// after. This is the source of truth for "what should be running" — only
// Ri knows the start command, and a tunnel to a dead port is a useless
// URL, so Ri owns desired state and beamd stays stateless about it.
//
//   - The start command comes from the workspace (`workspaces.startCommand`):
//     one source of truth, so lazy revival can always (re)launch the server.
//   - `port` is stable: a restart reuses it, so the URL stays stable. Null
//     until first allocation.
//   - `previewName` is the single DNS label (`<worktree>[-<service>]`) the
//     beamd/portless tunnel is named after (see src/lib/preview/preview-name).
//   - `pinned` opts a target into eager bring-up on host boot (the
//     restore-set). Default false — never bring up everything or you melt
//     the host.
//   - `lastViewedAt` drives idle-evict: stop the server + close the tunnel
//     after N idle minutes; the name/URL stays reserved so it cold-starts
//     again on next view.
//
// See docs/preview-system-spec.md §2.

export const previewTargets = sqliteTable(
  'preview_targets',
  {
    id: text().primaryKey(),
    ...timestamps,

    // The worktree this preview is for. CASCADE: deleting the execution
    // (e.g. via workspace deletion) drops its preview targets.
    executionId: text()
      .notNull()
      .references(() => executions.id, { onDelete: 'cascade' }),

    // Named service within a multi-service worktree. Null = the default/only
    // app. The (executionId, service) pair is unique — enforced by two
    // partial indexes because SQLite treats NULLs as distinct in a plain
    // unique index (so UNIQUE(executionId, service) would allow duplicate
    // default rows).
    service: text(),

    previewName: text().notNull(),
    port: integer(),
    pinned: integer({ mode: 'boolean' }).notNull(),

    lastViewedAt: text(),
  },
  (table) => [
    index('idx_preview_targets_execution').on(table.executionId),
    uniqueIndex('uniq_preview_targets_exec_default')
      .on(table.executionId)
      .where(sql`${table.service} IS NULL`),
    uniqueIndex('uniq_preview_targets_exec_service')
      .on(table.executionId, table.service)
      .where(sql`${table.service} IS NOT NULL`),
  ],
);

// ─── Chat Sessions ────────────────────────────────────────────
// One row per chat thread. `type` discriminates: coordinator (main thread),
// content (scoped to a task/note), execution (CLI-backed work). Execution
// chats carry workspace_id and point at an `execution_id`; the durable
// git/worktree/PR state lives on the `executions` row, read back
// through `getChatSessionWithExecution`. They may carry external_session_id
// when bound to a CLI session.

/**
 * A chat's personal app tools, keyed by app connector (`app_<slug>`). `modes` holds the person's
 * switch: `on` always loads the app, `off` doesn't list it. An app not in it is automatic: one line
 * until it's needed. `loaded` lists the automatic apps already loaded in this chat.
 */
export interface ChatAppTools {
  modes?: Record<string, 'on' | 'off'>;
  loaded?: string[];
}

export const chatSessions = sqliteTable(
  'chat_sessions',
  {
    id: text().primaryKey(),
    ...timestamps,
    agentCoordinationPolicy: text({ enum: ['ask', 'allow'] }),
    coordinationHeldAt: text(),
    userId: text().notNull().default('local'),
    createdByMemberId: text().references((): AnySQLiteColumn => members.id),
    // Which engine runs this chat. A fact, set by every creator, no default.
    // (Replaced `agent_id`, a pointer to a four-row table that held nothing
    // but this value. See docs/agents-view-spec.md Phase 1.)
    harness: text({ enum: HARNESS_VALUES }).notNull(),
    type: text({ enum: ['coordinator', 'content', 'execution'] }).notNull(),
    surfaceKind: text(),
    surfaceRef: text(),
    status: text({ enum: ['active', 'archived'] }).notNull(),
    label: text(),
    labelSource: text({ enum: ['manual', 'native', 'fallback', 'truncated'] }),
    labelRevision: integer().notNull().default(0),

    // Retired 2026-12-14: the pad belongs to the workstream now
    // (`execution_scratchpads`), shared by every chat tab in it. Nothing
    // reads or writes this column except `moveChatPadsToWorkstreams` at
    // boot, which moves what an older version left here and clears it.
    // Dropping it now would make the update check every link in the
    // database (minutes offline on a large Home) for a column that's empty,
    // so it goes at the next baseline squash, with that boot step.
    scratchPad: text(),

    // Execution-specific fields.
    workspaceId: text().references(() => workspaces.id, { onDelete: 'set null' }),

    // The durable work artifact this chat belongs to. NULL for coordinator
    // and content chats. NOT NULL for active execution chats (see the
    // invariant in docs/executions-spec.md §2.2). ON DELETE SET NULL: if an
    // execution is ever hard-deleted (workspace deletion cascade), the chat
    // survives as an orphaned-but-readable transcript.
    executionId: text().references((): AnySQLiteColumn => executions.id, { onDelete: 'set null' }),
    // The device a chat without an execution runs on (docs/homes-build.md,
    // P0.3 Placement). Null is the home's own device, which is right for the
    // app's main chat, content chats and scheduled coordinator fires. An
    // agent main chat fixed to a connected device has it set. Execution
    // chats run where their execution's placement says.
    deviceId: text().references((): AnySQLiteColumn => devices.id, { onDelete: 'set null' }),

    // Provenance: the run that created this chat. NULL for chats the user
    // opened directly without a run kicking them off (manual chat send from
    // the composer, scratch sessions, etc.). Subsequent runs against this
    // chat are tracked via `runs.chatSessionId` — this field is set once at
    // chat creation and never mutated. ON DELETE SET NULL preserves the
    // chat if the originating run is ever deleted. See
    // docs/async-agents-v1.md §4.3.
    createdByRunId: text().references((): AnySQLiteColumn => runs.id, { onDelete: 'set null' }),

    // Review derivation (timestamp-only, no state column).
    //
    // `last_viewed_at` is the read receipt — bumped on textarea focus, send,
    // and explicit Mark read. Note that in practice this DOES mean opening
    // marks read: the composer autofocuses on session change, so the focus
    // receipt fires without a deliberate act. (The "peek does not mark read"
    // cleanup in execution-view.tsx runs after that and is therefore inert.)
    // This is exactly why `open` and `mark_read` are excluded from the
    // activity policy — if reading counted as activity, opening a chat would
    // silently re-sort the rail. See src/lib/sessions/activity.ts.
    //
    // `unread_marker_at` is the "Mark as unread" override. When set above
    // `last_viewed_at` it forces the session into Unread even when no new
    // agent outcome has landed. Cleared on the next Mark read / interaction.
    lastOutcomeEventAt: text(),
    lastViewedAt: text(),
    unreadMarkerAt: text(),
    // The status line the chat's agent set at the end of its last turn
    // (`set_chat_status`, docs/chat-status-lines.md): one line, whether it
    // waits on the person, their part's size and what it unblocks. Null
    // until set, cleared when a new message reaches the chat. It never
    // changes whether the chat is read.
    turnStatus: text({ mode: 'json' }).$type<ChatTurnStatus>(),
    // What the agent keeps working toward, set with `/goal` (docs/goals.md),
    // as its harness last reported it. Null when there is none.
    goal: text({ mode: 'json' }).$type<ChatGoal>(),
    // The plan event (chat_events.id) that was the agent's checklist when its
    // work last finished. Progress shows nothing for it, and for a list that
    // lasts the session leaves its steps behind (lib/executions/plan.ts, visiblePlan).
    planClosedId: text(),

    // Rail sort key: "when did anything last happen here", human OR agent.
    //
    // Deliberately separate from `last_outcome_event_at`, which the two used
    // to share. That column feeds the *unread* derivation, so it can only
    // ever move on agent output — your own typing must not mark a chat
    // unread. Sorting wants the opposite: the widest possible definition of
    // activity. One column could not serve both, and the narrow definition
    // won, which left roughly 94% of a session's traffic (tool calls,
    // thinking, your own sends, terminal work) invisible to the rail order.
    //
    // Which reasons bump this is policy, not schema — see
    // `src/lib/sessions/activity.ts`. Never written directly: go through
    // `bumpSessionActivity` so the format stays ISO and monotonic.
    //
    // Nullable for the migration (retrofitting NOT NULL onto a populated
    // table is not cleanly autogeneratable), but `createChatSession` always
    // seeds it and the migration backfills every existing row, so a NULL
    // here means "row predates the backfill" and readers fall back to
    // `started_at`.
    lastActivityAt: text(),

    // CLI-backed tracking; null for in-app sessions. Provider type is stored
    // alongside the provider-owned id because those ids are only unique
    // within one harness. Historical imports use externalSessionImports
    // instead of these live-session binding fields.
    externalProviderType: text(),
    externalSessionId: text(),
    externalTranscriptPath: text(),
    externalSyncOffset: integer(),
    externalSyncLastEventId: text(),
    externalHistoryCheckpoint: text({ mode: 'json' }).$type<{ kind: string; value: unknown }>(),

    // While the chat waits out a provider usage limit (docs/send-later.md):
    // the failure, its reset (null when the provider didn't say), the
    // limit's name and how many limit stops in a row. Null otherwise. Set and
    // cleared as turns end (`src/lib/sessions/chat-limit.ts`).
    limitState: text({ mode: 'json' }).$type<ChatLimitState>(),

    // How tool permission requests are handled for this session. App-native
    // vocabulary (see src/lib/permissions/modes.ts); each harness adapter
    // translates it in src/lib/executor/permission-map.ts:
    //   auto_all   — auto-allow everything, no prompts (the default)
    //   auto_edits — auto-allow workspace edits, prompt for shell/network/other
    //   ask        — prompt before every mutating tool
    //   plan       — read-only, propose a plan, no changes
    // The default lives in the query layer (createChatSession /
    // createExecutionWithChat set DEFAULT_PERMISSION_MODE); no DB default, so
    // a writer that forgets the field fails loudly. AskUserQuestion always
    // surfaces regardless.
    permissionMode: text({
      enum: PERMISSION_MODES,
    }).notNull(),

    // Explicit per-session model + effort. These stay nullable in the schema
    // for legacy rows, while creation and dispatch normalize them before the
    // provider boundary. Agentex maps the concrete values onto each provider's
    // native session protocol. Changing either recycles the cached session.
    //
    // Effort enum values are literal provider tokens, not display strings.
    // `persistent` is a chat's alone: no default, schedule or review has it
    // (docs/persistent-mode.md).
    model: text(),
    modelVariant: text(),
    effort: text({ enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'] }),
    // The level the chat had when `/goal` turned Persistent on, to go back to
    // when that work ends (docs/goals.md). Null when the person chose the level.
    effortBeforeGoal: text({ enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'] }),
    // Provider-native speed id. NULL preserves a legacy chat's native setting.
    serviceTier: text(),
    // Claude Code's Ultracode, a switch on top of whatever effort is set
    // (src/lib/harness/ultracode.ts). NULL is off, as is every other harness.
    ultracode: integer({ mode: 'boolean' }),
    // Which personal apps' tools this chat's model sees (docs/personal-apps.md "Loading app
    // tools"): the person's switch per app, and the apps loaded so far while automatic. NULL is
    // every app automatic and none loaded.
    appTools: text({ mode: 'json' }).$type<ChatAppTools>(),

    // When entering plan mode we stash the prior permission_mode here so
    // ExitPlanMode can revert. Cleared when a non-plan mode is set directly.
    prePlanMode: text({
      enum: PERMISSION_MODES,
    }),

    // Where this chat was forked from (docs/forking-chats.md): whose messages
    // it starts with and which harness conversation to copy. Set when it's
    // made. It changes only when the person changes one of those messages, or
    // one of them moves to an earlier version. Null for every other chat.
    forkedFrom: text({ mode: 'json' }).$type<ForkedFrom>(),

    // The person changed one of this chat's messages, and where its
    // conversation goes on from since. Null for a chat where nobody has.
    rewoundTo: text({ mode: 'json' }).$type<RewoundTo>(),

    // Manual chat-tab order within an execution. Fractional index string
    // (same scheme as `tasks.sort_key`) so a tab can be dragged between two
    // neighbors without renumbering the rest. Nullable: unset tabs fall
    // back to `startedAt` (creation) order, and the first drag backfills
    // keys for the visible set. Only meaningful for execution chats.
    tabSortKey: text(),

    startedAt: text()
      .notNull()
      .default(sql`(datetime('now'))`),
    archivedAt: text(),
  },
  (table) => [
    uniqueIndex('chat_sessions_external_provider_session_uq')
      .on(table.externalProviderType, table.externalSessionId)
      .where(sql`${table.externalProviderType} IS NOT NULL AND ${table.externalSessionId} IS NOT NULL`),
    index('idx_chat_sessions_workspace_status').on(
      table.workspaceId,
      table.status,
      table.lastActivityAt,
    ),
    index('idx_chat_sessions_type_status').on(table.type, table.status),
    // Primary-chat lookup + per-execution rollups: "most-recently-active
    // non-archived chat for execution E" (docs/executions-spec.md §4).
    // Keyed on `last_activity_at` because that is what the lookup orders
    // by — "most recently active" means any activity, not just output.
    index('idx_chat_sessions_execution_status_activity').on(
      table.executionId,
      table.status,
      table.lastActivityAt,
    ),
  ],
);

// ─── External Session Imports ───────────────────────────────
// Provider-qualified provenance and synchronization state for immutable
// imported chats. File providers use offsets and fingerprints. Service
// providers use opaque checkpoints.

export const externalSessionImports = sqliteTable(
  'external_session_imports',
  {
    id: text().primaryKey(),
    ...timestamps,
    chatSessionId: text()
      .notNull()
      .unique()
      .references(() => chatSessions.id, { onDelete: 'cascade' }),
    providerType: text().notNull(),
    externalSessionId: text().notNull(),
    // The device whose native files these are (docs/homes-build.md, P2.9).
    // Null: the home's own. A session's identity is (device, provider, id).
    deviceId: text().references((): AnySQLiteColumn => devices.id),
    sourceKind: text({ enum: ['file', 'service'] }).notNull(),
    sourcePath: text(),
    sourceSize: integer(),
    sourceModifiedAtNs: text(),
    sourceContentSha256: text(),
    sourceUpdatedAt: text(),
    syncOffset: integer().notNull().default(0),
    syncLastEventId: text(),
    historyCheckpoint: text({ mode: 'json' }).$type<{ kind: string; value: unknown }>(),
    status: text({
      enum: ['importing', 'current', 'changed', 'missing', 'error'],
    }).notNull(),
    lastScannedAt: text(),
    lastSyncedAt: text(),
    lastError: text(),
  },
  (table) => [
    // One import per native session: per provider on the home's own
    // device, and per device and provider on a connected one. Two partial
    // indexes, since SQLite treats every NULL as distinct.
    uniqueIndex('external_session_imports_source_uq')
      .on(table.providerType, table.externalSessionId)
      .where(sql`${table.deviceId} IS NULL`),
    uniqueIndex('external_session_imports_remote_source_uq')
      .on(table.deviceId, table.providerType, table.externalSessionId)
      .where(sql`${table.deviceId} IS NOT NULL`),
    index('external_session_imports_status_idx').on(table.status),
  ],
);

// ─── Chat Events ─────────────────────────────────────────────
// One row per atomic thing that happened in a chat. Source enum
// distinguishes user/agent/thinking/tool_call/tool_result/system/result/etc.
// External_event_id makes idempotent upsert possible across retries.

/**
 * The chat_events rows that carry a background task's lifecycle, as
 * `parseStreamEvent` writes them: terminal records as `background_task`,
 * active ones as `system` rows whose content is `background_task`
 * (agentex 0.0.33+) or the legacy Claude subtype (`task_*`, agentex 0.0.32
 * and earlier). Literal SQL on purpose: SQLite only uses the partial index
 * `idx_chat_events_background_task` when a query repeats this exact
 * expression, so `listBackgroundTaskEvents` filters with it too.
 */
export const isBackgroundTaskEvent = (t: { source: AnySQLiteColumn; content: AnySQLiteColumn }) =>
  sql`(${t.source} = 'background_task' OR (${t.source} = 'system' AND ${t.content} IN ('background_task', 'task_started', 'task_progress', 'task_updated', 'task_notification')))`;

/**
 * A stored plan: the agent's to-do list (lib/executions/plan.ts). The plan box
 * reads a chat's plans through `idx_chat_events_plan`, which holds only these
 * rows. Literal SQL, like `isBackgroundTaskEvent`, so the index applies.
 */
export const isPlanEvent = (t: { source: AnySQLiteColumn; content: AnySQLiteColumn }) =>
  sql`(${t.source} = 'system' AND ${t.content} = 'plan')`;

/**
 * A chat paused on a sign-in. The "sessions paused for login" check finds its
 * candidates through `idx_chat_events_auth_required`, which holds only these
 * rows. Literal SQL, like `isBackgroundTaskEvent`, so the index applies.
 */
export const isAuthRequiredEvent = (t: { source: AnySQLiteColumn }) => sql`${t.source} = 'auth_required'`;

/**
 * An agent's request to connect an account, or the answer to it. A chat's
 * cards are read back through `idx_chat_events_connection_card`.
 */
export const isConnectionCardEvent = (t: { source: AnySQLiteColumn }) =>
  sql`${t.source} IN ('connection_request', 'connection_response')`;

/** Human sends only. The recall reader repeats this literal partial-index predicate. */
export const isRecallMessage = (t: { role: AnySQLiteColumn; source: AnySQLiteColumn; senderSessionId: AnySQLiteColumn }) =>
  sql`(${t.role} = 'user' AND ${t.source} = 'user' AND ${t.senderSessionId} IS NULL)`;

/** Messages that can share artifacts. Literal predicate shared with the paged reader. */
export const isArtifactMessage = (t: { source: AnySQLiteColumn; attachments: AnySQLiteColumn }) =>
  sql`(${t.source} = 'agent' OR ${t.attachments} <> '[]')`;

/** Durable content of an email_draft chat event. Edits use compare-and-swap on content. */
export interface StoredEmailDraft {
  version: 1;
  revision: number;
  status: 'draft' | 'sending' | 'sent' | 'uncertain' | 'discarded';
  connectionId: string | null;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  error: string | null;
  sentAt: string | null;
  fromLabel: string | null;
  messageId: string | null;
}

export const chatEvents = sqliteTable(
  'chat_events',
  {
    id: text().primaryKey(),
    ...timestamps,
    sessionId: text()
      .notNull()
      .references(() => chatSessions.id, { onDelete: 'cascade' }),
    // The chat that sent this message into the session, when another chat did
    // (an agent's main chat or the app's main chat steering an execution via
    // `message_agent`). Null for messages the user typed and for
    // everything the harness emits. A soft reference on purpose: drizzle-kit
    // drops ON DELETE clauses from ADD COLUMN, so a real FK would give
    // existing databases a stricter constraint than fresh ones. Readers treat
    // an id that no longer resolves as "a deleted chat".
    senderSessionId: text(),
    role: text().notNull(),
    source: text().notNull(),
    content: text(),
    toolName: text(),
    toolInput: text({ mode: 'json' }),
    toolIsError: integer({ mode: 'boolean' }),
    toolExitCode: integer(),
    raw: text({ mode: 'json' }),
    externalEventId: text(),
    externalMessageId: text(),
    externalTurnId: text(),
    externalToolCallId: text(),
    externalParentToolCallId: text(),
    sourcePartIndex: integer().notNull().default(0),
    // A cumulative provider part's revision (docs/homes-build.md, P2.3): a
    // replacement applies only with a higher one, so a late replay can't
    // overwrite newer text. Null for everything else.
    partRevision: integer(),
    // Files dropped/pasted/uploaded with this message. Same shape as
    // entity attachments (tasks/notes/areas) — references files in
    // <brain>/attachments/<file_name>. Marker tokens in `content`
    // (`[[file:<file_name>]]`) point at entries here so the chip's
    // position in the message is preserved on render.
    attachments: text({ mode: 'json' }).$type<StoredAttachment[]>().default([]),
    // In a team's shared chat (docs/homes-spec.md §9.9): the member who wrote
    // this message. Null everywhere else, and never filled in for older rows.
    // Not a foreign key, for the same reason as `senderSessionId`.
    authorMemberId: text(),
    // An agent message's place in its turn, as the harness reports it:
    // `commentary` is a progress note written mid-turn (Codex commentary,
    // Claude's progress updates), shown in the chat but never the turn's
    // answer; `final_answer` is Codex's answer. Null for everything else and
    // for rows stored before it was recorded. See isProgressNote.
    phase: text({ enum: ['commentary', 'final_answer'] }),
  },
  (table) => [
    // Idempotent upsert key for CLI-backed events. Claude (JSONL uuid) and
    // Codex v2 (globally-unique item.id) both supply distinct external_event_id
    // values per row, so turn_id isn't needed for uniqueness here.
    uniqueIndex('chat_events_external_uq')
      .on(table.sessionId, table.externalEventId, table.sourcePartIndex)
      .where(sql`${table.externalEventId} IS NOT NULL`),
    index('idx_chat_events_session_created').on(table.sessionId, table.createdAt),
    index('idx_chat_events_recall')
      .on(table.sessionId, table.authorMemberId, table.createdAt, table.id)
      .where(isRecallMessage(table)),
    // SQLite appends rowid to this index, so insertion-order team cursors
    // seek and page without sorting every event in a long chat.
    index('idx_chat_events_session_cursor').on(table.sessionId),
    index('idx_chat_events_artifact_message')
      .on(table.sessionId, table.createdAt, table.id)
      .where(isArtifactMessage(table)),
    index('idx_chat_events_tool_call_id').on(table.externalToolCallId),
    // The rare events that carry files, covering `attachments`, so the
    // attachment sweep (`collectReferencedFileNames`) reads those rows only.
    // The column sits after `raw`, so a table scan reads every event in full:
    // 7.6s on a 9 GB home, every 15 minutes, on the server's only thread.
    index('idx_chat_events_attachments')
      .on(table.attachments)
      .where(sql`${table.attachments} <> '[]'`),
    // A session's background-task lifecycle rows, for
    // `listBackgroundTaskEvents`. Without it the lookup parsed `raw` on every
    // event of the session (14s cold on a 250k-event codex chat).
    index('idx_chat_events_background_task')
      .on(table.sessionId)
      .where(isBackgroundTaskEvent(table)),
    // A chat's plans, for the plan box. The latest can sit far behind the
    // loaded page once subagents stream their steps, and without this the
    // lookup walked every event of the chat.
    index('idx_chat_events_plan')
      .on(table.sessionId)
      .where(isPlanEvent(table)),
    // The few chats ever paused on a sign-in, so the paused-sessions poll
    // (every 30s) checks those instead of probing every active chat.
    index('idx_chat_events_auth_required')
      .on(table.sessionId)
      .where(isAuthRequiredEvent(table)),
    // A chat's connection cards, so reading them doesn't walk the whole chat
    // (0.3 to 0.4s on a long one).
    index('idx_chat_events_connection_card')
      .on(table.sessionId)
      .where(isConnectionCardEvent(table)),
  ],
);

// ─── Queued messages ──────────────────────────────────────────
// A message the person queued while their chat was working
// (docs/message-queue.md). It isn't part of the conversation yet: the home
// sends it as the chat's next message once a turn finishes normally, or at
// once when the person picks Send now. Its id becomes the sent message's
// `chat_events` id. Ordered by id (UUIDv7, minted when it was queued).
export const queuedMessages = sqliteTable(
  'queued_messages',
  {
    id: text().primaryKey(),
    ...timestamps,
    chatSessionId: text().notNull().references((): AnySQLiteColumn => chatSessions.id, { onDelete: 'cascade' }),
    // Marker content, as a sent message stores it (`[[file:…]]`, `[[task:…]]`).
    content: text().notNull(),
    attachments: text({ mode: 'json' }).$type<StoredAttachment[]>().notNull().default([]),
    // The composer's document, so Edit puts the message back with its chips.
    draft: text({ mode: 'json' }).$type<Record<string, unknown>>(),
    // App context frozen when it was queued, sent with it as the message's `raw`.
    appContext: text({ mode: 'json' }).$type<unknown[]>(),
    // The key it was queued with, for the command a connected device gets.
    apiKeyId: text(),
    // When the home sends it (docs/send-later.md). Null for a message queued
    // behind the current turn.
    sendAt: text(),
    // The usage-limit failure this message waits out, so the next limit can
    // move it and a finished turn can free it. A plain id: the chat's
    // deletion removes both.
    limitEventId: text(),
    // Ri wrote it: the limit's "Continue where you left off.", not the
    // person. The creator always sets it. Null only on rows from before.
    automatic: integer({ mode: 'boolean' }),
  },
  (table) => [
    index('idx_queued_messages_chat').on(table.chatSessionId, table.id),
    index('idx_queued_messages_send_at').on(table.sendAt),
  ],
);

// ─── Connected app results ────────────────────────────────────
// A model's tool result that renders as an app view (docs/connected-mcp-apps.md),
// kept so the view reopens for as long as its chat exists. Its transcript event
// (`mcp_tool_result`) carries only this row's id, so transcript pages never read it.
// No interface is stored: the view reads its `ui://` resource from the app's server
// each time it opens, and its title and display come from the server's current tools.
export const mcpToolResults = sqliteTable(
  'mcp_tool_results',
  {
    id: text().primaryKey(),
    ...timestamps,
    chatSessionId: text()
      .notNull()
      .references(() => chatSessions.id, { onDelete: 'cascade' }),
    // The connection the result came from. `sourceRef` names the account, which a
    // connection can change: a view acts only on the account its result came from.
    serverId: text().notNull(),
    connectionId: text().notNull(),
    sourceRef: text().notNull(),
    tool: text().notNull(),
    resourceUri: text().notNull(),
    // The view receives the tool's input when it opens, and some draw from it.
    input: text({ mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    // The tool's output, the view's `_meta` included.
    result: text({ mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  },
  (table) => [index('idx_mcp_tool_results_chat_session').on(table.chatSessionId)],
);

// ─── Entity Versions ──────────────────────────────────────────
// Append-only snapshot history for notes and tasks. Powers the
// in-document chat's "see what changed" diff + one-tap undo: every
// sanctioned mutation through queries.ts (create/update) appends one
// immutable point-in-time snapshot here.
//
// Simpler than the deck version chain — there's no supersededAt cursor.
// Versions are ordered by createdAt; the "current" state is always the
// live tasks/notes row. A revert is just another update (and thus another
// version), so history stays linear and auditable, and undo is itself
// undoable. Polymorphic by (entityType, entityId) with no FK on entityId
// so a version survives a hard delete of its entity.

export const entityVersions = sqliteTable(
  'entity_versions',
  {
    id: text().primaryKey(),
    ...timestamps,
    entityType: text({ enum: ['task', 'note'] }).notNull(),
    entityId: text().notNull(),

    // Full point-in-time snapshot of the entity's user-meaningful, mutable
    // fields as of this version — enough to render a diff against the
    // adjacent version and to restore the entity on revert. Task-only fields
    // are absent for notes. See `EntityVersionSnapshot`.
    snapshot: text({ mode: 'json' }).$type<EntityVersionSnapshot>().notNull(),

    // Who authored the change that produced this snapshot.
    //   human  — a person edited via the UI / trusted local CLI
    //   ai     — an agent edited (document chat / coordinator via MCP)
    //   system — a revert or other automated process
    source: text({ enum: ['human', 'ai', 'system'] }).notNull(),

    // In a team space, the member who made the change, or whose agent did
    // (`source` says which). "Trey changed this" or "Trey's agent changed
    // this" (docs/homes-spec.md §9.1). No delete rule: deleting a member who
    // has history is refused, so who did what is never quietly erased.
    actorMemberId: text().references((): AnySQLiteColumn => members.id),

    // The chat session whose turn produced this version, when known (the
    // in-document `type='content'` session). Lets the transcript link a
    // tool-call event to its diff. SET NULL if the session is later deleted —
    // the version (and its undo) outlive the conversation.
    actorSessionId: text().references((): AnySQLiteColumn => chatSessions.id, {
      onDelete: 'set null',
    }),

    // Short human label for the change ("Rewrote the body", "Reverted to an
    // earlier version"). Optional — the diff is the source of truth.
    summary: text(),

    // Provenance for `source='system'` reverts: the version whose snapshot
    // this row restored. Not load-bearing.
    revertedFromVersionId: text(),
  },
  (table) => [
    // Hot path: "history for entity E, newest first".
    index('idx_entity_versions_entity').on(table.entityType, table.entityId, table.createdAt),
    index('idx_entity_versions_actor_session').on(table.actorSessionId),
  ],
);

/**
 * Point-in-time snapshot of a note/task stored on `entity_versions.snapshot`.
 * Captures the user-meaningful, mutable fields — what a human would want to
 * diff and restore. `body`/`title` apply to both; the rest are task-only and
 * undefined for notes. `url` is note-only.
 */
export interface EntityVersionSnapshot {
  title: string | null;
  body: string;
  // Tasks and notes. Recorded since 2026-09-22 (agents set areas unattended,
  // and an area change must be undoable). Absent on older snapshots, which
  // means "not recorded", never "no area": diff and revert skip it then.
  areaId?: string | null;
  // Task-only.
  description?: string | null;
  status?: string;
  energy?: string | null;
  effort?: string | null;
  hardDeadline?: string | null;
  resurfaceAfter?: string | null;
  recurrence?: string | null;
  blockedOn?: string | null;
  outcome?: string | null;
  userContext?: string | null;
  // Task-only, in a team space: who it's assigned to. Absent when nobody is.
  assigneeMemberId?: string | null;
  // Note-only.
  url?: string | null;
  // Note-only, recorded since kinds (docs/homes-spec.md §9.7). Absent on
  // older snapshots, which restore leaves alone rather than guessing.
  kind?: 'note' | 'decision';
}

// ─── Notes ────────────────────────────────────────────────────

/**
 * What a note is (docs/homes-spec.md §9.7): an ordinary note, or a decision,
 * a note saying what was decided and why. Stored nullable without a default,
 * so adding it rebuilt nothing: a note written before kinds existed has
 * none, which reads as `note`. Creators always write one.
 */
export const NOTE_KINDS = ['note', 'decision'] as const;

export const notes = sqliteTable(
  'notes',
  {
    id: text().primaryKey(),
    ...timestamps,
    areaId: text().references(() => areas.id),
    taskId: text().references(() => tasks.id),
    // Canonical workspace this note pertains to. Same role as
    // `tasks.workspace_id` — distinct from `area_id` and auto-populated
    // when the note is created from inside an execution session.
    workspaceId: text().references(() => workspaces.id, { onDelete: 'set null' }),
    title: text(),
    body: text().notNull(),
    url: text(),
    attachments: text({ mode: 'json' }).$type<StoredAttachment[]>().default([]),
    foldedHeadings: text({ mode: 'json' }).$type<string[]>().default([]),
    status: text({ enum: ['active', 'archived'] }).notNull(),
    contextTags: text({ mode: 'json' }).$type<string[]>().default([]),
    lastViewedAt: text(),
    kind: text({ enum: NOTE_KINDS }),
    // Counts changes to `body`, as on tasks.
    bodyRevision: integer().notNull().default(0),
    // A shared note this person saved in My Ri (docs/homes-spec.md §9.3,
    // P7.4): a reference, never a second editable copy. Its body caches the
    // team's, and edits go to the team. Null for a personal note.
    sourceTeamId: text().references((): AnySQLiteColumn => teamConnections.id),
    sourceNoteId: text(),
    sourceState: text({ enum: SHARED_SOURCE_STATES }),
    source: text({ mode: 'json' }).$type<SharedNoteSource>(),
  },
  (table) => [
    uniqueIndex('uniq_notes_source').on(table.sourceTeamId, table.sourceNoteId).where(sql`${table.sourceTeamId} IS NOT NULL`),
    index('idx_notes_area_id').on(table.areaId),
    index('idx_notes_task_id').on(table.taskId),
    index('idx_notes_workspace_id').on(table.workspaceId),
    index('idx_notes_status').on(table.status),
    // Listing decisions: the kind and the status filter in one index.
    index('idx_notes_kind_status').on(table.kind, table.status),
  ],
);

// ─── Entity Links ────────────────────────────────────────────
// Derived, content-authored links between notes/tasks. One row per
// directed edge (source's body contains a `[[target]]` marker). A
// PROJECTION of body text, never authored by hand: reconciled
// in-transaction on app writes and healed for external writes via
// revision-checked read-repair. See docs/entity-links-spec.md §5–6.
//
// Invariant: a row (S→T) exists iff S's current link-bearing text has a
// resolvable marker to T. Target existence is irrelevant — a row may
// point at a deleted target (an unresolved link). Read by target →
// backlinks; by source → outgoing links (and the delete/rebuild key).
//
// Typed keys, not id-only: uuidv7 makes collisions astronomically
// unlikely, but raw SQL is a supported capability, so we match on the
// real identity (type, id) rather than assume ids are globally unique
// across tasks/notes. Polymorphic association → no FK; cleanup is by
// the AFTER DELETE trigger (src/lib/db/index.ts) plus code.
//
// Distinct from `chat_refs` (a chat-session context/pin mechanism);
// they share only the `[[kind:id]]` grammar (parse-markers.ts).

export const entityLinks = sqliteTable(
  'entity_links',
  {
    id: text().primaryKey(),
    ...timestamps,
    sourceType: text({ enum: ['task', 'note'] }).notNull(),
    sourceId: text().notNull(),
    targetType: text({ enum: ['task', 'note'] }).notNull(),
    targetId: text().notNull(),
  },
  (table) => [
    index('idx_entity_links_target').on(table.targetType, table.targetId),
    index('idx_entity_links_source').on(table.sourceType, table.sourceId),
    uniqueIndex('entity_links_edge_uq').on(
      table.sourceType,
      table.sourceId,
      table.targetType,
      table.targetId,
    ),
  ],
);

// ─── Entity Projection State ──────────────────────────────────
// One coalescing row per source entity, keyed naturally. Pure-SQL
// triggers on tasks/notes (src/lib/db/index.ts EXTRA_SQL) bump
// `source_revision` whenever link-bearing text changes, so raw SQL is
// caught too. Reconciliation advances `links_projected_revision`;
// pending == source_revision > links_projected_revision. Links-only:
// the markdown mirror is NOT tracked here. See docs/entity-links-spec.md.
//
// Composite PK (no surrogate id): pure-SQL triggers write this table,
// so we avoid an id they would have to mint. House-style exception,
// justified by the trigger-authored path. `updated_at` is set
// explicitly by the triggers (its Drizzle `$onUpdate` never fires for
// raw-SQL/trigger writes), and is not used for staleness — the integer
// `source_revision` is, because every writer bumps it.

export const entityProjectionState = sqliteTable(
  'entity_projection_state',
  {
    sourceType: text({ enum: ['task', 'note'] }).notNull(),
    sourceId: text().notNull(),
    ...timestamps,
    sourceRevision: integer().notNull().default(0),
    linksProjectedRevision: integer().notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.sourceType, table.sourceId] }),
  ],
);

/** Immutable transport snapshot. Transcript events remain the visible history. */
export interface AgentCoordinationPayload {
  version: 1;
  content: string;
  prompt: string;
  attachments: Attachment[];
  requestKey?: string;
  relatedRequestId?: string;
  originalRequest?: string;
  directions?: string;
  humanDirected?: boolean;
  /** Saved app decision, supplied only beside a later human message. */
  contextOnly?: boolean;
  /** A heartbeat check-in's note for the main agent: it gets its own turn, and the reply is pushed. */
  checkIn?: { runId: string; at: string };
  /** Word from a pull request watch (docs/pull-request-watch.md). It goes to the agent right away or not at all. */
  pullWatch?: { watchId: string };
  /** A review this chat asked for, come back (`noteReviewOnChat`). `content` is what it found. */
  review?: ReturnedReview;
  launch?: { workspaceId: string; executionId?: string; provider?: HarnessId; model?: string; modelVariant?: string | null; effort?: typeof chatSessions.$inferSelect.effort; serviceTier?: string | null; ultracode?: boolean; permissionMode?: (typeof PERMISSION_MODES)[number]; taskId?: string; deviceId?: string; label?: string };
}

/** Questions and assignments whose outcomes are owed. */
export const agentCoordinationRequests = sqliteTable('agent_coordination_requests', {
  id: text().primaryKey(),
  ...timestamps,
  sourceSessionId: text().references(() => chatSessions.id, { onDelete: 'set null' }),
  sourceAddress: text().notNull(),
  targetAddress: text().notNull(),
  targetSessionId: text().references(() => chatSessions.id, { onDelete: 'set null' }),
  requestKey: text().notNull(),
  parentRequestId: text().references((): AnySQLiteColumn => agentCoordinationRequests.id, { onDelete: 'restrict' }),
  kind: text({ enum: ['question', 'delegation'] }).notNull(),
  options: text({ mode: 'json' }).$type<NonNullable<AgentCoordinationPayload['launch']>>(),
  status: text({ enum: ['queued', 'working', 'waiting', 'completed', 'failed', 'cancelled'] }).notNull(),
  runId: text().references((): AnySQLiteColumn => runs.id, { onDelete: 'restrict' }),
  responseEventId: text(),
}, table => [
  uniqueIndex('uniq_agent_coordination_requests_key').on(table.sourceSessionId, table.requestKey),
  index('idx_agent_coordination_requests_target').on(table.targetSessionId, table.status),
  index('idx_agent_coordination_requests_source').on(table.sourceSessionId, table.status),
  index('idx_agent_coordination_requests_status').on(table.status, table.id),
  index('idx_agent_coordination_requests_run').on(table.runId),
  index('idx_agent_coordination_requests_parent').on(table.parentRequestId, table.status),
]);

/** One send in either direction, with optional owed work. */
export const agentCoordinationDeliveries = sqliteTable('agent_coordination_deliveries', {
  id: text().primaryKey(),
  ...timestamps,
  requestId: text().references(() => agentCoordinationRequests.id, { onDelete: 'restrict' }),
  kind: text({ enum: ['message', 'request', 'answer', 'blocked', 'failed', 'cancelled'] }).notNull(),
  senderKind: text({ enum: ['agent', 'human', 'system'] }).notNull(),
  sourceSessionId: text().references(() => chatSessions.id, { onDelete: 'set null' }),
  sourceRunId: text().references(() => runs.id, { onDelete: 'set null' }),
  targetAddress: text().notNull(),
  targetSessionId: text().references(() => chatSessions.id, { onDelete: 'set null' }),
  eventId: text().notNull(),
  sourceEventId: text(),
  payload: text({ mode: 'json' }).$type<AgentCoordinationPayload>().notNull(),
  status: text({ enum: ['awaiting_approval', 'queued', 'delivered', 'accepted', 'denied', 'failed', 'cancelled'] }).notNull(),
  acceptedByRunId: text().references(() => runs.id, { onDelete: 'set null' }),
  continuationRunId: text().references(() => runs.id, { onDelete: 'restrict' }),
  attempts: integer().notNull().default(0),
  nextAttemptAt: text(),
  error: text(),
}, table => [
  index('idx_agent_coordination_deliveries_pending').on(table.status, table.nextAttemptAt),
  index('idx_agent_coordination_deliveries_target').on(table.targetSessionId, table.status, table.id),
  index('idx_agent_coordination_deliveries_request').on(table.requestId),
  index('idx_agent_coordination_deliveries_source').on(table.sourceSessionId, table.createdAt),
  index('idx_agent_coordination_deliveries_source_event').on(table.sourceEventId),
  uniqueIndex('uniq_agent_coordination_deliveries_event').on(table.eventId),
  index('idx_agent_coordination_deliveries_source_run').on(table.sourceRunId),
  index('idx_agent_coordination_deliveries_accepted_run').on(table.acceptedByRunId),
  index('idx_agent_coordination_deliveries_continuation').on(table.continuationRunId),
  uniqueIndex('uniq_agent_coordination_initial').on(table.requestId).where(sql`kind = 'request'`),
  uniqueIndex('uniq_agent_coordination_terminal').on(table.requestId).where(sql`kind IN ('answer', 'failed', 'cancelled')`),
]);

// ─── External conversations ───────────────────────────────────

/** A named external agent identity with a fixed Ri destination. Secrets stay in .config. */
export const conversationConnections = sqliteTable('conversation_connections', {
  id: text().primaryKey(), ...timestamps,
  provider: text({ enum: ['slack', 'buzz'] }).notNull(),
  name: text().notNull(),
  workspaceId: text().references(() => workspaces.id, { onDelete: 'restrict' }),
  enabled: integer({ mode: 'boolean' }).notNull(),
  externalWorkspaceId: text().notNull(),
  externalAgentId: text().notNull(),
  channels: text({ mode: 'json' }).$type<string[]>().notNull(),
  error: text(),
}, t => [uniqueIndex('uniq_conversation_identity').on(t.provider, t.externalWorkspaceId, t.externalAgentId)]);

/** A self-linked external user, bound to the sign-in that authorized it. */
export const conversationIdentities = sqliteTable('conversation_identities', {
  id: text().primaryKey(), ...timestamps,
  connectionId: text().notNull().references(() => conversationConnections.id, { onDelete: 'cascade' }),
  apiKeyId: text().notNull().references(() => apiKeys.id, { onDelete: 'cascade' }),
  memberId: text().references(() => members.id, { onDelete: 'cascade' }),
  externalUserId: text(),
  codeHash: text(),
  expiresAt: text(),
}, t => [uniqueIndex('uniq_conversation_user').on(t.connectionId, t.externalUserId), uniqueIndex('uniq_conversation_code').on(t.codeHash)]);

export const conversationThreads = sqliteTable('conversation_threads', {
  id: text().primaryKey(), ...timestamps,
  connectionId: text().notNull().references(() => conversationConnections.id, { onDelete: 'cascade' }),
  channelId: text().notNull(),
  threadId: text().notNull(),
  sessionId: text().references(() => chatSessions.id, { onDelete: 'set null' }),
  lastRunId: text(),
  responseEventId: text(),
}, t => [uniqueIndex('uniq_conversation_thread').on(t.connectionId, t.channelId, t.threadId), uniqueIndex('uniq_conversation_session').on(t.sessionId), index('idx_conversation_thread_connection').on(t.connectionId)]);

export const conversationInputs = sqliteTable('conversation_inputs', {
  id: text().primaryKey(), ...timestamps,
  threadId: text().notNull().references(() => conversationThreads.id, { onDelete: 'cascade' }),
  identityId: text().notNull().references(() => conversationIdentities.id, { onDelete: 'cascade' }),
  externalEventId: text().notNull(),
  content: text().notNull(),
  kind: text({ enum: ['message', 'stop'] }).notNull(),
  status: text({ enum: ['queued', 'accepted', 'failed'] }).notNull(),
  eventId: text().notNull(),
  error: text(),
}, t => [uniqueIndex('uniq_conversation_input').on(t.threadId, t.externalEventId), uniqueIndex('uniq_conversation_input_event').on(t.eventId), index('idx_conversation_input_queue').on(t.status, t.createdAt)]);

export const conversationOutputs = sqliteTable('conversation_outputs', {
  id: text().primaryKey(), ...timestamps,
  threadId: text().notNull().references(() => conversationThreads.id, { onDelete: 'cascade' }),
  key: text().notNull(),
  content: text().notNull(),
  kind: text({ enum: ['reply', 'question', 'error', 'human'] }).notNull(),
  status: text({ enum: ['pending', 'sent', 'failed'] }).notNull(),
  part: integer().notNull().default(0),
  attempts: integer().notNull().default(0),
  nextAttemptAt: text(),
  error: text(),
}, t => [uniqueIndex('uniq_conversation_output').on(t.threadId, t.key), index('idx_conversation_output_queue').on(t.status, t.nextAttemptAt)]);

// ─── Chat Refs ────────────────────────────────────────────────
// M:N references from chat sessions (and individual events) to other
// entities. Two layers in one table:
//
//   - Session-level pin: `event_id IS NULL`. The entity stays in the
//     session's ambient context for every turn ("📎 pinned" strip).
//   - Per-message mention: `event_id` is set. The entity was named
//     inline in that message (`[[task:<id>]]`/`[[note:<id>]]` marker
//     in `chat_events.content`). The marker is the render token —
//     this row is the relational link so reverse queries ("which
//     messages reference task X?") work without a JSON scan.
//
// `entity_type` discriminates the target. `entity_id` is the target
// row id (or `Attachment.file_name` when `entity_type='file'`, since
// files have no row of their own — they live as JSON attachments on
// their owning entity).
//
// `hydrate` controls whether the coordinator inlines the entity's
// body into the agent's turn. Default on for inline mentions; off
// is the escape hatch for "pinned for the human, not the agent".

export const chatRefs = sqliteTable(
  'chat_refs',
  {
    id: text().primaryKey(),
    ...timestamps,
    sessionId: text()
      .notNull()
      .references(() => chatSessions.id, { onDelete: 'cascade' }),
    eventId: text().references(() => chatEvents.id, { onDelete: 'cascade' }),
    // 'scratchpad' is a session-local reference. By convention `entity_id`
    // stores the owning `session_id` so reverse-lookup semantics stay
    // consistent with the other types.
    entityType: text({ enum: ['task', 'note', 'area', 'file', 'scratchpad'] }).notNull(),
    entityId: text().notNull(),
    position: integer().notNull().default(0),
    hydrate: integer({ mode: 'boolean' }).notNull(),
    createdBy: text({ enum: ['user', 'agent'] }).notNull(),
  },
  (table) => [
    // Forward: list session pins (event_id IS NULL) or mentions for an event.
    index('idx_chat_refs_session_event').on(table.sessionId, table.eventId),
    // Reverse: where is this entity referenced?
    index('idx_chat_refs_entity').on(table.entityType, table.entityId),
    // One pin per (session, entity). Per-message mentions can repeat freely.
    uniqueIndex('chat_refs_session_pin_uq')
      .on(table.sessionId, table.entityType, table.entityId)
      .where(sql`${table.eventId} IS NULL`),
  ],
);

// ─── Triggers ────────────────────────────────────────────────
// A trigger is "fire under these conditions." User-editable. The 60s
// scheduler tick (src/lib/scheduler/runner.ts) reads `nextRunAt <= now`,
// advances it first (at-most-once), then dispatches a run. Cost,
// transcripts, and outcome live on `runs` and `chatSessions`; this row
// just describes the trigger.
//
// Dispatch behavior is derived from `kind` + `targetKind` (no
// session_strategy enum) — see docs/executions-spec.md §6 and
// docs/async-agents-v1.md §4.3.

export const triggers = sqliteTable(
  'triggers',
  {
    id: text().primaryKey(),
    ...timestamps,
    userId: text().notNull().default('local'),
    name: text().notNull(),
    description: text(),
    enabled: integer({ mode: 'boolean' }).notNull(),

    // What runs and where. `harness` is the engine each fire runs on (the
    // trigger's provider). `create_trigger` sets it from the chosen provider,
    // or the user's default one.
    harness: text({ enum: HARNESS_VALUES }).notNull(),
    workspaceId: text().references(() => workspaces.id, { onDelete: 'cascade' }),
    targetKind: text({ enum: ['workspace', 'coordinator', 'session'] }).notNull(),
    // targetKind 'session': the existing chat every fire sends its prompt
    // into, instead of starting a chat. That chat keeps its own engine and
    // model, so `harness` mirrors it. A plain id, not a foreign key: every
    // fire looks the chat up, and one that is archived or gone pauses the
    // trigger, saying why (dispatch.ts `dispatchToChat`).
    targetSessionId: text(),

    // The thing to do when fired.
    prompt: text().notNull(),
    // V2 — stored but NOT honored at runtime today. The executor adapter
    // currently passes ALL discovered skills via `skillDirs` (see
    // resolveSkillDirsForSession in src/lib/executor/skills.ts), so the
    // agent's auto-loader already has full inventory and `skillHints`
    // would be redundant. The column lives so the create surface can
    // accept it without a migration once we add runtime use (e.g.
    // filtering skillDirs to only the listed names, or surfacing the
    // intent in the agent's prompt envelope).
    skillHints: text({ mode: 'json' }).$type<string[]>(),

    // Trigger kind. Exactly one of cron_expression / interval_seconds /
    // run_at / (webhook_public_id + webhook_secret_hash) is populated for
    // the matching kind. Validated in the Ri action layer (see
    // task #19 / src/lib/scheduler/cron.ts validateCronExpression).
    // 'manual' = no automatic firing; only the "Run now" button + the
    // `run_trigger` action invoke it. nextRunAt stays null forever for
    // manual rows so the tick query never picks them up. Lets a user
    // save a "scheduled task" without committing to a cadence — they
    // can fire it ad-hoc, or convert to a real trigger later by
    // editing the kind.
    kind: text({ enum: ['manual', 'at', 'every', 'cron', 'webhook'] }).notNull(),
    cronExpression: text(),
    intervalSeconds: integer(),
    runAt: text(),
    timezone: text(),

    // Optional "only fire during business hours" window. `HH:MM` strings
    // interpreted in `timezone`. Tick skips dispatch when current time in
    // tz is outside the window. Heartbeat (V2) will lean on this heavily.
    activeHoursStart: text(),
    activeHoursEnd: text(),

    // When a previous run for THIS trigger is still active.
    // skip_if_running        — record this fire as 'skipped', reason 'trigger_busy'
    // coalesce_if_active     — (default) append prompt to the active run's chat
    // allow_concurrent       — spawn a new run alongside the existing one
    // Distinct from the execution-level mutex (cross-trigger, same
    // execution); see docs/executions-spec.md §5.
    concurrencyPolicy: text({
      enum: ['skip_if_running', 'coalesce_if_active', 'allow_concurrent'],
    }).notNull(),

    // V2 — stored but NOT honored at runtime today. The runner currently
    // fires a missed slot at most once on the next tick regardless of
    // policy (behaves like `skip_missed`). The column ships so the
    // create surface can accept it without a migration once the runner
    // grows a catch-up loop. See src/lib/scheduler/runner.ts.
    //
    // skip_missed (default)  — drop missed slots, set nextRunAt to next future fire
    // run_all (V2)           — fire once per missed window, capped at maxCatchUpRuns
    catchUpPolicy: text({
      enum: ['skip_missed', 'run_all'],
    }).notNull(),
    maxCatchUpRuns: integer().notNull(),

    // Trigger → execution ownership. The FK lives on the trigger (not on
    // executions) so many triggers can point at one execution — morning-
    // triage + evening-summary writing into the same workspace artifact
    // falls out without a unique-constraint workaround. ON DELETE SET
    // NULL: archiving/deleting the execution doesn't break the trigger;
    // next fire creates a fresh execution. See docs/executions-spec.md
    // §2.3. NULL for one-off (`kind='at'`) and coordinator triggers.
    owningExecutionId: text().references(() => executions.id, { onDelete: 'set null' }),

    // Webhook intake (kind='webhook' only). publicId is the path segment
    // at /api/webhooks/triggers/<publicId>; secretHash is bcrypt'd HMAC key.
    // Verified via HMAC-SHA256 over the raw request body.
    webhookPublicId: text(),
    webhookSecretHash: text(),

    // Per-run overrides applied to the dispatched session. Null = inherit
    // the harness default.
    model: text(),
    effort: text({ enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }),
    serviceTier: text(),
    // Claude Code's Ultracode on every fire. NULL is off.
    ultracode: integer({ mode: 'boolean' }),
    // Optional hard cap on wall-clock runtime per fire. NULL = no
    // timeout (the default for new triggers); positive int = seconds.
    // The honest signal for "is this run stuck" lives in the observe-
    // run primitive (`src/lib/runs/observe.ts`) — wall-clock timeouts
    // are a blunt safety net for the rare case where the user
    // explicitly wants to cap a misbehaving trigger. Existing rows
    // with the legacy 900s default keep their behavior until edited.
    timeoutSeconds: integer(),

    // Scheduler bookkeeping. nextRunAt is advanced atomically by the tick
    // BEFORE dispatch — that's the at-most-once guarantee. lastRunStatus
    // captures the most recent outcome for fast list rendering without
    // joining runs.
    nextRunAt: text(),
    lastFiredAt: text(),
    lastRunId: text(),
    lastRunStatus: text({
      enum: ['completed', 'failed', 'skipped'],
    }),
    // Bumped on failed run, reset to 0 on completed. >= 3 surfaces a
    // banner; no auto-pause (silent failure is worse than surfaced
    // failure). See task #25.
    consecutiveFailures: integer().notNull().default(0),
    // Why the trigger is disabled. Populated only when `enabled=false`
    // and the source was automatic (budget guard, manual pause leaves
    // null). Used by the trigger detail view to render context.
    disabledReason: text(),

    // Notifier digest binding (docs/integrations-email-and-notifier-spec.md §2.9):
    // notification_channel ids that this trigger's result is delivered to when an
    // coordinator-target run completes (`trigger.run_completed`, binding routing).
    deliverResultTo: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
  },
  (table) => [
    // Name uniqueness — two PARTIAL unique indexes (not one composite).
    // SQLite treats NULLs in unique indexes as distinct, so a plain
    // UNIQUE(workspaceId, name) would silently allow duplicate
    // brain-level (workspaceId IS NULL) names.
    uniqueIndex('uniq_triggers_brain_name')
      .on(table.name)
      .where(sql`${table.workspaceId} IS NULL`),
    uniqueIndex('uniq_triggers_workspace_name')
      .on(table.workspaceId, table.name)
      .where(sql`${table.workspaceId} IS NOT NULL`),
    // Hot path for the tick: enabled triggers due to fire.
    index('idx_triggers_enabled_next_run').on(table.enabled, table.nextRunAt),
    // Webhook intake lookup by public id.
    uniqueIndex('uniq_triggers_webhook_public_id')
      .on(table.webhookPublicId)
      .where(sql`${table.webhookPublicId} IS NOT NULL`),
    index('idx_triggers_workspace_status').on(table.workspaceId, table.enabled),
  ],
);

// ─── Runs ─────────────────────────────────────────────────────
// A run is "this execution happened (or is happening)." UNIFIED across
// all dispatch sources: every executor.dispatch() call creates a row,
// whether the dispatch came from the scheduler tick, a webhook, or a
// user chat send. Without this, manual chat is invisible to spend
// tracking and the budget guardrail lies. See docs/async-agents-v1.md
// §4.3.

export const runs = sqliteTable(
  'runs',
  {
    id: text().primaryKey(),
    ...timestamps,
    requestedByMemberId: text().references((): AnySQLiteColumn => members.id),
    // Which trigger fired this (null for manual chat sends).
    triggerId: text().references(() => triggers.id, { onDelete: 'set null' }),
    // Denormalized FKs for cheap rollups. workspaceId is null for
    // coordinator-target runs; executionId follows the chat's executionId
    // (null for coordinator/content chats).
    workspaceId: text().references(() => workspaces.id, { onDelete: 'set null' }),
    executionId: text().references(() => executions.id, { onDelete: 'set null' }),
    // The chat where the transcript lives.
    chatSessionId: text().references(() => chatSessions.id, { onDelete: 'set null' }),
    // The engine that ran. Carried for grouping and spend-by-harness without
    // a join through chatSessions.
    harness: text({ enum: HARNESS_VALUES }).notNull(),

    // What kicked this off. 'manual' = user chat send, the rest are
    // scheduler-driven.
    triggerKind: text({
      enum: ['manual', 'cron', 'every', 'at', 'webhook'],
    }).notNull(),
    // Verbatim webhook payload. Manual coordination runs also keep their
    // reserved coordinationDeliveryIds here, so preparation and retries
    // recover one frozen input batch without another transport table.
    triggerPayload: text({ mode: 'json' }).$type<Record<string, unknown> | string | null>(),
    // Virtual, so existing run rowids stay intact and old result operations are indexed too.
    resultOperationMessageId: text().generatedAlwaysAs(sql`CASE WHEN json_valid(trigger_payload) THEN json_extract(trigger_payload, '$.resultOperation.messageId') END`),
    // For scheduler-driven runs, the wall-clock time the slot fired (the
    // tick's idea of "now"). Null for manual + webhook.
    scheduledFor: text(),

    // Simple status enum — no awaiting_input/blocked vocabulary in V1
    // (multi-state action protocol is V2+). statusReason captures
    // structured codes for skip/fail flavors. `cancelled` is a deliberate
    // human/agent stop of a running turn — distinct from `failed`, and never
    // recorded as `completed`. On SQLite a text enum is a TS hint with no DB
    // CHECK, so adding a value needs no migration.
    status: text({
      enum: ['queued', 'running', 'completed', 'failed', 'skipped', 'cancelled'],
    }).notNull(),
    statusReason: text(),

    // Lifecycle timestamps. queuedAt is always set; startedAt fires when
    // the run transitions queued → running; completedAt + durationMs
    // populate together at terminal.
    queuedAt: text()
      .notNull()
      .default(sql`(datetime('now'))`),
    startedAt: text(),
    completedAt: text(),
    durationMs: integer(),

    // Usage rollup from @agentex/agent's `result` event. costUsd prefers
    // the SDK's reported value when present (Anthropic) and falls back to
    // the in-repo pricing table (src/lib/pricing/models.ts) for providers
    // that don't supply one.
    model: text(),
    inputTokens: integer().default(0),
    outputTokens: integer().default(0),
    cachedInputTokens: integer().default(0),
    cacheCreationInputTokens: integer().default(0),
    costUsd: real().default(0),

    // Auto-extracted from the last assistant message at terminal (task
    // #15). NULL when the run failed before any assistant turn.
    summary: text(),
    // Inferred from successful mutating action calls during the run (task
    // #14). `[{kind:'task', id:'...'}, {kind:'note', id:'...'}, ...]`.
    // Deduped by (kind, id).
    artifactRefs: text({ mode: 'json' }).$type<RunArtifactRef[]>(),

    // Failure metadata. errorCode for stable program-readable categories
    // (process_restart, timeout, agent_error, ...), errorMessage for the
    // human-readable detail.
    errorCode: text(),
    errorMessage: text(),

    // The chat event a scheduled fire sends (its prompt). A move that holds
    // the message delivers it later as this run, under its time limit, and
    // the run waits `queued` until then (P3 re-check). Null for a manual
    // send, and for a fire that failed before its prompt was written.
    sourceEventId: text(),
  },
  (table) => [
    // Per-trigger history.
    index('idx_runs_trigger_status').on(table.triggerId, table.status),
    // "what's currently running" + "today's spend" lookups.
    index('idx_runs_status_started').on(table.status, table.startedAt),
    // Filter pills on the runs view.
    index('idx_runs_trigger_kind_started').on(table.triggerKind, table.startedAt),
    // Execution-level run mutex check — at most one workspace run per
    // execution may be `status='running'` at any time. The mutex is the
    // reason this index exists; it's the hot path. See
    // docs/executions-spec.md §5.
    index('idx_runs_execution_status').on(table.executionId, table.status),
    // A held message's scheduled run, found when a move delivers it.
    index('idx_runs_source_event').on(table.sourceEventId),
    index('idx_runs_result_operation_message').on(table.resultOperationMessageId),
  ],
);

/**
 * Entity reference accumulated into `runs.artifactRefs` when a run's
 * coordinator successfully calls a mutating action. Kind matches the
 * entity surface in the action registry; id is the row id of the
 * affected entity (or a sentinel like `MEMORY.md` for the memory file).
 */
export interface RunArtifactRef {
  kind: 'task' | 'note' | 'workspace' | 'memory';
  id: string;
}

// ─── Notifications (the app push layer over integrations) ───────────
// See docs/integrations-email-and-notifier-spec.md §2. The Notifier lives in
// the app (src/lib/notifications), depends on integrations one-way, and decides
// WHEN/WHERE an app event reaches the user. Three concerns, three tables:
//   - notification_channels   = user preference/config (where + which events)
//   - web_push_subscriptions  = browser push endpoints
//   - notification_deliveries = durable send attempts (the outbox, §2.16)

/**
 * A NotificationEvent as stored in `notification_deliveries.event`. The canonical
 * runtime type (with the precise `type` union derived from EVENT_CATALOG) lives in
 * `src/lib/notifications/types.ts`; this is the decoupled storage shape (schema is the
 * source of truth and must not import the app module). Structurally compatible.
 */
export interface StoredNotificationEvent {
  type: string;
  userId: string;
  dedupeKey: string;
  title: string;
  body: string;
  url: string;
  [key: string]: unknown; // structured extras a richer channel can format from
}

/** Rendered, channel-ready notification stored on a delivery row. */
export interface StoredRenderedNotification {
  title: string;
  body: string;
  url: string;
}

export const notificationChannels = sqliteTable(
  'notification_channels',
  {
    id: text().primaryKey(),
    ...timestamps,
    userId: text().notNull().default('local'),
    kind: text({ enum: ['integration', 'web_push', 'in_app'] }).notNull(),
    // Optional human name for the channel ("My phone", "Team room"). UI falls back to a derived label.
    label: text(),
    // kind 'integration' — WHICH integration (telegram/slack/…). The actionId
    // (telegram.send_message) lives in the adapter registry, NOT this row.
    providerId: text(),
    // kind 'integration' — the engine connection id. NO Drizzle FK: the connection
    // lives in the engine's store (.config/integrations), not this DB; the
    // disconnect cascade is app-level (deleteChannelsForConnection).
    connectionId: text(),
    // Structured target per kind: Telegram {chatId}, Slack {channel}, web_push {} (fans to subs).
    config: text({ mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
    // The per-channel matrix toggle list — which event types route here.
    events: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
    enabled: integer({ mode: 'boolean' }).notNull(),
  },
  (table) => [
    index('idx_notification_channels_user_enabled').on(table.userId, table.enabled),
    index('idx_notification_channels_connection').on(table.connectionId), // disconnect cascade
  ],
);

export const webPushSubscriptions = sqliteTable(
  'web_push_subscriptions',
  {
    id: text().primaryKey(),
    ...timestamps,
    userId: text().notNull().default('local'),
    endpoint: text().notNull().unique(), // one row per browser endpoint
    p256dh: text().notNull(),
    auth: text().notNull(),
  },
  (table) => [index('idx_web_push_subscriptions_user').on(table.userId)],
);

export const notificationDeliveries = sqliteTable(
  'notification_deliveries',
  {
    id: text().primaryKey(),
    ...timestamps,
    userId: text().notNull().default('local'),
    eventType: text().notNull(),
    dedupeKey: text().notNull(), // from the event; idempotency across re-fires
    channelId: text()
      .notNull()
      .references(() => notificationChannels.id, { onDelete: 'cascade' }),
    // No 'sending' in v1: inline single-process → no lease needed. Add it + lease
    // columns with a future background worker (spec §2.16).
    status: text({ enum: ['pending', 'sent', 'failed', 'skipped'] }).notNull(),
    attempts: integer().notNull().default(0),
    event: text({ mode: 'json' }).$type<StoredNotificationEvent>().notNull(), // for re-render / retry / history
    rendered: text({ mode: 'json' }).$type<StoredRenderedNotification>(),
    providerMessageId: text(), // e.g. Telegram message_id
    lastError: text(),
    nextAttemptAt: text(), // set by a FUTURE retry worker (not v1)
    sentAt: text(),
  },
  (table) => [
    uniqueIndex('uniq_notification_deliveries_dedupe_channel').on(table.dedupeKey, table.channelId), // idempotency
    index('idx_notification_deliveries_user_status').on(table.userId, table.status),
    index('idx_notification_deliveries_next_attempt').on(table.status, table.nextAttemptAt), // future worker
    index('idx_notification_deliveries_channel_pending').on(table.channelId, table.status, table.createdAt, table.id),
    index('idx_notification_deliveries_channel_history').on(table.channelId, table.createdAt),
  ],
);

// ─── Skill Usage ──────────────────────────────────────────────

/**
 * How often the user actually reaches for each slash command, so the `/` menu
 * can put their habits on top. One row per command name, global rather than
 * per-session or per-harness: a preference for `/ship` is a preference for
 * `/ship` no matter which agent is running.
 *
 * `score` is a decayed running count (see `recordSkillUse`), not a raw total.
 * `useCount` is kept alongside it for display and debugging.
 *
 * Names are recorded as typed and validated lazily at read time against the
 * discovered command list, so a stray `/Users/...` paste writes a row that
 * simply never surfaces.
 */
export const skillUsage = sqliteTable('skill_usage', {
  id: text().primaryKey(),
  ...timestamps,
  /** Command name without the leading slash, e.g. `implementing-specs`. */
  name: text().notNull().unique(),
  useCount: integer().notNull().default(0),
  /** Exponentially decayed use count. Only ever breaks ties within a match tier. */
  score: real().notNull().default(0),
  lastUsedAt: text(),
});

// The personal Code review inbox is disposable. A chat's association survives
// a refresh, a closed pull request and even clearing the GitHub cache.
export const pullRequests = sqliteTable('pull_requests', {
  id: text().primaryKey(),
  ...timestamps,
  viewer: text().notNull(),
  repo: text().notNull(),
  number: integer().notNull(),
  section: text({ enum: ['authored', 'requested'] }),
  summary: text({ mode: 'json' }).$type<import('@/lib/github/review/types').PullSummary>().notNull(),
  details: text({ mode: 'json' }).$type<import('@/lib/github/review/types').PullDetails>(),
  etag: text(),
  fetchedAt: text().notNull(),
}, (t) => [index('idx_pull_requests_inbox').on(t.viewer, t.section)]);

export const pullRequestChats = sqliteTable('pull_request_chats', {
  id: text().primaryKey(),
  ...timestamps,
  repo: text().notNull(),
  number: integer().notNull(),
  sessionId: text().notNull().references(() => chatSessions.id, { onDelete: 'cascade' }),
  source: text({ enum: ['created', 'handoff'] }).notNull(),
  resultId: text().references(() => workResults.id, { onDelete: 'cascade' }),
}, (t) => [
  index('idx_pull_request_chats_pr').on(t.repo, t.number),
  index('idx_pull_request_chats_session').on(t.sessionId),
  index('idx_pull_request_chats_result').on(t.resultId),
]);

/** A chat watching a pull request for the person (docs/pull-request-watch.md). */
export const pullRequestWatches = sqliteTable('pull_request_watches', {
  id: text().primaryKey(),
  ...timestamps,
  sessionId: text().notNull().references(() => chatSessions.id, { onDelete: 'cascade' }),
  repo: text().notNull(),
  number: integer().notNull(),
  goal: text({ enum: ['ready', 'merged'] }).notNull(),
  /** The person asked for failures to be fixed too. */
  fix: integer({ mode: 'boolean' }).notNull(),
  /** The person's own message that asked for this. Always quoted from there, so an agent can't word its own permission. */
  askedEventId: text().notNull(),
  state: text({ mode: 'json' }).$type<import('@/lib/github/watch/decide').WatchState>().notNull(),
  nextReadAt: text().notNull(),
  /** The last time GitHub answered. */
  checkedAt: text().notNull(),
  /** How it ended. Empty while it's watching. */
  outcome: text({ enum: ['ready', 'merged', 'closed', 'stopped', 'replaced', 'chat_closed', 'lost'] }),
}, (t) => [
  uniqueIndex('uniq_pull_request_watches_active').on(t.sessionId, t.repo, t.number).where(sql`outcome IS NULL`),
  index('idx_pull_request_watches_session').on(t.sessionId, t.createdAt),
]);

/**
 * What a chat's folders looked like on each side of a turn, as its device
 * reported it (docs/turn-changes-and-restore.md). The pictures themselves
 * stay on that device. This is what the home knows of them.
 */
export const turnChanges = sqliteTable('turn_changes', {
  /** The window's own id, made on the device. */
  id: text().primaryKey(),
  ...timestamps,
  sessionId: text().notNull().references(() => chatSessions.id, { onDelete: 'cascade' }),
  /** Where the folders are. A later turn on another device can't be restored together with this one. */
  deviceId: text().notNull(),
  executionId: text(),
  generation: integer(),
  /** When the home first heard of it, to the millisecond: its place among the chat's turns and restores. */
  heardAt: text().notNull(),
  /** The last thing the chat said in it, which is where its changes show. */
  anchorEventId: text(),
  report: text({ mode: 'json' }).$type<import('@/lib/turn-snapshots/types').TurnWindowReport>().notNull(),
}, (t) => [index('idx_turn_changes_session').on(t.sessionId, t.heardAt)]);

/** A person putting a chat's files back to before a turn, or undoing that. */
export const restoreOperations = sqliteTable('restore_operations', {
  /** The request's id, which is what makes a repeat of it the same restore. */
  id: text().primaryKey(),
  ...timestamps,
  sessionId: text().notNull().references(() => chatSessions.id, { onDelete: 'cascade' }),
  deviceId: text().notNull(),
  executionId: text(),
  generation: integer(),
  heardAt: text().notNull(),
  /** The turn restored to before, or null when this undoes a restore. */
  turnId: text(),
  undoes: text(),
  /** Who asked, in a team. */
  memberId: text(),
  /** Null until the device has said how it went. */
  result: text({ mode: 'json' }).$type<import('@/lib/turn-snapshots/restore-types').RestoreResult>(),
  /** When the harness was told that files changed under it. */
  toldAt: text(),
}, (t) => [index('idx_restore_operations_session').on(t.sessionId, t.heardAt)]);

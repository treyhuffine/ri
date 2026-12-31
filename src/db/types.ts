// Shared types derived from Drizzle schema — imported by both client and server.
// Source of truth: src/lib/db/schema.ts

import type { InferSelectModel, InferInsertModel } from 'drizzle-orm';
import type { HarnessId } from '@/lib/harness/registry';
import type {
  pullRequests, pullRequestChats,
  pullRequestWatches, turnChanges, restoreOperations, userState, scratchpad, executionScratchpads, messageScratchpads, harnessSettings, harnessOperations, areas, stream, tasks, taskCompletions, taskStatusChanges, notes, decks, apiKeys, home, devices, deviceGrants, members, teamGrants, teamConnections, teamAiSettings, teamChatTurns, workerCommands, executionPlacements, executionTransfers, nativeSessions, reviewCheckouts, workspaceSetups, folderLinks,
  teamActivity, memberPreferences, memberChatViews, memberExecutionViews, browserProfiles, workspaces, referenceFolders, executions, executionTasks, executionReviews, chatSessions, externalSessionImports, chatEvents, queuedMessages, chatRefs, agentCoordinationRequests, agentCoordinationDeliveries,
  triggers, runs, previewTargets, entityVersions, workResults, workResultTasks, workResultDecisions, workResultAiReviews,
  notificationChannels, webPushSubscriptions, notificationDeliveries,
  conversationConnections, conversationIdentities, conversationThreads, conversationInputs, conversationOutputs,
  triagePasses, triageDecisions, streamLinks, skillUsage,
  Attachment,
} from '@/lib/db/schema';
export type { SetupReferenceReport, WorkerHarnessReport, WorkerCommandActor } from '@/lib/db/schema';
export type TeamActivityRecord = InferSelectModel<typeof teamActivity>;
export type ConversationConnection = InferSelectModel<typeof conversationConnections>;
export type CreateConversationConnection = Omit<InferInsertModel<typeof conversationConnections>, 'createdAt' | 'updatedAt'>;
export type ConversationIdentity = InferSelectModel<typeof conversationIdentities>;
export type ConversationThread = InferSelectModel<typeof conversationThreads>;
export type ConversationInput = InferSelectModel<typeof conversationInputs>;
export type ConversationOutput = InferSelectModel<typeof conversationOutputs>;
export type CreateTeamActivityInput = InferInsertModel<typeof teamActivity>;
export type MemberPreferencesRecord = InferSelectModel<typeof memberPreferences>;
export type UpdateMemberPreferencesInput = Pick<InferInsertModel<typeof memberPreferences>, 'voiceAutoSend' | 'voiceModel' | 'modelFavorites'>;
export type MemberChatViewRecord = InferSelectModel<typeof memberChatViews>;
export type MemberExecutionViewRecord = InferSelectModel<typeof memberExecutionViews>;
export type { DeckItem, DeckChatItem, DeckEntry, DeckAlternative, DeckChange, DeckOrigin, CalendarBlock, Attachment, StoredAttachment, RunArtifactRef, PreviewUrl, EntityVersionSnapshot, StoredNotificationEvent, StoredRenderedNotification, TriageDraft, StreamAutonomyConfig, StreamAutonomyLevel, TriageDisposition, LifecycleCommandResult } from '@/lib/db/schema';

/**
 * Override the `attachments` column type on a record. Drizzle infers the
 * on-disk `StoredAttachment[]` shape; the app sees camelCase `Attachment[]`
 * because `queries.ts` hydrates on read.
 *
 * Preserves whether the field is required (selects) or optional (inserts —
 * the column has a `default([])` so callers don't have to specify it).
 */
// Probe whether `attachments` is optional on `T`. When the key is optional,
// `Pick<T, 'attachments'>` is assignable from an empty object — hence the
// `Record<string, never>` (typed "no properties") on the left of `extends`.
type WithCamelAttachments<T> =
  T extends { attachments?: unknown }
    ? Omit<T, 'attachments'> & (Record<string, never> extends Pick<T, 'attachments' & keyof T> ? { attachments?: Attachment[] | null } : { attachments: Attachment[] | null })
    : T;

// The schema carries no policy defaults (initial status, modes, routing
// policy), so InferInsertModel marks those columns required. The query-layer
// creators own the values (`input.x ?? POLICY`), so the Create inputs make
// them optional again. Authorship columns (actorSource/source/createdBy) are
// deliberately NOT here: callers must always say who acted.
type PolicyOptional<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

export type AgentRequestRecord = InferSelectModel<typeof agentCoordinationRequests>;
export type CreateAgentRequestInput = Pick<InferInsertModel<typeof agentCoordinationRequests>, 'id' | 'sourceSessionId' | 'sourceAddress' | 'targetAddress' | 'targetSessionId' | 'requestKey' | 'parentRequestId' | 'kind' | 'options'>;
export type CreateAgentDeliveryInput = Omit<InferInsertModel<typeof agentCoordinationDeliveries>, 'createdAt' | 'updatedAt'>;
export type AgentDeliveryRecord = InferSelectModel<typeof agentCoordinationDeliveries>;

// Handoff types come from their tables, including the attachment boundary.
export type WorkResultRecord = WithCamelAttachments<InferSelectModel<typeof workResults>>;
export type CreateWorkResultInput = WithCamelAttachments<Omit<InferInsertModel<typeof workResults>, 'id'>>;
export type WorkResultTaskRecord = InferSelectModel<typeof workResultTasks>;
export type WorkResultDecisionRecord = WithCamelAttachments<InferSelectModel<typeof workResultDecisions>>;
export type WorkResultAiReviewRecord = InferSelectModel<typeof workResultAiReviews>;
export type WorkResultActor = {
  userId: WorkResultRecord['userId'];
  source: WorkResultRecord['actorSource'];
  sessionId?: WorkResultRecord['actorSessionId'];
  executionId?: WorkResultRecord['sourceExecutionId'];
  runId?: WorkResultAiReviewRecord['runId'];
  memberId?: WorkResultRecord['actorMemberId'];
  /** Verified transport credential, never stored in result output. */
  apiKeyId?: import('@/lib/db/schema').WorkerCommandActor['apiKeyId'];
};
export type WorkResultDetail = {
  result: WorkResultRecord;
  taskIds: WorkResultTaskRecord['taskId'][];
  reviews: WorkResultDecisionRecord[];
  aiReviews: Array<WorkResultAiReviewRecord & { report: WorkResultRecord | null }>;
  supersedes: WorkResultRecord | null;
  successor: WorkResultRecord | null;
  successorId: string | null;
  reviewTargetId: string | null;
};
export type { WorkResultLink, WorkResultWalkthrough, WorkResultCodeRevision, WorkResultReviewSelection, WorkResultReviewScope, WorkResultReviewProvenance, WorkResultFeedbackContext } from '@/lib/db/schema';

// ─── User State ────────────────────────────────────────────────

// `coordinatorImage` is stored snake_case like every attachment column and
// hydrated by `getUserState` / `updateUserState`, so the app sees `Attachment`.
export type UserStateRecord = Omit<InferSelectModel<typeof userState>, 'coordinatorImage'> & {
  coordinatorImage: Attachment | null;
};
export type UpdateUserStateInput = Partial<
  Omit<InferInsertModel<typeof userState>, 'id' | 'coordinatorImage'> & { coordinatorImage: Attachment | null }
>;
export type ModelFavorite = NonNullable<UserStateRecord['modelFavorites']>[number];

// ─── Scratchpad ────────────────────────────────────────────────

export type ScratchpadRecord = InferSelectModel<typeof scratchpad>;
export type ExecutionScratchpadRecord = InferSelectModel<typeof executionScratchpads>;
export type MessageScratchpadRecord = InferSelectModel<typeof messageScratchpads>;

export type HarnessSettingsRecord = InferSelectModel<typeof harnessSettings>;
export type UpsertHarnessSettingsInput = Omit<InferInsertModel<typeof harnessSettings>, 'id'> & { id?: string };
export type HarnessOperationRecord = InferSelectModel<typeof harnessOperations>;

// ─── Areas ────────────────────────────────────────────────────

export type AreaRecord = WithCamelAttachments<InferSelectModel<typeof areas>>;
export type CreateAreaInput = WithCamelAttachments<PolicyOptional<Omit<InferInsertModel<typeof areas>, 'id'>, 'status'>>;
export type UpdateAreaInput = Partial<CreateAreaInput>;
export type AreaStatus = AreaRecord['status'];

// ─── Stream ───────────────────────────────────────────────────

export type StreamRecord = WithCamelAttachments<InferSelectModel<typeof stream>>;
export type CreateStreamInput = WithCamelAttachments<PolicyOptional<Omit<InferInsertModel<typeof stream>, 'id'>, 'status' | 'source' | 'media' | 'origin'>>;
export type UpdateStreamInput = Partial<CreateStreamInput>;
export type StreamSource = StreamRecord['source'];
export type StreamStatus = StreamRecord['status'];

// ─── Stream Triage ────────────────────────────────────────────

export type TriagePassRecord = InferSelectModel<typeof triagePasses>;
export type CreateTriagePassInput = PolicyOptional<Omit<InferInsertModel<typeof triagePasses>, 'id'>, 'status'>;
export type TriagePassTrigger = TriagePassRecord['trigger'];
export type TriagePassStatus = TriagePassRecord['status'];

export type TriageDecisionRecord = InferSelectModel<typeof triageDecisions>;
export type CreateTriageDecisionInput = Omit<InferInsertModel<typeof triageDecisions>, 'id'>;
export type TriageDecisionState = TriageDecisionRecord['state'];
export type TriageActor = TriageDecisionRecord['actor'];

export type StreamLinkRecord = InferSelectModel<typeof streamLinks>;
export type CreateStreamLinkInput = Omit<InferInsertModel<typeof streamLinks>, 'id'>;
export type StreamLinkRelation = StreamLinkRecord['relation'];

/** A stream link joined with its entity's display title, for outcome
 *  annotations ("Added to Onboarding UX") without a per-item fetch. */
export interface StreamOutcome {
  entityType: 'task' | 'note';
  entityId: string;
  relation: StreamLinkRelation;
  entityTitle: string | null;
  decisionId: string | null;
}

/** Stream row plus derived outcome annotations for the ledger UI. */
export type StreamRecordWithOutcomes = StreamRecord & { outcomes: StreamOutcome[] };

// ─── Tasks ────────────────────────────────────────────────────

export type TaskRecord = WithCamelAttachments<InferSelectModel<typeof tasks>>;
export type TaskListRecord = TaskRecord & { subtaskCount: number; subtaskPreview: string | null };
export type CreateTaskInput = WithCamelAttachments<PolicyOptional<Omit<InferInsertModel<typeof tasks>, 'id'>, 'status'>>;
export type UpdateTaskInput = Partial<CreateTaskInput>;
export type TaskStatus = NonNullable<TaskRecord['status']>;
/**
 * Status accepted by read filters. Includes the legacy `active` alias, which
 * the query layer expands to the derived current union `todo | in_progress`
 * (and matches un-backfilled `active` bytes) during the compatibility window.
 */
export type TaskStatusFilter = TaskStatus | 'active';
export type Energy = NonNullable<TaskRecord['energy']>;
export type Effort = NonNullable<TaskRecord['effort']>;

/**
 * A live task carrying a REAL hard deadline in the attention window. Produced by
 * `getDeadlineTasks` — a deterministic status+deadline query with no model call,
 * so an overdue or imminent deadline stays findable even when Deck generation is
 * unavailable. `blocked`/`status` are carried so the deadline surface can show
 * lifecycle and blocked context honestly; a task with no `hardDeadline` never
 * becomes one of these (deadlines are never invented).
 */
export interface DeadlineTask {
  sourceTeamId?: TaskRecord['sourceTeamId'];
  sourceArea?: NonNullable<TaskRecord['source']>['area'];
  id: string;
  title: string;
  status: TaskStatus;
  areaId: string | null;
  parentId: string | null;
  /** Bare calendar date, `YYYY-MM-DD`. */
  hardDeadline: string;
  /** Whole calendar days from local today. Negative = overdue, 0 = due today. */
  daysUntil: number;
  overdue: boolean;
  dueToday: boolean;
  /** An unresolved blocker (a blocker that is not Done) sits on this task. */
  blocked: boolean;
  blockedOn: string | null;
  /** "Snooze until", a bare `YYYY-MM-DD`. A day after today keeps the task
   *  out of the Deck badge while it stays listed (lib/deck/deadline-badge.ts). */
  resurfaceAfter: string | null;
}

// ─── Task Completions ─────────────────────────────────────────

export type TaskCompletionRecord = InferSelectModel<typeof taskCompletions>;
export type CreateTaskCompletionInput = Omit<InferInsertModel<typeof taskCompletions>, 'id'>;

// ─── Task Status Changes ──────────────────────────────────────

export type TaskStatusChangeRecord = InferSelectModel<typeof taskStatusChanges>;
export type CreateTaskStatusChangeInput = Omit<InferInsertModel<typeof taskStatusChanges>, 'id'>;

// ─── Notes ────────────────────────────────────────────────────

/** What a note is (docs/homes-spec.md §9.7): `note` or `decision`. */
export type NoteKind = NonNullable<InferSelectModel<typeof notes>['kind']>;
// A note written before kinds existed has none in storage. Every read gives
// it `note`, so a record always says what it is.
export type NoteRecord = WithCamelAttachments<Omit<InferSelectModel<typeof notes>, 'kind'> & { kind: NoteKind }>;
// Creating without a kind makes an ordinary note (the query-layer creator
// writes it). A kind is a value, never null.
export type CreateNoteInput = WithCamelAttachments<PolicyOptional<Omit<InferInsertModel<typeof notes>, 'id' | 'kind'>, 'status'> & { kind?: NoteKind }>;
export type UpdateNoteInput = Partial<CreateNoteInput>;
export type NoteStatus = NonNullable<NoteRecord['status']>;

// ─── Entity Versions ──────────────────────────────────────────

export type EntityVersionRecord = InferSelectModel<typeof entityVersions>;
export type CreateEntityVersionInput = Omit<InferInsertModel<typeof entityVersions>, 'id' | 'createdAt'>;
export type EntityVersionSource = NonNullable<EntityVersionRecord['source']>;
export type EntityVersionEntityType = EntityVersionRecord['entityType'];

// ─── Decks ───────────────────────────────────────────────────

export type DeckRecord = InferSelectModel<typeof decks>;
export type CreateDeckInput = PolicyOptional<Omit<InferInsertModel<typeof decks>, 'id'>, 'origin'>;
export type UpdateDeckInput = Partial<Omit<CreateDeckInput, 'createdAt'>>;

// ─── API Keys ─────────────────────────────────────────────────

export type HomeRecord = InferSelectModel<typeof home>;
export type HomeKind = HomeRecord['kind'];
export type DeviceRecord = InferSelectModel<typeof devices>;
export type DeviceKind = DeviceRecord['kind'];
export type CreateDeviceInput = PolicyOptional<Omit<InferInsertModel<typeof devices>, 'id'>, 'status'> & { id?: string };
export type UpdateDeviceInput = Partial<Pick<DeviceRecord, 'name' | 'kind' | 'platform' | 'hostname' | 'lastSeenAt'>>;
export type DeviceGrantRecord = InferSelectModel<typeof deviceGrants>;
export type DeviceGrantKind = DeviceGrantRecord['kind'];
export type WorkerReportedState = NonNullable<DeviceRecord['reportedState']>;
export type WorkerCommandRecord = InferSelectModel<typeof workerCommands>;
export type WorkerCommandKind = WorkerCommandRecord['kind'];
export type WorkerCommandState = WorkerCommandRecord['state'];
export type ExecutionPlacementRecord = InferSelectModel<typeof executionPlacements>;
export type ExecutionTransferRecord = InferSelectModel<typeof executionTransfers>;
export type TransferStage = ExecutionTransferRecord['stage'];
export type TransferState = ExecutionTransferRecord['state'];
export type NativeSessionRecord = InferSelectModel<typeof nativeSessions>;
export type ReviewCheckoutRecord = InferSelectModel<typeof reviewCheckouts>;
export type WorkspaceSetupRecord = InferSelectModel<typeof workspaceSetups>;
export type WorkspaceSetupStatus = WorkspaceSetupRecord['status'];
export type FolderLinkRecord = InferSelectModel<typeof folderLinks>;

// ─── Team members ─────────────────────────────────────────────
// docs/homes-spec.md §9.1. Only a team space has members.

export type MemberRecord = InferSelectModel<typeof members>;
export type MemberRole = MemberRecord['role'];
export type MemberStatus = MemberRecord['status'];
export type TeamGrantRecord = InferSelectModel<typeof teamGrants>;
export type TeamGrantKind = TeamGrantRecord['kind'];

// ─── Team connections ─────────────────────────────────────────
// docs/homes-spec.md §9.3. Only a personal home connects to teams.
export type TeamConnectionRecord = InferSelectModel<typeof teamConnections>;
export type TeamConnectionStatus = TeamConnectionRecord['status'];
export type SharedSourceState = NonNullable<TaskRecord['sourceState']>;
export type { SharedTaskSource, SharedNoteSource } from '@/lib/db/schema';

export type TeamAiSettingsRecord = InferSelectModel<typeof teamAiSettings>;
export type TeamAiAuthMode = NonNullable<TeamAiSettingsRecord['authMode']>;
export type TeamChatTurnRecord = InferSelectModel<typeof teamChatTurns>;
/** A message waiting in a chat's queue (docs/message-queue.md). */
export type QueuedMessageRecord = WithCamelAttachments<InferSelectModel<typeof queuedMessages>> & { attachments: Attachment[] };
// `automatic` is a fact every creator states: Ri wrote the message (the usage
// limit's Continue), or the person did. Nullable in the schema only for rows
// from before the column (docs/send-later.md).
export type CreateQueuedMessageInput = WithCamelAttachments<Omit<InferInsertModel<typeof queuedMessages>, 'createdAt' | 'updatedAt' | 'automatic'>> & { automatic: boolean };
export type ApiKeyRecord = InferSelectModel<typeof apiKeys>;
export type ApiKeyRole = ApiKeyRecord['role'];
// A key always says which device it belongs to. Null for the home's own key
// made before the home's identity, which gives it the home's device, and for
// a team member's AI client, which is an assistant rather than a device.
export type CreateApiKeyInput = PolicyOptional<Omit<InferInsertModel<typeof apiKeys>, 'id' | 'prefix' | 'suffix' | 'hash' | 'deviceId'>, 'env'> & {
  deviceId: string | null;
};
// Only user-editable metadata is exposed — secret material and audit timestamps
// stay internal and cannot be mutated via the API.
export type UpdateApiKeyInput = Partial<Pick<CreateApiKeyInput, 'name' | 'description'>>;

// ─── Workspaces ───────────────────────────────────────────────

export type WorkspaceRecord = WithCamelAttachments<InferSelectModel<typeof workspaces>>;
export type WorkspaceReviewDefaults = NonNullable<WorkspaceRecord['reviewDefaults']>;
export type CreateWorkspaceInput = WithCamelAttachments<PolicyOptional<Omit<InferInsertModel<typeof workspaces>, 'id'>, 'status' | 'filesToCopy' | 'collapsed' | 'skipLiveConfirm' | 'browserEnabled'>>;
export type UpdateWorkspaceInput = Partial<Omit<CreateWorkspaceInput, 'createdAt'>>;
export type WorkspaceStatus = WorkspaceRecord['status'];
export type { WorkspaceIntegrationScope, WorkspaceIntegrationScopeAccount } from '@/lib/db/schema';

/** A set of sign-ins the person named, apart from their own (docs/shared-home-browser.md, "Profiles"). */
export type BrowserProfileRecord = InferSelectModel<typeof browserProfiles>;

/**
 * Workspace row + aggregated info from its child sessions. The list view
 * uses these counts to render the workspace-header badges and decide
 * whether the row should hide its (empty) child slot.
 */
export interface WorkspaceWithCounts extends WorkspaceRecord {
  sessionCount: number;
  needsReviewCandidateCount: number;
  activeSessionCount: number;
}

/**
 * An agent's current main chat, as the rail shows it: whether it has replied
 * since you last looked, and a plain-text line of what it last said. Live
 * states (thinking, waiting on you) come from the runtime sets, keyed by `id`.
 */
export type AgentMainChatState = Pick<ChatSessionRecord, 'id' | 'lastOutcomeEventAt' | 'unreadMarkerAt' | 'lastViewedAt'> & {
  workspaceId: string;
  /** First meaningful line of its latest message, or null before it has said anything. */
  preview: string | null;
};

// ─── Reference folders ────────────────────────────────────────

export type ReferenceFolderRecord = InferSelectModel<typeof referenceFolders>;
export type CreateReferenceFolderInput = PolicyOptional<Omit<InferInsertModel<typeof referenceFolders>, 'id'>, 'status'> & {
  id?: string;
};
export type UpdateReferenceFolderInput = Partial<
  Omit<CreateReferenceFolderInput, 'id' | 'createdAt'>
>;
export type ReferenceFolderStatus = ReferenceFolderRecord['status'];

/** Git state of a reference folder, when it happens to be a repo. */
export interface ReferenceFolderGitState {
  branch: string | null;
  dirty: boolean;
  /** Commits ahead of the tracking branch. Null when there is no upstream. */
  ahead: number | null;
  behind: number | null;
}

/**
 * A reference folder with its target resolved to a real path, plus whatever
 * the filesystem says about it right now. `exists: false` rows still render in
 * settings (so the user can fix or remove them) but are kept out of the
 * agent's prompt, since a path that isn't there is worse than silence.
 */
export interface ResolvedReferenceFolder extends ReferenceFolderRecord {
  absolutePath: string;
  exists: boolean;
  git: ReferenceFolderGitState | null;
  /** True when this row is global (`workspaceId === null`). */
  global: boolean;
  /** Set when the resolved path sits inside the consuming workspace's cwd. */
  redundantWithCwd?: boolean;
}

// ─── Executions ───────────────────────────────────────────────

export type ExecutionRecord = InferSelectModel<typeof executions>;
export type CreateExecutionInput = PolicyOptional<Omit<InferInsertModel<typeof executions>, 'id'>, 'status'> & { id?: string };
export type UpdateExecutionInput = Partial<Omit<CreateExecutionInput, 'createdAt'>>;
export type ExecutionStatus = ExecutionRecord['status'];

export type ExecutionReviewRecord = InferSelectModel<typeof executionReviews>;
export type CreateExecutionReviewInput = Omit<InferInsertModel<typeof executionReviews>, 'id' | 'createdAt' | 'updatedAt'>;
export type ReviewDisposition = ExecutionReviewRecord['disposition'];

/** What the review affordance needs to render: the exact output to disposition,
 * the sole associated task (for Accept-and-complete), and the current state. */
export interface ExecutionReviewContext {
  latestOutputEventId: string | null;
  /** The sole associated task, or null when zero or many tasks are associated
   * (Accept-and-complete is only unambiguous for exactly one). */
  soleTaskId: string | null;
  soleTaskTitle: string | null;
  /** How many tasks this workstream is associated with. The review bar shows
   * whenever this is >= 1 (a shared workstream still needs review); only
   * Accept-and-complete is gated on soleTaskId being a single task. */
  associatedTaskCount: number;
  latestDisposition: ReviewDisposition | null;
  hasUnreviewedOutput: boolean;
}

export type ExecutionTaskRecord = InferSelectModel<typeof executionTasks>;

/** Derived attention badges for a task (from its associated workstreams + blocker).
 * See getTaskAttentionSignals. */
export interface TaskAttentionSignals {
  blocked: boolean;
  stalled: boolean;
  review: boolean;
  working: boolean;
  hasLiveExecution: boolean;
  executionCount: number;
  /** The chat to open for the agent work on this task: the one running now,
   * else the one with an update to review, else a stalled one, else any active
   * one. Null when no active execution works the task. */
  agentSessionId: string | null;
}

// ─── Preview Targets ──────────────────────────────────────────

export type PreviewTargetRecord = InferSelectModel<typeof previewTargets>;
export type CreatePreviewTargetInput = PolicyOptional<Omit<InferInsertModel<typeof previewTargets>, 'id'>, 'pinned'> & { id?: string };
export type UpdatePreviewTargetInput = Partial<Omit<CreatePreviewTargetInput, 'createdAt' | 'executionId'>>;

// ─── Chat Sessions ────────────────────────────────────────────

export type PullRequestRecord = InferSelectModel<typeof pullRequests>;
export type PullRequestChatRecord = InferSelectModel<typeof pullRequestChats>;
export type PullRequestWatchRecord = InferSelectModel<typeof pullRequestWatches>;
export type TurnChangesRecord = InferSelectModel<typeof turnChanges>;
export type RestoreOperationRecord = InferSelectModel<typeof restoreOperations>;
export type CreateRestoreOperationInput = Omit<InferInsertModel<typeof restoreOperations>, 'createdAt' | 'updatedAt' | 'result' | 'conversation' | 'toldAt'>;
export type CreatePullRequestWatchInput = Omit<InferInsertModel<typeof pullRequestWatches>, 'createdAt' | 'updatedAt' | 'outcome'>;
export type ChatSessionRecord = InferSelectModel<typeof chatSessions>;
export type CreateChatSessionInput = PolicyOptional<Omit<InferInsertModel<typeof chatSessions>, 'id'>, 'status' | 'permissionMode'>;
export type UpdateChatSessionInput = Partial<Omit<CreateChatSessionInput, 'startedAt'>>;
export type ChatSessionType = ChatSessionRecord['type'];
export type ChatSessionStatus = ChatSessionRecord['status'];

export type ExternalSessionImportRecord = InferSelectModel<typeof externalSessionImports>;
export type CreateExternalSessionImportInput = PolicyOptional<Omit<InferInsertModel<typeof externalSessionImports>, 'id'>, 'status'>;
export type UpdateExternalSessionImportInput = Partial<Omit<CreateExternalSessionImportInput, 'createdAt'>>;

/**
 * A chat_session joined to its execution, with the execution's durable
 * git/worktree/PR state flattened onto the top level. This is the read
 * shape every consumer of worktree/branch/PR state uses
 * (`getChatSessionWithExecution`).
 */
export type ChatSessionWithExecution = ChatSessionRecord & {
  execution: ExecutionRecord | null;
  /**
   * The folder it works in on the home: its worktree, the agent's checkout
   * for Live and imported chats, or for a non-git agent the agent's folder
   * (derived, never stored). Null while a worktree is set up and elsewhere.
   */
  worktreePath: string | null;
  branchName: string | null;
  baseSha: string | null;
  prNumber: number | null;
  setupError: string | null;
  setupStartedAt: string | null;
  setupWarning: string | null;
  setupScriptStatus: 'running' | 'done' | 'failed' | null;
  setupScriptError: string | null;
  /** Where the execution runs. Null for a chat with no execution. */
  location: ExecutionLocation | null;
  /**
   * Its first message, cut to a title's length, while the chat has no title
   * of its own (`chatTitle`). Derived on read, never stored, and null once
   * there's a title or before anything was sent.
   */
  standInTitle?: string | null;
  /** Ri is making its title, so there's nothing to rename yet (`title-progress.ts`). */
  titleOnItsWay?: boolean;
  /**
   * The same for the chat this is a tab of, while that has no title: its
   * first tab's message. A blank tab opened beside it keeps the header.
   */
  chatStandIn?: { title: string; onItsWay: boolean } | null;
};

/**
 * Where an execution runs (docs/homes-spec.md §3.3, P3.1): its placement's
 * device, or the home's own. Shown on the execution by its stable name.
 */
export interface ExecutionLocation {
  deviceId: string;
  /** The device's name, as the person named it: MacBook, Mac Mini. Never a hostname or address. */
  name: string;
  isHome: boolean;
  /**
   * Elsewhere, the folder its device prepared for it, or null until it has.
   * The execution's own `worktreePath` is only ever a folder on the home.
   */
  folder: string | null;
}

// ─── Chat Events ──────────────────────────────────────────────

export type ChatEventRecord = WithCamelAttachments<InferSelectModel<typeof chatEvents>>;

// ─── Chat Refs ────────────────────────────────────────────────

export type ChatRefRecord = InferSelectModel<typeof chatRefs>;
export type CreateChatRefInput = PolicyOptional<Omit<InferInsertModel<typeof chatRefs>, 'id'>, 'hydrate'> & { id?: string };
export type UpdateChatRefInput = Partial<Omit<CreateChatRefInput, 'createdAt' | 'sessionId'>>;
export type ChatRefEntityType = ChatRefRecord['entityType'];
export type ChatRefCreatedBy = ChatRefRecord['createdBy'];
/**
 * Insert shape for `chat_events`. `id` is optional — `insertChatEvent`
 * mints a UUIDv7 when the caller doesn't provide one. Callers that
 * want client/server id parity (optimistic UI, replay-from-disk) pass
 * the id explicitly so both sides write the same row identity.
 */
export type CreateChatEventInput = WithCamelAttachments<Omit<InferInsertModel<typeof chatEvents>, 'id'>> & { id?: string };

/** App-level enum of `chat_events.source`. Stored as text — no DB CHECK. */
export type ChatEventSource =
  | 'user' | 'agent' | 'thinking' | 'tool_call' | 'tool_result'
  | 'system' | 'result' | 'rate_limit' | 'error' | 'recap'
  | 'background_task' | 'email_draft'
  | 'permission_request' | 'permission_response'
  | 'question_request' | 'question_response'
  // Integration actions that paused on "Ask first" (integrations/approval-events.ts):
  // the request renders as an approval card, the response records the user's
  // decision so the card reads correctly after a reload or restart.
  | 'approval_request' | 'approval_response'
  // Connecting accounts from chat (integrations/connection-requests.ts): the
  // request renders as a Connect card, the response records the user's answer.
  | 'connection_request' | 'connection_response'
  | 'auth_required'
  | 'cron' | 'unknown';

/** Outcome events bump `chat_sessions.last_outcome_event_at`. */
export const OUTCOME_SOURCES: ReadonlySet<ChatEventSource> = new Set([
  'agent',
  'result',
  'background_task',
  'email_draft',
]);

export type { StoredEmailDraft as EmailDraft } from '@/lib/db/schema';

/**
 * Permission modes for execution sessions. App-native vocabulary, decoupled
 * from any single harness. Each adapter translates a mode into native flags in
 * `src/lib/executor/permission-map.ts`.
 *
 * - `auto_all`   — auto-allow every tool, no prompts. Default for new sessions.
 * - `auto_edits` — auto-allow workspace edits; prompt for shell/network/other.
 * - `ask`        — prompt before every mutating tool. Reads run free.
 * - `plan`       — read-only: propose a plan, make no changes.
 *
 * AskUserQuestion always surfaces to the user regardless of mode.
 *
 * The values live in `src/lib/permissions/modes.ts` (a leaf module the schema
 * imports); `PermissionMode` stays derived from the schema column per the
 * types-from-schema rule, and `PERMISSION_MODES` is re-exported here so callers
 * keep importing both from `@/db/types`.
 */
export type PermissionMode = NonNullable<ChatSessionRecord['permissionMode']>;

export { PERMISSION_MODES } from '@/lib/permissions/modes';

/** Every effort a chat can run at. */
export type EffortLevel = NonNullable<ChatSessionRecord['effort']>;
/**
 * An effort that can be a default, or set on a schedule, a review or a chat an
 * agent starts. Persistent isn't one: its turn can run for a day, so a person
 * picks it for one chat at a time (docs/persistent-mode.md).
 */
export type DefaultEffortLevel = Exclude<EffortLevel, 'persistent'>;
export type ServiceTier = NonNullable<ChatSessionRecord['serviceTier']>;

export const DEFAULT_EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const satisfies readonly DefaultEffortLevel[];
export const EFFORT_LEVELS = [...DEFAULT_EFFORT_LEVELS, 'persistent'] as const satisfies readonly EffortLevel[];

// ─── Triggers ─────────────────────────────────────────────────

export type TriggerRecord = InferSelectModel<typeof triggers>;
export type CreateTriggerInput = PolicyOptional<Omit<InferInsertModel<typeof triggers>, 'id'>, 'concurrencyPolicy' | 'catchUpPolicy' | 'maxCatchUpRuns' | 'enabled'> & { id?: string };
export type UpdateTriggerInput = Partial<Omit<CreateTriggerInput, 'createdAt'>>;
export type TriggerKind = TriggerRecord['kind'];
export type TriggerTargetKind = TriggerRecord['targetKind'];
export type TriggerConcurrencyPolicy = TriggerRecord['concurrencyPolicy'];
export type TriggerCatchUpPolicy = TriggerRecord['catchUpPolicy'];
export type TriggerLastRunStatus = NonNullable<TriggerRecord['lastRunStatus']>;

// ─── Runs ─────────────────────────────────────────────────────

export type RunRecord = Omit<InferSelectModel<typeof runs>, 'resultOperationMessageId'>;
export type CreateRunInput = PolicyOptional<Omit<InferInsertModel<typeof runs>, 'id'>, 'status'> & { id?: string };
export type UpdateRunInput = Partial<Omit<CreateRunInput, 'createdAt' | 'queuedAt'>>;
export type RunStatus = RunRecord['status'];
export type RunTrigger = RunRecord['triggerKind'];

/** Trigger + its most recent run state, joined for the triggers list view. */
/**
 * A trigger as the action layer returns it: the row plus `provider`, its
 * `harness` under the name the create/update actions take it by.
 */
export type TriggerView = TriggerRecord & {
  provider: HarnessId;
};

// The schema's harness columns and `HarnessId` must name the same engines.
// Adding one without the other fails typecheck here instead of at a runtime
// boundary.
type SameMembers<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Expect<T extends true> = T;
export type HarnessColumnMatchesHarnessId = Expect<SameMembers<ChatSessionRecord['harness'], HarnessId>>;
export type HarnessColumnsMatchHarnessId = [
  Expect<SameMembers<TriggerRecord['harness'], HarnessId>>,
  Expect<SameMembers<RunRecord['harness'], HarnessId>>,
  Expect<SameMembers<HarnessSettingsRecord['harness'], HarnessId>>,
  Expect<SameMembers<NonNullable<UserStateRecord['defaultHarness']>, HarnessId>>,
  Expect<SameMembers<NonNullable<HarnessOperationRecord['replacementHarness']>, HarnessId>>,
];

export type TriggerWithLastRun = TriggerView & {
  lastRun: RunRecord | null;
};

// ─── Filters (query params) ──────────────────────────────────

export interface AreaFilter {
  status?: AreaStatus | 'all';
}

export interface TaskFilter {
  status?: TaskStatusFilter | TaskStatusFilter[];
  /** Only tasks last updated before this ISO date. */
  updatedBefore?: string;
  areaId?: string | null;
  workspaceId?: string | null;
  parentId?: string | null;
  energy?: Energy;
  /** In a team space: the member the tasks are assigned to. */
  assigneeMemberId?: string | null;
  /** In My Ri: `personal` for its own tasks only, or a connected team's id for that team's (docs/homes-spec.md §9.3). */
  source?: string | null;
  q?: string;
  limit?: number;
  offset?: number;
  orderBy?: string;
}

export interface NoteFilter {
  areaId?: string | null;
  workspaceId?: string | null;
  taskId?: string | null;
  status?: NoteStatus;
  /** `decision` lists decisions, `note` ordinary notes, including those from
   *  before kinds (docs/homes-spec.md §9.7). */
  kind?: NoteKind;
  /** The older way to ask for decisions: the same as `kind: 'decision'`.
   *  It contradicts `kind: 'note'`. */
  decisionsOnly?: boolean;
  limit?: number;
  offset?: number;
  orderBy?: string;
}

export interface StreamFilter {
  status?: StreamStatus;
  limit?: number;
  offset?: number;
}

// ─── Notifications (docs/integrations-email-and-notifier-spec.md §2) ──

export type NotificationChannelRecord = InferSelectModel<typeof notificationChannels>;
export type CreateNotificationChannelInput = PolicyOptional<Omit<InferInsertModel<typeof notificationChannels>, 'id'>, 'enabled'> & { id?: string };
export type UpdateNotificationChannelInput = Partial<Omit<CreateNotificationChannelInput, 'createdAt'>>;
export type NotificationChannelKind = NotificationChannelRecord['kind'];

export type WebPushSubscriptionRecord = InferSelectModel<typeof webPushSubscriptions>;
export type CreateWebPushSubscriptionInput = Omit<InferInsertModel<typeof webPushSubscriptions>, 'id'> & { id?: string };

export type NotificationDeliveryRecord = InferSelectModel<typeof notificationDeliveries>;
export type CreateNotificationDeliveryInput = PolicyOptional<Omit<InferInsertModel<typeof notificationDeliveries>, 'id'>, 'status'> & { id?: string };
export type NotificationDeliveryStatus = NotificationDeliveryRecord['status'];

// ─── Skill Usage ──────────────────────────────────────────────

export type SkillUsageRecord = InferSelectModel<typeof skillUsage>;

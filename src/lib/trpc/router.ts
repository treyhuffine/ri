import { coordinationRouter } from '@/lib/coordination/router';
import { externalAiRouter } from '@/lib/external-ai/router';
import { emailRouter } from '@/lib/email/router';
import { conversationIntegrationsRouter } from '@/lib/integrations/conversations/router';
import { chatSourcesRouter } from '@/lib/chat-sources/router';
import { connectedAppsRouter } from '@/lib/mcp-apps/router';
import { personalAppsRouter } from '@/lib/integrations/apps-router';
import { hubAppsRouter } from '@/lib/integrations/hub/router';
import { appBuildsRouter } from '@/lib/apps/router';
import { worktreesFolderRouter } from '@/lib/workspaces/worktrees-folder-router';
import { backupsRouter } from '@/lib/backups/router';
import { mcpSettingsRouter } from '@/lib/mcp-apps/settings-router';
import { appMentionsRouter } from '@/lib/mcp-apps/mentions-router';
import { integrationSourcesRouter } from '@/lib/integrations/sources/router';
import { toNoteListDTOs, toTaskListDTOs } from '@/lib/api/dto/entity-list';
import * as q from '@/lib/db/queries';
import { listRunningSessions } from '@/lib/executor/status-snapshot';
import { completeTaskForViewer, transitionTaskForViewer } from '@/lib/tasks/viewer-lifecycle';
import { TRPCError, type inferRouterInputs, type inferRouterOutputs } from '@trpc/server';
import { z } from 'zod/v4';
import { viewerProcedure as p, sharedProcedure as sp, sharedActionProcedure, homeOwnerProcedure, router } from './init';
import { homeColorInput } from '@/lib/home/home-color';
import { assertTeamAreaPatch, assertTeamNotePatch, assertTeamTaskPatch, requireBodyRevision, sharedCaller, teamWriteSource, versionMeta } from '@/lib/team/shared-work';
import { teamRouter } from '@/lib/team/router';
import { listTaskPublishedResults, publishTaskResult } from '@/lib/team/published-results';
import { internalRouters, taskProcedures } from './operation-router';
import * as s from './schemas';
import { terminalSubscriptions } from './terminal-subscription';
import { pageSubscriptions } from './page-subscription';
import { hasWebSocketRuntime, publishApplicationRouter } from './ws-runtime';
import { launchPluginEvaluation, pluginEvaluationStatus } from '@/lib/server/operations/plugins/evaluation';
import { accountChatCapture } from '@/lib/server/operations/plugins/account-chat';
import { chatWithPluginEvaluation } from '@/lib/server/operations/plugins/evaluation-chat';
import { evaluationChatInputSchema } from '@/lib/plugins/evaluation-contract';
import { accountEvaluationCatalog, accountEvaluationRpc, accountRpcSchema, endAccountEvaluation, launchAccountEvaluation } from '@/lib/server/operations/plugins/account-evaluation';
import { MAX_WORK_DAYS, getWorkRange, saveWorkReport } from '@/lib/work/service';
import { ONBOARDING_REPLY_MAX, ONBOARDING_STEPS } from '@/lib/onboarding/progress';
import { codeReviewRouter } from './code-review-router';
import { resultsRouter } from './results-router';
import { spacesRouter } from '@/lib/spaces/router';
import { completeSharedTask, transitionSharedTask, updateTaskWithShared } from '@/lib/spaces/commands';
import { LIFECYCLE_COMMANDS } from '@/lib/tasks/lifecycle';
import { resolveHomeContext } from '@/lib/home/context';
import { filePreviewsRouter } from '@/lib/files/router';
import { artifactsRouter } from '@/lib/sessions/artifacts-router';
import { messageQueueRouter } from '@/lib/sessions/message-queue-router';
import { goalRouter } from '@/lib/goals/goal-router';
import { messageRecallRouter } from '@/lib/sessions/message-recall-router';
import { turnChangesRouter } from '@/lib/turn-changes/router';
import { forksRouter } from '@/lib/forks/router';
import { startedChatsRouter } from '@/lib/sessions/started-chats-router';
import { resolveHomeExecutionChoices } from '@/lib/home/execution-choices';
import { isTeamAuthority } from '@/lib/home/authority';
import { SCRATCHPAD_BASE_MAX_LENGTH, SCRATCHPAD_MAX_LENGTH, ScratchpadTooLongError } from '@/lib/scratchpad/merge';
import { feedbackRouter } from '@/lib/feedback/router';
import { searchIndexRouter } from '@/lib/embeddings/router';
import { browserViewRouter } from '@/lib/browser/viewer-router';
import { voiceRouter } from '@/lib/voice/router';

/** A run of days for the work view (docs/work-view.md). */
const workRangeInput = z.object({
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'start must be YYYY-MM-DD'),
  days: z.number().int().min(1).max(MAX_WORK_DAYS),
}).strict();

const onboardingStep = z.enum(ONBOARDING_STEPS);
// Relayed only by a connected home, derived from its authenticated actor.
const actorSource = z.enum(['ai', 'system']).optional();
const chatId = z.string().min(1).max(64);

function required<T>(value: T | null | undefined, entity: string): T {
  if (value == null) throw new TRPCError({ code: 'NOT_FOUND', message: `${entity} not found` });
  return value;
}

/** The scratchpad is private planning, which a team's Home never holds. */
function personalOnly() {
  if (isTeamAuthority()) throw new TRPCError({ code: 'FORBIDDEN', message: 'Your scratchpad lives in your own Ri.' });
}

/** A query-layer ordering refusal, as the matching tRPC error. */
function orderingError(err: unknown): never {
  if (err instanceof q.TaskReorderError) {
    const code = err.code === 'not_found' ? 'NOT_FOUND' : err.code === 'conflict' ? 'CONFLICT' : 'BAD_REQUEST';
    throw new TRPCError({ code, message: err.message, cause: err });
  }
  throw err;
}

/** A shared task in My Ri (it has a team), or null. */
function sharedTaskIn(id: string) {
  const task = q.getTask(id);
  return task?.sourceTeamId ? task : null;
}

const editContent = sharedActionProcedure('editContent');
export const appRouter = router({
  conversationIntegrations: conversationIntegrationsRouter,
  homeContext: sp.query(({ ctx }) => resolveHomeContext(ctx.key)),
  /** This Home's own color (src/lib/home/home-color.ts): My Ri's at home, the team's for everyone in a team. */
  setHomeColor: homeOwnerProcedure.input(z.object({ color: homeColorInput }).strict()).mutation(({ input }) => ({ color: q.setHomeColor(input.color).color })),
  homeExecutionChoices: sp.query(({ ctx }) => resolveHomeExecutionChoices(ctx.key)),
  coordination: coordinationRouter,
  feedback: feedbackRouter,
  searchIndex: searchIndexRouter,
  browserView: browserViewRouter,
  voice: voiceRouter,
  filePreviews: filePreviewsRouter,
  artifacts: artifactsRouter,
  // A chat's queue of messages waiting for their turn (docs/message-queue.md).
  messageQueue: messageQueueRouter,
  // The goal a chat works toward (docs/goals.md).
  goals: goalRouter,
  messageRecall: messageRecallRouter,
  startedChats: startedChatsRouter,
  turnChanges: turnChangesRouter,
  forks: forksRouter,
  email: emailRouter,
  externalAi: externalAiRouter,
  chatSources: chatSourcesRouter,
  connectedApps: connectedAppsRouter,
  personalApps: personalAppsRouter,
  hubApps: hubAppsRouter,
  appBuilds: appBuildsRouter,
  // Where new chats' worktrees go on this computer (Settings, This computer).
  worktreesFolder: worktreesFolderRouter,
  // Nightly backups and where they go (Settings, Backups, docs/backups.md).
  backups: backupsRouter,
  mcpSettings: mcpSettingsRouter,
  appMentions: appMentionsRouter,
  // Managed connection sources (Composio) and their accounts (docs/connector-service-spec.md).
  integrationSources: integrationSourcesRouter,
  ...internalRouters,
  results: resultsRouter,
  codeReview: codeReviewRouter,
  // A personal home's teams (docs/homes-spec.md §9.3, P7).
  spaces: spacesRouter,
  // How the client reaches the server: every signed-in caller's, a team's members included.
  transport: router({
    capabilities: sp.query(() => ({ websocket: hasWebSocketRuntime() })),
    ping: sp.query(() => ({ now: Date.now() })),
  }),
  terminals: terminalSubscriptions,
  live: pageSubscriptions,
  // The main chat's first-run conversation, step by step, on the home
  // (src/lib/onboarding/progress.ts, docs/main-chat-onboarding.md). Each
  // returns the user state it leaves, which the client caches.
  onboardingProgress: router({
    show: p.input(z.object({ step: onboardingStep, chatId }).strict()).mutation(({ input }) => required(q.showOnboardingStep(input), 'User state')),
    record: p.input(z.object({
      step: onboardingStep,
      status: z.enum(['answered', 'skipped']),
      reply: z.string().max(ONBOARDING_REPLY_MAX).optional(),
      chatId,
    }).strict()).mutation(({ input }) => required(q.recordOnboardingStep(input), 'User state')),
    finish: p.input(z.object({ skipped: z.boolean(), chatId: chatId.optional() }).strict()).mutation(({ input }) => required(q.finishOnboarding(input), 'User state')),
    moveChat: p.input(z.object({ from: chatId, to: chatId }).strict()).mutation(({ input }) => required(q.moveOnboardingChat(input), 'User state')),
  }),
  pluginEvaluation: router({
    status: p.query(() => pluginEvaluationStatus()),
    launch: p.input(z.object({ parentOrigin: z.string().url(), example: z.enum(['excalidraw', 'flint', 'buildings', 'tldraw']).optional() }).strict()).mutation(({ input }) => launchPluginEvaluation(input.parentOrigin, input.example)),
    chat: p.input(evaluationChatInputSchema).mutation(({ input, ctx }) => chatWithPluginEvaluation(input, ctx.key!.apiKeyId)),
    accounts: p.query(() => accountEvaluationCatalog()),
    launchAccount: p.input(z.object({ parentOrigin: z.string().url(), serverId: z.string().min(1) }).strict()).mutation(({ input, ctx }) => launchAccountEvaluation(input.parentOrigin, input.serverId, ctx.key!.apiKeyId)),
    accountRpc: p.input(accountRpcSchema).mutation(({ input, ctx }) => accountEvaluationRpc(input, ctx.key!.apiKeyId)),
    accountChatCapture: p.input(z.object({ ticket: z.uuid(), retryApproval: z.boolean().optional() }).strict()).mutation(({ input, ctx }) => accountChatCapture(input.ticket, ctx.key!.apiKeyId, input.retryApproval)),
    endAccount: p.input(z.object({ handle: z.uuid() }).strict()).mutation(({ input, ctx }) => endAccountEvaluation(input.handle, ctx.key!.apiKeyId)),
  }),
  // Shared with a team space's members (src/lib/team/shared-work.ts): the
  // same records and queries, acting as the member, on shared fields only.
  tasks: router({
    ...taskProcedures,
    list: sp.input(s.taskFilterSchema.optional()).query(({ input }) => toTaskListDTOs(q.listTasks(input))),
    get: sp.input(s.entityIdSchema).query(({ input }) => required(q.getTask(input.id), 'Task')),
    // A person's own state, never a shared record's. Said by the page showing
    // it, since a window reads a record again whenever it changes.
    viewed: p.input(s.entityIdSchema).mutation(({ input }) => { q.markTaskViewed(input.id); }),
    create: editContent.input(s.createTaskSchema).mutation(({ input, ctx }) => {
      const caller = sharedCaller(ctx.key);
      if (!caller.team) return q.createTask(input);
      assertTeamTaskPatch(input, 'create');
      return q.createTask(input, undefined, versionMeta(caller));
    }),
    update: editContent.input(s.entityIdSchema.extend({ patch: s.updateTaskSchema, expectedSourceMemberId: z.string().min(1).optional(), expectedBodyRevision: z.number().int().nonnegative().optional(), actorSource })).mutation(async ({ input, ctx }) => {
      const caller = sharedCaller(ctx.key);
      const source = teamWriteSource(ctx.key, input.actorSource);
      // A shared task in My Ri: its shared fields go to its team, the rest
      // is private planning written here (docs/homes-spec.md §9.4, P7.3).
      const shared = caller.team ? null : sharedTaskIn(input.id);
      if (shared) return updateTaskWithShared(shared, input.patch, versionMeta(caller), { expectedBodyRevision: input.expectedBodyRevision, expectedSourceMemberId: input.expectedSourceMemberId });
      if (caller.team) assertTeamTaskPatch(input.patch, 'update');
      requireBodyRevision(caller, input.patch, input.expectedBodyRevision);
      return required(q.updateTask(input.id, input.patch, versionMeta(caller, source), { expectedBodyRevision: input.expectedBodyRevision }), 'Task');
    }),
    delete: sp.input(s.entityIdSchema).mutation(({ input, ctx }) => {
      const caller = sharedCaller(ctx.key);
      // Shared work is archived, not deleted, except by the team's owner.
      if (caller.team && !caller.capabilities.deletePermanently) throw new TRPCError({ code: 'FORBIDDEN', message: "Archive it instead. Only the team's owner can delete shared work." });
      if (!q.deleteTask(input.id)) throw new TRPCError({ code: 'NOT_FOUND', message: 'Task not found' });
    }),
    complete: editContent.input(s.completeSchema.extend({ actorSource })).mutation(({ input: { id, actorSource, ...opts }, ctx }) => {
      const caller = sharedCaller(ctx.key);
      const source = teamWriteSource(ctx.key, actorSource);
      const shared = caller.team ? null : sharedTaskIn(id);
      if (shared) return completeSharedTask(shared, opts);
      return completeTaskForViewer(id, opts, caller.team ? { memberId: caller.memberId, source } : undefined);
    }),
    commandRecorded: sp.input(z.object({ id: z.string().min(1), idempotencyKey: z.string().min(1), command: z.enum(LIFECYCLE_COMMANDS) }).strict()).query(({ input, ctx }) => {
      if (!sharedCaller(ctx.key).team) throw new TRPCError({ code: 'FORBIDDEN' });
      return q.hasLifecycleCommand(input.id, input.idempotencyKey, input.command);
    }),
    transition: editContent.input(s.transitionSchema.extend({ actorSource })).mutation(({ input: { id, command, actorSource, ...opts }, ctx }) => {
      const caller = sharedCaller(ctx.key);
      const source = teamWriteSource(ctx.key, actorSource);
      const shared = caller.team ? null : sharedTaskIn(id);
      if (shared) return transitionSharedTask(shared, command, opts);
      return transitionTaskForViewer(id, command, opts, caller.team ? { memberId: caller.memberId, source } : undefined);
    }),
    reorder: editContent.input(s.entityIdSchema.extend({ prevId: z.string().nullable().optional(), nextId: z.string().nullable().optional() })).mutation(({ input }) => q.reorderTaskInLane(input.id, input.prevId ?? null, input.nextId ?? null)),
    // Rank belongs to the data Home. Projections keep a separate private rank.
    rank: editContent.input(s.entityIdSchema.extend({ rank: z.number().int().min(1) })).mutation(({ input }) => {
      return q.rankTask(input.id, input.rank).catch(orderingError);
    }),
    executions: p.input(s.entityIdSchema).query(({ input }) => q.getTaskExecutions(input.id).map(({ id, label, status }) => ({ id, label, status }))),
    // A team's published results (docs/homes-spec.md §9.5): a member shares
    // a chosen summary, link or files. A personal home has none.
    publishResult: editContent.input(s.publishTaskResultSchema).mutation(({ input, ctx }) => {
      const caller = sharedCaller(ctx.key);
      if (!caller.team) throw new TRPCError({ code: 'FORBIDDEN', message: 'Results are published to a team.' });
      return publishTaskResult({ ...input, memberId: caller.memberId });
    }),
    publishedResults: sp.input(z.object({ taskId: z.string().min(1).max(100) }).strict()).query(({ input, ctx }) =>
      sharedCaller(ctx.key).team ? listTaskPublishedResults(input.taskId) : [],
    ),
    counts: sp.input(z.object({ areaId: z.string().nullable().optional(), source: z.string().nullable().optional(), assigneeMemberId: z.string().nullable().optional() }).strict().optional()).query(({ input }) => q.getTaskStatusCounts({ areaId: input?.areaId || undefined, source: input?.source || undefined, assigneeMemberId: input?.assigneeMemberId || undefined })),
    attention: sp.input(z.object({ ids: z.array(z.string().min(1)).max(200) }).strict()).query(({ input }) => q.getTasksAttentionSignals(input.ids, new Set(listRunningSessions()))),
    deadlines: p.input(z.object({ withinDays: z.number().int().min(0).max(60).optional() }).strict().optional()).query(({ input }) => q.getDeadlineTasks(input)),
  }),
  notes: router({
    list: sp.input(s.noteFilterSchema.optional()).query(({ input }) => toNoteListDTOs(q.listNotes(input))),
    get: sp.input(s.entityIdSchema).query(({ input }) => required(q.getNote(input.id), 'Note')),
    viewed: p.input(s.entityIdSchema).mutation(({ input }) => { q.markNoteViewed(input.id); }),
    create: editContent.input(s.createNoteSchema).mutation(({ input, ctx }) => {
      const caller = sharedCaller(ctx.key);
      if (!caller.team) return q.createNote(input);
      assertTeamNotePatch(input);
      return q.createNote(input, undefined, versionMeta(caller));
    }),
    update: editContent.input(s.entityIdSchema.extend({ patch: s.updateNoteSchema, expectedBodyRevision: z.number().int().nonnegative().optional() })).mutation(({ input, ctx }) => {
      const caller = sharedCaller(ctx.key);
      if (caller.team) assertTeamNotePatch(input.patch);
      requireBodyRevision(caller, input.patch, input.expectedBodyRevision);
      return required(q.updateNote(input.id, input.patch, versionMeta(caller), { expectedBodyRevision: input.expectedBodyRevision }), 'Note');
    }),
    delete: sp.input(s.entityIdSchema).mutation(({ input, ctx }) => {
      const caller = sharedCaller(ctx.key);
      if (caller.team && !caller.capabilities.deletePermanently) throw new TRPCError({ code: 'FORBIDDEN', message: "Archive it instead. Only the team's owner can delete shared work." });
      if (!q.deleteNote(input.id)) throw new TRPCError({ code: 'NOT_FOUND', message: 'Note not found' });
    }),
  }),
  // The person's own scratchpad (docs/scratchpad.md). Private planning, so
  // only a personal Home has one, and only its viewer reads or writes it.
  scratchpad: router({
    get: p.query(() => { personalOnly(); return q.getScratchpad(); }),
    save: p.input(z.object({ body: z.string().max(SCRATCHPAD_MAX_LENGTH), base: z.string().max(SCRATCHPAD_BASE_MAX_LENGTH) }).strict())
      .mutation(({ input }) => {
        personalOnly();
        try {
          return q.saveScratchpad(input.body, input.base);
        } catch (error) {
          // Refused, not failed: the editor keeps its typing and says why, without retrying.
          if (error instanceof ScratchpadTooLongError) throw new TRPCError({ code: 'CONFLICT', message: error.message });
          throw error;
        }
      }),
  }),
  work: router({
    range: p.input(workRangeInput).query(({ input }) => getWorkRange(input)),
    saveReport: p.input(workRangeInput).mutation(({ input }) => saveWorkReport(input)),
  }),
  // A team's Areas organize its shared work. They grant nothing (§9.1).
  areas: router({
    list: sp.input(s.areaFilterSchema.optional()).query(({ input }) => q.listAreas(input)),
    get: sp.input(s.entityIdSchema).query(({ input }) => required(q.getArea(input.id), 'Area')),
    create: editContent.input(s.createAreaSchema).mutation(({ input, ctx }) => {
      if (sharedCaller(ctx.key).team) assertTeamAreaPatch(input);
      return q.createArea(input);
    }),
    update: editContent.input(s.entityIdSchema.extend({ patch: s.updateAreaSchema })).mutation(({ input, ctx }) => {
      if (sharedCaller(ctx.key).team) assertTeamAreaPatch(input.patch);
      return required(q.updateArea(input.id, input.patch), 'Area');
    }),
  }),
  team: teamRouter,
});
publishApplicationRouter(appRouter);
export type AppRouter = typeof appRouter;
export type RouterInputs = inferRouterInputs<AppRouter>;
export type RouterOutputs = inferRouterOutputs<AppRouter>;

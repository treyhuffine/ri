import { browserHandedBack, browserRequest, backgroundWork, liveTaskIds, planState, planInProgress, planWork, timerWork, coordinationDeliveryExample, SENDER_CHAT_ID, RECEIVER_CHAT_ID, GALLERY_UNCOMMITTED_FILES, GALLERY_FORM_SCHEMA, approvals, CHAT_ID, connectionResponse, CONNECTION_VIEW, DRAFT_ID, emailDraft, event, HANDOFF, HANDOFF_COMMIT, HANDOFF_DECISION, HANDOFF_EARLIER, HANDOFF_EARLIER_ID, HANDOFF_FINDINGS, HANDOFF_REVIEW, HTML_DOCUMENT, mentionExample, NOW, pendingInput, RECORD_ID, VERSIONS } from './fixtures';
import type { ChatEventRecord, EmailDraft, ModelFavorite, WorkResultDecisionRecord } from '@/db/types';
import { changeMessage, EARLIER_CHAT_ID, forkEvents, TurnChangesHome, turnChangesEvents } from './turn-changes-home';
import type { ChatUiExampleId } from './catalog';
import { DEMO_AUDIO, DEMO_VIDEO } from '@/test/fixtures/media';
import { ApiError } from '@/lib/api/client';
import { decodePlan, isPlanRow } from '@/lib/executions/plan';

/** An independent in-memory Home for a single sandboxed example. Never calls a real API. */
export class GalleryRuntime {
  email: EmailDraft;
  events: ChatEventRecord[] = [];
  pending;
  logs: string[] = [];
  private revision = 0;
  private coordination: ReturnType<typeof coordinationDeliveryExample>;
  private held: boolean;
  private coordinationPolicy: 'ask' | 'allow' = 'ask';
  private coordinationChatPolicy: 'ask' | 'allow' | null = null;
  private modelFavorites: ModelFavorite[] = [];
  private listeners = new Set<() => void>();
  private decisions: WorkResultDecisionRecord[] = [];
  private versionRows = VERSIONS;
  private reviewCancelled = false;

  /** Another agent's review of the example handoff, running or done. Nothing runs. */
  private galleryReviews() {
    const returned = this.state === 'returned';
    const done = this.state === 'reviewed' || returned;
    if (!done && this.state !== 'reviewing') return [];
    return [{ id: 'gallery-review', createdAt: NOW, updatedAt: NOW, userId: 'local', resultId: RECORD_ID, actorSessionId: returned ? CHAT_ID : null, statusReason: this.reviewCancelled ? 'user_cancelled' : null, reviewerSessionId: null,
      status: done ? 'completed' : this.reviewCancelled ? 'cancelled' : 'running', report: done ? HANDOFF_REVIEW : null,
      provenance: { method: 'fresh_session', independence: 'observed' }, scope: { requested: {}, observed: done ? {} : null }, selection: { harness: 'claude', model: 'opus', variant: null, effort: 'high' } }] as never[];
  }
  private formStatus: 'open' | 'accepted' | 'declined' | 'expired' = 'open';
  private formAgain: Record<string, unknown> | null = null;
  private autoMode = false;
  /** Chats archived in this example. Archive chat and Reopen change only this. */
  private archived = new Set<string>();
  /** The message queue example's queue and usage limit (docs/send-later.md), timed from when the page opened. */
  private queue = galleryQueue(this.example, this.state);
  private turnChanges: TurnChangesHome | null = null;
  /** What the changed message example's chat said before. */
  private replaced: ChatEventRecord[] = [];
  constructor(readonly example: ChatUiExampleId, readonly state: string, readonly resource?: unknown) {
    this.coordination = coordinationDeliveryExample(state);
    if (example === 'chat-messages' && state === 'reply-archived') this.archived.add(RECEIVER_CHAT_ID);
    this.held = state === 'held';
    this.email = emailDraft(state);
    if (example === 'server-form' && ['accepted', 'declined', 'expired'].includes(state)) this.formStatus = state as typeof this.formStatus;
    this.pending = pendingInput(example, state);
    if (example === 'approvals') {
      this.events = approvals(state);
      if (state === 'approved') this.events.push(event('approval_response', { toolInput: { outcome: 'approve', approvalIds: ['gallery-approval'] } }));
    }
    if (example === 'activity' && state === 'background') this.events = backgroundWork();
    if (example === 'activity' && state === 'plan') this.events = planWork();
    if (example === 'activity' && ['plan-working', 'plan-needs-you', 'plan-stopped'].includes(state)) this.events = planInProgress(state);
    if (example === 'activity' && state === 'timer') this.events = timerWork();
    if (example === 'connections') {
      this.events = [event('connection_request', { toolInput: CONNECTION_VIEW })];
      if (state === 'connected') this.events.push(connectionResponse('allowed'));
    }
    if (example === 'browser-request') {
      this.events = [browserRequest()];
      if (state === 'handed-back') this.events.push(browserHandedBack());
    }
    if (example === 'turn-changes' || example === 'forks' || example === 'message-edits') {
      this.events = example === 'forks' ? forkEvents(state) : turnChangesEvents(state);
      this.turnChanges = new TurnChangesHome(state, this.events);
      if (state === 'changed') this.replaced = changeMessage(this.events, 'two-ask', 'two-changed', 'Start weeks on the day set in the calendar settings.');
    }
    if (state === 'accepted') this.recordDecision('accepted');
  }
  /** The browser opens beside the chat. Here there's no browser, so it comes straight back. */
  browserOpened = () => {
    if (this.events.length > 1) return;
    this.events.push(browserHandedBack());
    this.changed('Example browser opened and handed back. No site was visited');
  };
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private queueSnapshot() { return { messages: [...this.queue.messages], limit: this.queue.limit }; }
  snapshot = () => this.revision;
  /** For an action the example can only describe. */
  describe = (label: string) => this.changed(label);
  private changed(label: string) {
    this.logs = [...this.logs.slice(-4), label];
    this.revision++;
    for (const listener of this.listeners) listener();
  }
  private recordDecision(disposition: WorkResultDecisionRecord['disposition'], note?: string) {
    this.decisions.unshift({ id: `decision-${this.decisions.length}`, createdAt: NOW, updatedAt: NOW, resultId: RECORD_ID, requestHash: 'gallery', userId: 'local', disposition, actorSource: 'human', actorUserId: 'local', actorMemberId: null, actorSessionId: null, note: note ?? null, context: null, attachments: [], feedbackSessionId: CHAT_ID, feedbackMessageId: null });
  }
  async invoke(path: string, value: unknown): Promise<unknown> {
    const input = (value ?? {}) as Record<string, unknown>;
    const body = (input.body ?? {}) as Record<string, unknown>;
    if (this.turnChanges && path.startsWith('turnChanges.')) return this.turnChanges.invoke(path, input, (label) => this.changed(label));
    if (path === 'coordination.delivery') return this.coordination;
    if (path === 'coordination.state') return { unrestricted: this.state === 'manager', active: {chatIds: ['active','held'].includes(this.state) || this.coordination.status === 'queued' ? [SENDER_CHAT_ID] : [], starting:false, assignmentsWaiting:this.held ? 1 : 0}, scopes: {chat:CHAT_ID,execution:null,agent:null,global:'1'}, incoming: {}, assignmentsWaiting:this.held ? 1 : 0, policy: this.coordinationChatPolicy ?? this.coordinationPolicy, source: this.coordinationChatPolicy ? 'chat' : 'global', levels: [{source:'chat',value:this.coordinationChatPolicy},{source:'execution',value:null},{source:'agent',value:null},{source:'global',value:this.coordinationPolicy}], heldAt: this.held ? NOW : null, pending: this.held ? 5 : 0, approvals: this.state === 'approval' && this.coordination.status === 'awaiting_approval' ? [{...this.coordination,destinationName:'Research',launchOptions:null}] : [] };
    if (path === 'coordination.defaults') return { global: this.coordinationPolicy };
    if (path === 'coordination.hold') { this.held = !!input.held; this.changed(this.held ? 'Incoming messages paused for the example chat' : 'Incoming messages resumed. No real agent started'); return { held: this.held }; }
    if (path === 'coordination.policy') { if (input.scope === 'chat') this.coordinationChatPolicy = input.policy === 'allow' ? 'allow' : input.policy === 'ask' ? 'ask' : null; else this.coordinationPolicy = input.policy === 'allow' ? 'allow' : 'ask'; this.changed('Example coordination preference saved'); return {saved:true}; }
    if (path === 'coordination.decide') { this.coordination = {...this.coordination,status:input.decision === 'deny' ? 'denied' : 'queued'}; if(input.decision === 'always') this.coordinationChatPolicy = 'allow'; this.changed('Example send decision saved. Nothing was sent'); return this.coordination; }
    if (path === 'coordination.targets') return [{id:'gallery-long-chat',label:'UnbrokenTitle'.repeat(24),workspaceId:'gallery-long-agent',agentName:'An unusually long agent name '.repeat(12),harness:'claude',lastActivityAt:NOW,updatedAt:NOW},{id:SENDER_CHAT_ID,label:'Review date handling',workspaceId:RECORD_ID,agentName:'Research',harness:'claude',lastActivityAt:NOW,updatedAt:NOW}].filter(chat => (!input.workspaceId || input.workspaceId === chat.workspaceId) && (!input.search || `${chat.label} ${chat.agentName}`.toLowerCase().includes(String(input.search).toLowerCase())));
    if (path === 'coordination.forward') { this.changed('Example message shared. No real chat was created'); return {...this.coordination,requestId:null,kind:'message',senderKind:'human',status:'queued'}; }
    if (path === 'workspaces.list') return [{id:RECORD_ID,name:'Research',status:'active'}, ...(this.example === 'coordination' ? [{id:'gallery-long-agent',name:'An unusually long agent name '.repeat(12),status:'active'}] : [])];
    if (path === 'harness.modelsGet') {
      const provider = String((input.query as { provider?: string })?.provider ?? 'claude');
      const id = `example-${provider}`;
      return { models: [{ id, label: `Example ${provider} model`, supportedEfforts: provider === 'claude' || provider === 'codex' ? ['low', 'medium', 'high'] : [], defaultEffort: 'medium' }], enabledModelIds: [id], source: 'config' };
    }
    if (path === 'harness.recentModelsGet') return { models: [{ harness: 'claude', model: 'example-claude', usedAt: Date.parse(NOW) }, { harness: 'codex', model: 'example-codex', usedAt: Date.parse(NOW) - 60_000 }] };
    if (path === 'harness.modelFavoritesGet') return { favorites: this.modelFavorites };
    if (path === 'harness.modelFavoritesPut') {
      const { harness, modelId, favorite } = input.body as ModelFavorite & { favorite: boolean };
      this.modelFavorites = [...this.modelFavorites.filter(item => item.harness !== harness || item.modelId !== modelId), ...(favorite ? [{ harness, modelId }] : [])];
      return { favorites: this.modelFavorites };
    }
    if (path === 'harness.authPost') return {binary:{installed:true},hasSubscription:true,identity:{email:'sam@example.com'}};
    if (path === 'email.accounts') return [{ id: 'gallery-gmail', provider: 'google', label: 'sam@example.com' }, { id: 'gallery-outlook', provider: 'microsoft', label: 'sam@work.example.com' }];
    if (path === 'email.get') return { id: DRAFT_ID, sessionId: CHAT_ID, draft: this.email };
    if (path === 'email.update') {
      if (input.expectedRevision !== this.email.revision) throw new Error('This example changed. Review it before saving');
      this.email = { ...this.email, ...input.patch as Partial<EmailDraft>, revision: this.email.revision + 1 };
      this.changed('Example draft saved');
      return { id: DRAFT_ID, sessionId: CHAT_ID, draft: this.email };
    }
    if (path === 'email.send' || path === 'email.discard') {
      this.email = { ...this.email, revision: this.email.revision + 1, status: path === 'email.send' ? 'sent' : 'discarded', sentAt: NOW, fromLabel: this.email.connectionId === 'gallery-outlook' ? 'sam@work.example.com' : 'sam@example.com' };
      this.changed(path === 'email.send' ? 'Simulated send complete. No email was sent' : 'Example draft discarded');
      return { id: DRAFT_ID, sessionId: CHAT_ID, draft: this.email };
    }
    if (path === 'sessions.eventsGet') return [...((input.params as { id?: string })?.id === EARLIER_CHAT_ID ? this.replaced : this.events)];
    if (path === 'sessions.deliveriesGet') return {};
    if (path === 'connectedApps.forms.forView') return [];
    if (path === 'sessions.prGet') return this.example === 'handoffs'
      // The handoff's commit is the PR's head, so the card shows its live checks on the PR button.
      ? { pr: { number: 81, url: 'https://github.com/example/ri/pull/81', state: 'OPEN', headSha: HANDOFF_COMMIT, mergeable: 'MERGEABLE', checks: { state: 'passing', passed: 4, failed: 0, pending: 0 }, reviewDecision: null, autoMergeEnabled: false, outOfDate: false } } as never
      : { pr: null };
    if (path === 'filePreviews.read') {
      const file = String(input.path ?? input.fileName ?? '');
      const info = { name: file, size: 4096, mime: 'application/octet-stream' };
      if (file === 'demo.webm') return { ...info, kind: 'video', url: DEMO_VIDEO };
      if (file === 'memo.wav') return { ...info, kind: 'audio', url: DEMO_AUDIO };
      if (file === 'broken.mov') return { ...info, kind: 'video', url: 'data:video/quicktime;base64,AAAA' };
      if (file === 'budget.xlsx' || file === 'data.csv') return { ...info, kind: 'table', sheets: [{ name: 'Inventory', rows: [['Item', 'Quantity'], ['Widget', '5'], ['Bracket', '12']] }, { name: 'Empty', rows: [] }], truncated: false, ...(file.endsWith('.csv') ? { source: 'Item,Quantity\nWidget,5\nBracket,12' } : {}) };
      if (file === 'review.docx') return { ...info, kind: 'document', html: '<h1>Friday review</h1><p>A little more <strong>focus</strong>.</p><ul><li>Review the dashboard</li><li>Choose the next step</li></ul><table><tr><th>Decision</th><th>Owner</th></tr><tr><td>Ship the preview</td><td>Alex</td></tr></table>' };
      if (file === 'review.pptx') return { ...info, kind: 'slides', slides: [{ title: 'Slide 1', text: 'Friday review\n\nChoose what ships next.' }, { title: 'Slide 2', text: 'Next steps\n\nReview the dashboard\nAssign follow-ups' }], truncated: false };
      if (file === 'files.zip' || file === 'files.tgz') return { ...info, kind: 'archive', entries: [{ name: 'docs/', size: 0, directory: true }, { name: 'docs/review.md', size: 1024, directory: false }, { name: 'data.csv', size: 256, directory: false }], truncated: false };
      if (file === 'gallery-agenda.txt') return { ...info, kind: 'text', content: 'Friday review\n\n1. Look at the new dashboard\n2. Decide what ships next\n3. Assign the follow-ups', markdown: false };
      return { ...info, kind: 'file', reason: 'No preview is available for this file type. Download it to open it.' };
    }
    if (path === 'sessions.fileGet' && (input.query as { path?: string })?.path === 'review-plan.html') return { path: 'review-plan.html', content: HTML_DOCUMENT, encoding: 'utf8', mime: 'text/html', size: HTML_DOCUMENT.length, isBinary: false, tooLarge: false };
    if (path === 'sessions.fileGet' && this.example === 'text-files') {
      const file = (input.query as { path?: string })?.path;
      if (file === 'missing.md') throw new Error('File not found: missing.md');
      if (file === 'large.md') return { path: file, content: null, encoding: 'utf8', mime: 'text/markdown', size: 2 * 1024 * 1024, isBinary: false, tooLarge: true };
      if (file === 'binary.txt') return { path: file, content: null, encoding: 'base64', mime: 'text/plain', size: 100, isBinary: true, tooLarge: false };
      const content = file === 'friday-review.md' ? '# Friday review\n\nA little more **focus**.\n\n- Review the dashboard\n- Choose the next step\n\n[The website](https://example.com/review)'
        : file === 'example.ts' ? 'export const nextStep = "Review the dashboard";\n' : null;
      if (content !== null) return { path: file, content, encoding: 'utf8', mime: file?.endsWith('.md') ? 'text/markdown' : 'application/javascript', size: content.length, isBinary: false, tooLarge: false };
    }
    if (path === 'sessions.pendingInputGet') return this.pending;
    if (path === 'sessions.restartPost') { this.changed('Example chat restarted. No harness stopped'); return { ok: true }; }
    if (path === 'sessions.runtimeStatusGet') {
      const live = liveTaskIds(this.events);
      return { needsYou: !!planState(this.example, this.state)?.needsYou, running: this.pending.length > 0 || !!planState(this.example, this.state)?.running, backgroundTasks: live.length > 0, backgroundTaskIds: live, canStop: true, activeTurnId: null };
    }
    if (path === 'sessions.planGet') {
      // The example's latest checklist. Its examples never close one.
      const row = this.events.filter(isPlanRow).at(-1);
      const plan = row && decodePlan(row.raw);
      return { plan: row && plan ? { at: row.createdAt, ...plan } : null };
    }
    if (path === 'sessions.pendingInputRequestIdPost') {
      this.pending = [];
      if (body.enableAutoMode) this.autoMode = true;
      this.changed(body.enableAutoMode ? 'Auto enabled for the example chat. No real permissions changed' : body.answers ? `Example answer: ${Object.values(body.answers as object).join(' · ')}` : body.allow ? 'Example permission allowed' : 'Example permission declined');
      return { ok: true };
    }
    if (path === 'sessions.get') {
      const id = String((input.params as { id?: string })?.id ?? CHAT_ID);
      if (this.example === 'chat-messages' && this.state === 'deleted' && id === SENDER_CHAT_ID) throw Object.assign(new Error('Chat not found'), { status: 404 });
      const label = id === SENDER_CHAT_ID
        ? this.state === 'long' ? 'Finish bounded full-date GEX runner and dated RUT input verification before the production handoff' : 'Prepare the runner handoff'
        : 'Review date handling';
      return { id, permissionMode: this.example === 'permissions' && !this.autoMode ? 'ask' : 'auto_all', prePlanMode: null, type: this.example === 'chat-messages' ? 'execution' : 'coordinator', status: this.archived.has(id) ? 'archived' : 'active', harness: 'claude', execution: null, surfaceKind: null, workspaceId: ['chat-messages', 'html', 'add-menu', 'browser-request'].includes(this.example) ? RECORD_ID : null, scratchPad: '', userId: 'local',
        // What each plan box example's agent said when it ended its turn, as its status line would.
        turnStatus: typeof planState(this.example, this.state)?.needsYou === 'boolean' ? { line: planState(this.example, this.state)!.needsYou ? 'Pick how all-day events should move' : 'Waiting on the work it started, nothing needed', needsYou: planState(this.example, this.state)!.needsYou, effort: null, unblocks: null, at: new Date().toISOString() } : null,
        label: this.example === 'chat-messages' ? label : this.example === 'coordination' && id === SENDER_CHAT_ID ? 'Review date handling across every market calendar before the next scheduled run and confirm all source dates against the bounded historical runner' : 'Gallery conversation', createdAt: NOW, updatedAt: NOW };
    }
    if (path === 'sessions.archivePost') {
      const id = String((input.params as { id?: string })?.id);
      // This example's work chat has files that aren't committed, so the first try is refused, as a real archive would be.
      if (this.state === 'reply-uncommitted' && body.force !== true) throw new ApiError(409, { error: 'DirtyWorktreeError', code: 'dirty_worktree', message: 'The worktree has files that are not committed.', label: 'Review date handling', files: GALLERY_UNCOMMITTED_FILES, omitted: 0 }, `/api/sessions/${id}/archive`);
      this.archived.add(id);
      this.changed(body.force === true ? 'Example chat archived anyway. No files were deleted' : 'Example chat archived. No worktree was removed');
      return this.invoke('sessions.get', { params: { id } });
    }
    if (path === 'sessions.continuePost') {
      const id = String((input.params as { id?: string })?.id);
      this.archived.delete(id);
      this.changed('Example chat reopened. No worktree was created');
      return this.invoke('sessions.get', { params: { id } });
    }
    // A missing reference's agent is gone too, so its chip says so.
    if (path === 'workspaces.get') { if (this.example === 'references' && this.state === 'missing') throw new Error('That agent was not found.'); return { id: RECORD_ID, name: 'Research', status: 'active' }; }
    if (path === 'userState.list') return { coordinatorName: 'Ri', defaultHarness:'claude', defaultModel:'example-claude', defaultEffort:'medium' };
    if (path === 'sessions.messagesPost' && typeof body.replaces === 'string') {
      this.replaced = changeMessage(this.events, body.replaces, String(body.id), String(body.content ?? ''));
      this.changed('Example message changed. No agent got it');
      return this.events.find((each) => each.id === body.id);
    }
    if (path === 'sessions.messagesPost') { this.changed('Example message received'); return { event: event('user', { content: String(body.content ?? '') }) }; }
    if (path === 'integrations.pendingApprovalsGet') return { pending: this.state === 'expired' ? [] : this.events.filter(row => row.source === 'approval_request' && !this.events.some(answer => answer.source === 'approval_response' && (answer.toolInput as { approvalIds?: string[] })?.approvalIds?.includes((row.toolInput as { approvalId: string }).approvalId))).map(row => ({ id: (row.toolInput as { approvalId: string }).approvalId })) };
    if (path === 'integrations.approvePost') {
      const ids = body.ids as string[];
      this.events.push(event('approval_response', { id: `approval-answer-${this.events.length}`, toolInput: { outcome: body.decision, approvalIds: ids } }));
      this.changed(body.decision === 'deny' ? 'Example request declined' : 'Example request approved. No account action ran');
      return { resolved: ids, missing: [] };
    }
    if (path === 'integrations.statusGet') return { providers: [{ id: 'google', displayName: 'Google', configured: true, method: 'oauth2' }], connections: [], toolkits: [], redirectUri: 'https://example.com/callback' };
    if (path === 'browserView.openRequest') return { profile: 'gallery', name: 'Planning', workspaceId: RECORD_ID };
    if (path === 'integrations.requestsEventIdPost') {
      const outcome = body.action === 'decline' ? 'declined' : 'allowed';
      this.events.push(connectionResponse(outcome));
      this.changed(outcome === 'declined' ? 'Example access declined' : 'Example access granted. No account permissions changed');
      return { done: true };
    }
    if (path === 'areas.list') return [];
    if (path === 'sessions.entitiesGet') return { tasks: [], notes: [] };
    if (path === 'executions.scratchpadGet') return null;
    if (path === 'sessions.sharedScratchpadGet') return { body: 'Alex prefers a short video call.\n\nKeep the agenda focused on decisions.' };
    if (path === 'chatSources.resolve') {
      const sources = mentionExample(this.state).sources;
      return (input.refs as string[]).map(ref => sources.find(source => source.sourceRef === ref) ?? { sourceRef: ref, label: 'Unavailable app', chipLabel: 'Unavailable app', service: 'App', groupId: ref, keywords: [], status: 'unavailable', chat: false, view: 'none' });
    }
    if (path === 'chatSources.openView') { this.changed('Example app page opened. Nothing ran'); return { opened: true }; }
    if (path === 'chatSources.requestAccess') { this.changed('Example access requested. No account permissions changed'); return { done: true }; }
    if (path === 'entityVersions.list') return { versions: this.versionRows, current: this.versionRows[0]?.snapshot };
    if (path === 'entityVersions.revertPost') {
      this.versionRows = VERSIONS.slice(1);
      this.changed('Example note restored to its earlier version');
      return { ok: true };
    }
    if (path === 'results.capabilities') return { handoffsEnabled: true, aiReviewEnabled: true };
    if (path === 'results.cancelReview') { this.reviewCancelled = true; this.changed('Example review cancelled'); return { ok: true }; }
    if (path === 'results.get') return { result: input.id === HANDOFF_EARLIER_ID ? HANDOFF_EARLIER : this.state === 'findings' ? HANDOFF_FINDINGS : this.state === 'decision' ? HANDOFF_DECISION : HANDOFF, taskIds: [], tasks: [], reviews: this.decisions, aiReviews: input.id === HANDOFF_EARLIER_ID ? [] : this.galleryReviews(), successorId: input.id === HANDOFF_EARLIER_ID ? RECORD_ID : null, reviewTargetId: null, associatedWorkspace: null, feedbackDelivery: {}, sourceAvailable: true, completion: null };
    if (path === 'results.list') return { results: [], total: 0 };
    if (path === 'results.prepare') {
      this.changed('Example handoff update requested. No agent was started');
      return { messageId: DRAFT_ID, sourceChatSessionId: CHAT_ID, status: 'completed', statusReason: 'handoff_exists', idempotentReplay: false, resultId: RECORD_ID, runId: null };
    }
    if (path === 'results.decide') {
      this.recordDecision(input.disposition as WorkResultDecisionRecord['disposition'], input.note as string | undefined);
      this.changed(input.disposition === 'changes_requested' ? 'Example feedback saved' : `Example handoff ${input.disposition}`);
      return { review: this.decisions[0], result: HANDOFF, idempotentReplay: false };
    }
    if (path === 'connectedApps.forms.forView') return [];
    if (path === 'connectedApps.forms.get') return { id: DRAFT_ID, app: 'Review Board', serverId: 'gallery-review',
      message: this.formAgain ? 'Enter a project name.' : 'Review the Friday release plan.', again: this.formAgain, schema: GALLERY_FORM_SCHEMA,
      status: this.formStatus, expiresAt: Date.now() + 30 * 60_000, place: 'chat', chatId: CHAT_ID, viewId: null, local: false, folders: [] };
    if (path === 'connectedApps.forms.answer') {
      const answer = input.answer as { action: 'accept' | 'decline'; content?: Record<string, unknown> };
      if (this.formStatus !== 'open') return { status: this.formStatus, errors: {} };
      // This example's service requires a project name. Live services own their validation.
      if (answer.action === 'accept' && !String(answer.content?.project ?? '').trim()) {
        // Production forms receive the service's new message and retained
        // values on the next read. An unused errors return cannot render it.
        this.formAgain = answer.content ?? {};
        return { status: this.formStatus, errors: { project: 'Enter a project name.' } };
      }
      this.formAgain = null;
      this.formStatus = answer.action === 'accept' ? 'accepted' : 'declined';
      this.changed(answer.action === 'accept' ? 'Example form answered. No service received it' : 'Example form declined');
      return { status: this.formStatus, errors: {} };
    }
    if (path === 'connectedApps.open') {
      if (this.state === 'expired') throw new Error('This example view expired. Open the app again, or ask for a new result.');
      return { id: DRAFT_ID, captureId: DRAFT_ID, title: 'Example app · Project estimate', serverId: 'gallery-app', sourceRef: 'gallery-source', chatId: CHAT_ID, resource: this.resource, input: { hours: 8 }, result: { content: [{ type: 'text', text: 'The estimate is $960 for eight hours.' }], structuredContent: { total: 960 } }, revision: 0, legacy: false };
    }
    if (path === 'connectedApps.status') return { revision: this.revision };
    if (path === 'connectedApps.invoke') {
      const args = input.args as { hours: number };
      this.changed(`Example app recalculated ${args.hours} hours`);
      return { kind: 'result', result: { content: [{ type: 'text', text: 'Estimate updated' }], structuredContent: { total: args.hours * 120 } } };
    }
    if (path === 'connectedApps.context') { this.changed('The example app shared its selection with the example chat'); return this.revision; }
    if (path === 'connectedApps.cancel') return { cancelled: true };
    if (path === 'workspaces.get') return { id: RECORD_ID, name: 'Example agent' };
    if (path === 'workspaces.foldersGet') return { devices: [{ deviceId: 'gallery-device', name: 'Example computer', isHome: true, connected: true, setup: null, linked: [] }] };
    if (path === 'workspaces.list') return [{ id: RECORD_ID, name: 'Research', slug: 'research', status: 'active', purpose: 'Example agent' }];
    if (path === 'chatSources.search') return { items: [{ kind: 'source', source: { sourceRef: 'gallery-source', label: 'Example service', chipLabel: 'Example service', service: 'Example service', groupId: 'gallery', keywords: [], status: 'ready', chat: true, view: 'none' } }], total: 1 };
    if (path === 'appMentions.search') return [];
    if (path === 'triggers.list') return [];
    if (path === 'messageQueue.list') return this.queueSnapshot();
    // Send later's History: what already arrived by time, newest first.
    if (path === 'messageQueue.history') {
      const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
      return [
        { eventId: 'gallery-sent-schedule', content: 'Check on progress and keep going. When the work is done, pause this schedule.', how: 'schedule', scheduleName: 'Check on progress', at: ago(30) },
        { eventId: 'gallery-sent-later', content: 'Summarize what changed overnight in the export logs', how: 'later', scheduleName: null, at: ago(3 * 60) },
        { eventId: 'gallery-sent-limit', content: 'Continue where you left off.', how: 'limit', scheduleName: null, at: ago(26 * 60) },
      ];
    }
    if (path === 'messageQueue.setLimitAutoContinue') {
      const on = input.on === true;
      const sendAt = typeof input.at === 'string' ? input.at : this.queue.limit?.resumeAt ?? null;
      this.queue.messages = this.queue.messages.filter((message) => !message.waitsForLimit);
      if (on && sendAt) this.queue.messages.unshift(continueMessage(sendAt));
      if (this.queue.limit) this.queue.limit = { ...this.queue.limit, autoContinue: on };
      this.changed(on ? 'Example Continue queued for the reset. No agent will get it' : 'Example Continue taken away');
      return this.queueSnapshot();
    }
    if (path === 'messageQueue.continueAfterLimit') { this.changed('Example Continue sent now. No agent got it'); return this.queueSnapshot(); }
    if (path === 'messageQueue.reschedule') {
      this.queue.messages = this.queue.messages.map((message) => message.id === input.id ? { ...message, sendAt: String(input.sendAt) } : message);
      this.changed('Example message moved to another time');
      return this.queue.messages.find((message) => message.id === input.id);
    }
    if (path === 'messageQueue.remove') {
      const removed = this.queue.messages.find((message) => message.id === input.id) ?? null;
      this.queue.messages = this.queue.messages.filter((message) => message.id !== input.id);
      this.changed('Removed from the example queue');
      return removed;
    }
    throw new Error(`The gallery has no fixture for ${path}`);
  }
}

type GalleryQueuedMessage = { id: string; content: string; attachments: never[]; draft: null; createdAt: string; sendAt: string | null; automatic: boolean; waitsForLimit: boolean };
type GalleryLimit = { eventId: string; harness: 'claude'; resetAt: string | null; resumeAt: string | null; limit: string | null; stops: number; retrying: boolean; autoContinue: boolean };

/** The id of the example's limit row in the transcript. */
export const GALLERY_LIMIT_EVENT_ID = 'gallery-limit';

function continueMessage(sendAt: string): GalleryQueuedMessage {
  return { id: 'gallery-continue', content: 'Continue where you left off.', attachments: [], draft: null, createdAt: new Date().toISOString(), sendAt, automatic: true, waitsForLimit: true };
}

/** Times from when the page opened, so the example's reset is always ahead. */
function galleryQueue(example: ChatUiExampleId, state: string): { messages: GalleryQueuedMessage[]; limit: GalleryLimit | null } {
  if (example !== 'message-queue' || state !== 'limit') return { messages: [], limit: null };
  const resetAt = new Date(Date.now() + 3 * 60 * 60_000);
  resetAt.setSeconds(0, 0);
  const resumeAt = new Date(resetAt.getTime() + 60_000).toISOString();
  return {
    messages: [continueMessage(resumeAt)],
    limit: { eventId: GALLERY_LIMIT_EVENT_ID, harness: 'claude', resetAt: resetAt.toISOString(), resumeAt, limit: '5-hour limit', stops: 1, retrying: true, autoContinue: true },
  };
}

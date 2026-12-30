import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uuidv7 } from 'uuidv7';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import * as q from '@/lib/db/queries';
import type { AgentDeliveryRecord, ChatSessionRecord } from '@/db/types';
import { runAction } from '@/lib/actions/dispatch';
import { drainAgentCoordination, recoverAgentCoordination } from './service';
import { finishRun } from '@/lib/runs/finish';
import { applyChatEvent } from '@/lib/executor/apply';
import { stableCoordinationId } from './ids';
import { requestScopedId } from './start-id';
import { decodeChatMessageReceipt } from '@/lib/sessions/chat-message';
import { forwardToChat } from './human';
import { askForReview, putUnderReview, reportFindings } from '@/test/fixtures/chat-under-review';

const fake = vi.hoisted(() => ({ busy: new Set<string>(), producers: new Map<string, string>(), concurrentSend: true, dispatch: vi.fn(), abort: vi.fn(), launch: vi.fn() }));
vi.mock('@/lib/runner/local-runner', async original => ({ ...await original<object>(), producingRun: (id: string) => fake.producers.get(id) ?? null }));
vi.mock('@/lib/executor/devices', async original => ({ ...await original<object>(), harnessCapabilitiesOn: async () => ({ sessions: true, concurrentSend: fake.concurrentSend }) }));
vi.mock('@/lib/executor/adapter', () => ({ isRunning: (id: string) => fake.busy.has(id), hasBackgroundTasks: () => false, dispatch: fake.dispatch, abort: fake.abort }));
vi.mock('@/lib/sessions/dispatch', () => ({ WorkspaceNotFoundForDispatch: class extends Error {}, DeviceUnavailableForDispatch: class extends Error {}, TaskNotStartableForDispatch: class extends Error {}, dispatchExecutionSession: (...args: unknown[]) => fake.launch(...args) }));
// Naming the chat a delivery starts belongs to derive-label.test.ts. A real
// request here runs a harness title in the background that outlives the test
// file, and its failure logged while vitest closed the worker on CI
// (EnvironmentTeardownError). These tests only check what is asked for.
const deriveTitle = vi.hoisted(() => vi.fn<(sessionId: string, content: string, harness: string) => Promise<void>>(async () => {}));
vi.mock('@/lib/sessions/derive-label', async original => ({ ...await original<object>(), deriveAndSetSessionLabel: deriveTitle }));

let home: TestHome;
let main: ChatSessionRecord;
let agent: ReturnType<typeof q.createWorkspace>;
let agentMain: ChatSessionRecord;
let accepted: Array<{ sessionId: string; content: string; eventId: string; runId: string }>;
beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-coordination-' });
  q.setAgentCoordinationPolicy('global', '1', 'allow');
  main = q.createChatSession({ type: 'coordinator', harness: 'claude' });
  agent = q.createWorkspace({ name: 'Frontend', cwd: home.root, isGit: false, filesToCopy: [] });
  agentMain = q.createChatSession({ type: 'coordinator', harness: 'claude', workspaceId: agent.id });
  accepted = []; deriveTitle.mockClear(); fake.busy.clear(); fake.producers.clear(); fake.concurrentSend = true; fake.dispatch.mockReset(); fake.abort.mockReset(); fake.launch.mockReset();
  fake.dispatch.mockImplementation(async (sessionId: string, content: string, options: { runId: string; sourceEventId: string; coordinationDeliveryIds: string[]; onTaken?: () => void }) => {
    q.markRunStarted(options.runId);
    q.acceptAgentDeliveriesForRun(options.runId, sessionId, options.coordinationDeliveryIds, fake.producers.get(sessionId));
    fake.busy.add(sessionId); fake.producers.set(sessionId, options.runId);
    accepted.push({ sessionId, content, eventId: options.sourceEventId, runId: options.runId });
    options.onTaken?.();
  });
  fake.launch.mockImplementation(async (input) => {
    const existing = q.getChatSessionWithExecution(input.sessionId);
    if (existing) return existing;
    const session = q.createExecutionWithChat({ workspaceId: input.workspaceId, chatSessionId: input.sessionId, harness: input.harness ?? 'claude', label: input.label, permissionMode: input.permissionMode }).session;
    if (input.actor.source === 'ai') q.initializeAgentChildPolicy(input.actor.sessionId, session.id);
    return q.getChatSessionWithExecution(session.id)!;
  });
});
afterEach(async () => { await drainAgentCoordination(); await home.cleanup(); });
function act(chat: ChatSessionRecord, name: string, input: unknown) {
  return runAction(name, input, { remote: true, actor: { source: 'ai', sessionId: chat.id } });
}
async function send(chat = main, input: Record<string, unknown> = {}): Promise<AgentDeliveryRecord> {
  const result = await act(chat, 'message_agent', { response: 'required', target: `session:${agentMain.id}`, request_id: uuidv7(), content: 'Review the change.', ...input });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  if (!result.ok) throw new Error(result.error.message);
  await drainAgentCoordination();
  return q.getAgentDelivery((result.result as { id: string }).id)!;
}
async function complete(sessionId: string, content: string, stopped = false) {
  const send = accepted.filter(row => row.sessionId === sessionId).at(-1)!;
  const id = uuidv7();
  applyChatEvent({ id, sessionId, role: 'assistant', source: 'agent', content }, { cumulative: false, runId: send.runId });
  fake.busy.delete(sessionId); fake.producers.delete(sessionId);
  finishRun(send.runId, { ok: true, ...(stopped ? { stopped: true } : {}) });
  await drainAgentCoordination();
  return id;
}

describe('durable symmetric delivery', () => {
  it('wakes a one-way recipient without creating work or returning its final output', async () => {
    const delivery = await send(main, { response: 'none' });
    expect(delivery).toMatchObject({ requestId: null, status: 'accepted', acceptedByRunId: accepted[0].runId });
    expect(q.listAgentRequests(main.id)).toEqual([]);
    await complete(agentMain.id, 'The useful action is finished.');
    expect(accepted).toHaveLength(1);
    expect(q.listChatEvents(main.id).map(decodeChatMessageReceipt).filter(Boolean)).toMatchObject([{ targetSessionId: agentMain.id, targetEventId: delivery.eventId }]);
    expect(q.listChatEvents(main.id).some(event => event.content === 'coordination_proposed')).toBe(false);
  });
  it('returns one terminal answer and never automatically answers a reply', async () => {
    const delivery = await send();
    const output = await complete(agentMain.id, 'Reviewed and fixed.');
    expect(q.getAgentRequest(delivery.requestId!)).toMatchObject({ status: 'completed', responseEventId: output });
    expect(q.terminalAgentDelivery(delivery.requestId!)).toMatchObject({ kind: 'answer', status: 'accepted', targetSessionId: main.id });
    await complete(main.id, 'Ready for the user.');
    expect(accepted).toHaveLength(2);
    q.finishAgentRequest(delivery.requestId!, 'failed', 'Late failure');
    expect(q.listAgentDeliveries(delivery.requestId!).filter(row => ['answer','failed','cancelled'].includes(row.kind))).toHaveLength(1);
  });
  it('never returns a progress note as the answer to a request', async () => {
    const delivery = await send();
    const run = accepted.at(-1)!;
    // A Claude progress update (agentex reports it as commentary), then the turn ends without an answer.
    applyChatEvent({ id: uuidv7(), sessionId: agentMain.id, role: 'assistant', source: 'agent', phase: 'commentary',
      content: "b.txt shows the refund came first, so that's the first inconsistency. Checking c.txt next." }, { cumulative: false, runId: run.runId });
    fake.busy.delete(agentMain.id); fake.producers.delete(agentMain.id);
    finishRun(run.runId, { ok: true });
    await drainAgentCoordination();
    expect(q.getAgentRequest(delivery.requestId!)).toMatchObject({ status: 'completed', responseEventId: null });
    const answer = q.terminalAgentDelivery(delivery.requestId!)!;
    expect(answer.payload.content).toContain('finished without a text answer');
    expect(answer.payload.content).not.toContain('Checking c.txt next');
  });
  it('survives unchanged retries without changing the accepted payload, event, run or destination', async () => {
    const input = { request_id: 'stable-key', response: 'none', content: 'Exact bytes' };
    const delivery = await send(main, input);
    expect((await send(main, input)).id).toBe(delivery.id);
    expect(accepted).toHaveLength(1);
    expect(await act(main, 'message_agent', { ...input, content: 'Changed', target: `session:${agentMain.id}` })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(q.getAgentDelivery(delivery.id)?.payload).toEqual(delivery.payload);
  });
  it('keeps different required assignments in separate producing turns', async () => {
    const first = await send(); const second = await send();
    expect(second.status).toBe('delivered');
    expect(q.getAgentRequest(second.requestId!)?.runId).toBeNull();
    await complete(agentMain.id, 'First outcome.');
    expect(q.getAgentRequest(first.requestId!)?.status).toBe('completed');
    expect(q.getAgentRequest(second.requestId!)?.status).toBe('working');
    await complete(agentMain.id, 'Second outcome.');
    expect(q.terminalAgentDelivery(first.requestId!)?.payload.content).toBe('First outcome.');
    expect(q.terminalAgentDelivery(second.requestId!)?.payload.content).toBe('Second outcome.');
  });
  it('preserves provider speed and every launch option through delegation and immutable retries', async () => {
    const input = { workspace_id: agent.id, request_id: 'all-options', prompt: 'Review the implementation.', provider: 'claude', model: 'sonnet', effort: 'high', service_tier: 'fast', ultracode: true, permission_mode: 'plan', task_id: 'task-1', device_id: 'device-1', label: 'Review' };
    const result = await act(main, 'delegate_work', input);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    await drainAgentCoordination();
    const id = (result.result as { request_id: string }).request_id;
    expect(q.getAgentRequest(id)?.options).toMatchObject({ model: 'sonnet', effort: 'high', serviceTier: 'fast', ultracode: true, permissionMode: 'plan', taskId: 'task-1', deviceId: 'device-1', label: 'Review' });
    expect(fake.launch).toHaveBeenCalledWith(expect.objectContaining({ harness: 'claude', model: 'sonnet', effort: 'high', serviceTier: 'fast', ultracode: true, permissionMode: 'plan', taskId: 'task-1', deviceId: 'device-1', label: 'Review' }));
    expect(await act(main, 'delegate_work', input)).toMatchObject({ ok: true, result: { request_id: id } });
    expect(await act(main, 'delegate_work', { ...input, service_tier: 'default' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await act(main, 'delegate_work', { ...input, ultracode: false })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await act(main, 'delegate_work', { ...input, permission_mode: 'auto_all' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(new Set(fake.launch.mock.calls.map(([call]) => call.sessionId)).size).toBe(1);
  });
  it('only injects steering related to the current producing assignment', async () => {
    const initial = await send();
    const unrelated = await send(main, { response: 'none' });
    expect(unrelated.status).toBe('delivered');
    const related = await send(main, { response: 'none', related_request_id: initial.requestId, content: 'Also preserve the API.' });
    expect(related.status).toBe('accepted');
    expect(q.getAgentRequest(initial.requestId!)?.runId).toBe(accepted[0].runId);
  });
  it('brings an answer into a Persistent turn, and holds it for the next turn otherwise', async () => {
    for (const effort of ['persistent', 'high'] as const) {
      q.updateChatSession(main.id, { effort });
      accepted = [];
      const request = await send();
      // The chat that asked is still in the turn that asked.
      fake.busy.add(main.id);
      await complete(agentMain.id, 'Reviewed and fixed.');
      const answer = q.terminalAgentDelivery(request.requestId!)!;
      expect(answer.kind).toBe('answer');
      expect(answer.status).toBe(effort === 'persistent' ? 'accepted' : 'delivered');
      expect(accepted.filter(row => row.sessionId === main.id)).toHaveLength(effort === 'persistent' ? 1 : 0);
      fake.busy.delete(main.id); fake.producers.delete(main.id);
    }
  });
  it('queues steering when the harness cannot accept concurrent input', async () => {
    const initial = await send(); fake.concurrentSend = false;
    const update = await send(main, { response: 'none', related_request_id: initial.requestId });
    expect(update.status).toBe('delivered'); expect(accepted).toHaveLength(1);
  });
  it('lets a one-way follow-up wake completed work without reopening its obligation', async () => {
    const initial = await send(); await complete(agentMain.id, 'Done.');
    const outcome = q.terminalAgentDelivery(initial.requestId!)!;
    const followup = await send(main, { response: 'none', related_request_id: initial.requestId, content: 'There is a new constraint.' });
    expect(followup.status).toBe('accepted');
    expect(q.getAgentRequest(initial.requestId!)?.status).toBe('completed');
    expect(q.terminalAgentDelivery(initial.requestId!)?.payload).toEqual(outcome.payload);
  });
  it('attributes nested clarification to the actual producing parent and resumes it', async () => {
    const initial = await send();
    const child = await send(agentMain, { target: 'requester', content: 'Keep the old API?' });
    expect(q.getAgentRequest(child.requestId!)?.parentRequestId).toBe(initial.requestId);
    await complete(agentMain.id, 'Waiting for clarification.');
    expect(q.getAgentRequest(initial.requestId!)?.status).toBe('waiting');
    await complete(main.id, 'Yes, preserve it.');
    expect(q.getAgentRequest(initial.requestId!)?.status).toBe('working');
    await complete(agentMain.id, 'Implemented with compatibility.');
    expect(q.terminalAgentDelivery(initial.requestId!)?.payload.content).toBe('Implemented with compatibility.');
  });
  it('makes explicit replies idempotent while refusing another chat or an unbound human turn', async () => {
    const delivery = await send(); const id = delivery.requestId!;
    expect(await act(main, 'reply_agent_request', { id, content: 'Forged' })).toMatchObject({ ok: false });
    const producer = fake.producers.get(agentMain.id)!; fake.producers.delete(agentMain.id);
    expect(await act(agentMain, 'reply_agent_request', { id, content: 'Human context only' })).toMatchObject({ ok: false });
    fake.producers.set(agentMain.id, producer);
    expect(await act(agentMain, 'reply_agent_request', { id, content: 'Explicit answer' })).toMatchObject({ ok: true });
    const answer = q.terminalAgentDelivery(id)!;
    expect(answer.sourceEventId).toBe(q.getAgentRequest(id)?.responseEventId);
    expect(q.getChatEventById(answer.sourceEventId!)).toMatchObject({ sessionId: agentMain.id, role: 'assistant', content: 'Explicit answer' });
    fake.producers.delete(agentMain.id);
    expect(await act(agentMain, 'reply_agent_request', { id, content: 'Explicit answer' })).toMatchObject({ ok: true });
    expect(await act(agentMain, 'reply_agent_request', { id, content: 'Different answer' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
  it('marks stopped partial work as failed and never re-executes interrupted accepted work', async () => {
    const delivery = await send(); await complete(agentMain.id, 'Partial work', true);
    expect(q.getAgentRequest(delivery.requestId!)?.status).toBe('failed');
    expect(q.terminalAgentDelivery(delivery.requestId!)?.payload.content).toContain('stopped');
    expect(q.terminalAgentDelivery(delivery.requestId!)).toMatchObject({ senderKind: 'system', sourceEventId: null });
    const count = accepted.length; recoverAgentCoordination(); await drainAgentCoordination(); expect(accepted).toHaveLength(count);
  });
  it('cancels descendants and fences late outcomes from waking cancelled work', async () => {
    const initial = await send(); const child = await send(agentMain, { target: 'requester' });
    await complete(agentMain.id, 'Waiting.');
    expect(await act(main, 'cancel_agent_request', { id: initial.requestId })).toMatchObject({ ok: true });
    expect(q.getAgentRequest(child.requestId!)?.status).toBe('cancelled');
    const count = accepted.filter(row => row.sessionId === agentMain.id).length;
    await complete(main.id, 'Too late.');
    expect(accepted.filter(row => row.sessionId === agentMain.id)).toHaveLength(count);
  });
  it('keeps blocked updates durable without treating them as completed answers', async () => {
    const initial = await send(); q.queueAgentBlockedUpdates(agentMain.id, 'approval-one', 'Only a person can approve.', accepted[0].runId);
    q.queueAgentBlockedUpdates(agentMain.id, 'approval-one', 'Only a person can approve.', accepted[0].runId);
    await drainAgentCoordination();
    expect(q.listAgentDeliveries(initial.requestId!).filter(row => row.kind === 'blocked')).toHaveLength(1);
    expect(q.getAgentRequest(initial.requestId!)?.status).toBe('working');
  });
});

describe('permission and Hold', () => {
  it('resolves live chat, execution, agent and global preferences, defaulting to ask', () => {
    q.setAgentCoordinationPolicy('global','1',null);
    const { session, execution } = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label: null });
    const sibling = q.createChatSession({ type: 'execution', harness: 'claude', workspaceId: agent.id, executionId: execution.id });
    expect(q.agentCoordinationPolicy(session.id)).toMatchObject({ policy: 'ask', source: 'default' });
    q.setAgentCoordinationPolicy('global','1','allow'); expect(q.agentCoordinationPolicy(session.id).source).toBe('global');
    q.setAgentCoordinationPolicy('agent',agent.id,'ask'); expect(q.agentCoordinationPolicy(session.id).source).toBe('agent');
    q.setAgentCoordinationPolicy('execution',execution.id,'allow'); expect(q.agentCoordinationPolicy(sibling.id)).toMatchObject({ policy: 'allow', source: 'execution' });
    q.setAgentCoordinationPolicy('chat',session.id,'ask'); expect(q.agentCoordinationPolicy(session.id).source).toBe('chat');
  });
  it('persists pending approval, approves once and does not re-request on policy changes or retries', async () => {
  main = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label: null }).session;
    q.setAgentCoordinationPolicy('global','1','ask');
    const delivery = await send(main, { request_id: 'approval' });
    expect(delivery.status).toBe('awaiting_approval'); expect(accepted).toHaveLength(0);
    recoverAgentCoordination(); expect(q.pendingAgentApprovals(main.id)).toHaveLength(1);
    q.decideAgentDelivery(delivery.id,'allow'); q.setAgentCoordinationHold(agentMain.id,true); await drainAgentCoordination();
    expect(q.getAgentDelivery(delivery.id)?.status).toBe('delivered');
    expect((await send(main,{request_id:'approval'})).status).toBe('delivered');
    q.setAgentCoordinationHold(agentMain.id,false); await drainAgentCoordination(); expect(accepted).toHaveLength(1);
  });
  it('always allow permits arbitrary destinations while denial creates no target work', async () => {
  main = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label: null }).session;
    q.setAgentCoordinationPolicy('global','1','ask');
    const denied = await send(); q.decideAgentDelivery(denied.id,'deny'); await drainAgentCoordination();
    expect(q.getAgentRequest(denied.requestId!)?.status).toBe('cancelled'); expect(accepted.filter(row=>row.sessionId===agentMain.id)).toHaveLength(0);
    const approved = await send(); q.decideAgentDelivery(approved.id,'always'); await drainAgentCoordination();
    expect(q.agentCoordinationPolicy(main.id)).toMatchObject({policy:'allow',source:'chat'});
    const third = q.createChatSession({ type:'content', harness:'claude' });
    expect((await send(main,{target:`session:${third.id}`,response:'none'})).status).toBe('accepted');
  });
  it('covers verified current-requester clarifications while requiring approval for third-chat contact', async () => {
  agentMain = q.createChatSession({ type: 'content', harness: 'claude', workspaceId: agent.id });
    const initial = await send(); q.setAgentCoordinationPolicy('chat',agentMain.id,'ask');
    expect((await send(agentMain,{target:'requester'})).status).toBe('accepted');
    const third = q.createChatSession({type:'content',harness:'claude'});
    expect((await send(agentMain,{target:`session:${third.id}`})).status).toBe('awaiting_approval');
    expect(q.getAgentRequest(initial.requestId!)?.status).toBe('working');
  });
  it.each(['none', 'required'] as const)('allows a %s reply to an approved one-way message under Ask first', async response => {
    main = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label: null }).session;
    agentMain = q.createChatSession({ type: 'content', harness: 'claude', workspaceId: agent.id });
    q.setAgentCoordinationPolicy('global', '1', 'ask');
    const initial = await send(main, { response: 'none' });
    expect(initial.status).toBe('awaiting_approval');
    q.decideAgentDelivery(initial.id, 'allow');
    await drainAgentCoordination();
    expect(q.getAgentDelivery(initial.id)?.status).toBe('accepted');

    const reply = await send(agentMain, { target: `session:${main.id}`, response, content: 'Here is the review.' });
    expect(reply.status).toBe('accepted');
    expect(q.pendingAgentApprovals(agentMain.id)).toEqual([]);
    expect(q.agentCoordinationPolicy(agentMain.id).policy).toBe('ask');
    const third = q.createChatSession({ type: 'content', harness: 'claude' });
    expect((await send(agentMain, { target: `session:${third.id}`, response: 'none' })).status).toBe('awaiting_approval');
  });
  it('allows replies in later turns and keeps incoming Hold effective', async () => {
    main = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label: null }).session;
    agentMain = q.createChatSession({ type: 'content', harness: 'claude', workspaceId: agent.id });
    await send(main, { response: 'none' });
    await complete(agentMain.id, 'The one-way work is done.');
    q.setAgentCoordinationPolicy('global', '1', 'ask');
    q.setAgentCoordinationHold(main.id, true);
    recoverAgentCoordination();

    const reply = await send(agentMain, { target: `session:${main.id}`, response: 'none' });
    expect(reply.status).toBe('delivered');
    expect(q.pendingAgentApprovals(agentMain.id)).toEqual([]);
    expect(accepted.filter(row => row.sessionId === main.id)).toHaveLength(0);
    q.setAgentCoordinationHold(main.id, false);
    await drainAgentCoordination();
    expect(q.getAgentDelivery(reply.id)?.status).toBe('accepted');
    expect((await send(main, { response: 'none', content: 'Follow up on the review.' })).status).toBe('accepted');
  });
  it.each(['coordinator', 'agent'] as const)('pins a one-way reply to the current %s chat without approving a replacement', async address => {
    q.archiveChatSession(agentMain.id);
    agentMain = q.createChatSession({ type: 'content', harness: 'claude', workspaceId: agent.id });
    const sender = address === 'coordinator' ? main : q.createChatSession({ type: 'coordinator', harness: 'claude', workspaceId: agent.id });
    q.setAgentCoordinationPolicy('chat', agentMain.id, 'ask');
    await send(sender, { response: 'none' });
    const reply = await send(agentMain, { target: address, response: 'none' });
    expect(reply).toMatchObject({ status: 'accepted', targetSessionId: sender.id });

    q.archiveChatSession(sender.id);
    const replacement = q.createChatSession({ type: 'coordinator', harness: 'claude', ...(address === 'agent' ? { workspaceId: agent.id } : {}) });
    expect((await send(agentMain, { target: address, response: 'none' })).status).toBe('awaiting_approval');
    expect(q.listChatEvents(replacement.id)).toEqual([]);
    expect(await act(agentMain, 'delegate_work', { workspace_id: agent.id, request_id: 'reply-is-not-delegation', prompt: 'Start another review.' })).toMatchObject({ ok: true, result: { status: 'awaiting_approval' } });
  });
  it.each(['pending', 'denied'] as const)('requires approval to contact the sender of a %s one-way proposal', async decision => {
    main = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label: null }).session;
    agentMain = q.createChatSession({ type: 'content', harness: 'claude', workspaceId: agent.id });
    q.setAgentCoordinationPolicy('global', '1', 'ask');
    const initial = await send(main, { response: 'none' });
    if (decision === 'denied') q.decideAgentDelivery(initial.id, 'deny');
    expect((await send(agentMain, { target: `session:${main.id}`, response: 'none' })).status).toBe('awaiting_approval');
    expect(accepted).toHaveLength(0);
  });
  it('allows a reply to a message the person forwarded from another chat', async () => {
    main = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label: null }).session;
    agentMain = q.createChatSession({ type: 'content', harness: 'claude', workspaceId: agent.id });
    q.setAgentCoordinationPolicy('global', '1', 'ask');
    const material = q.insertChatEvent({ sessionId: main.id, role: 'assistant', source: 'agent', content: 'Review this implementation.' })!;
    await forwardToChat({ sendId: 'reply-to-forward', sourceEventId: material.id, directions: 'Send your findings here.', target: agentMain.id });
    await drainAgentCoordination();
    expect((await send(agentMain, { target: `session:${main.id}`, response: 'none' })).status).toBe('accepted');
    expect(q.pendingAgentApprovals(agentMain.id)).toEqual([]);
  });
  it('keeps held messages visible and batches them into one human-authorized forward without releasing Hold', async () => {
    q.setAgentCoordinationHold(agentMain.id,true);
    const messages = [];
    for (let n=0;n<5;n++) messages.push(await send(main,{response:'none',content:`Message ${n}`}));
    expect(accepted).toHaveLength(0); expect(q.pendingAgentDeliveries(agentMain.id)).toHaveLength(5);
    const material = q.insertChatEvent({sessionId:main.id,source:'agent',role:'assistant',content:'Human-selected review'})!;
    await forwardToChat({sendId:'forward',sourceEventId:material.id,directions:'Use these together.',target:agentMain.id}); await drainAgentCoordination();
    expect(accepted).toHaveLength(1); expect(accepted[0].content).toContain('Message 0'); expect(accepted[0].content).toContain('Message 4');
    expect(q.pendingAgentDeliveries(agentMain.id)).toHaveLength(0); expect(q.getChatSession(agentMain.id)?.coordinationHeldAt).toBeTruthy();
  });
  it('does not assign held required work to a human turn and starts it once on release', async () => {
    q.setAgentCoordinationHold(agentMain.id,true); const initial = await send();
    const human = q.createRun({chatSessionId:agentMain.id,harness:'claude',triggerKind:'manual',status:'running'});
    q.acceptAgentDeliveriesForRun(human.id,agentMain.id,[initial.id]);
    expect(q.getAgentRequest(initial.requestId!)?.runId).toBeNull();
    q.recordAgentRequestOutput(human.id,q.insertChatEvent({sessionId:agentMain.id,source:'agent',role:'assistant',content:'Human turn output'})!.id);
    q.settleAgentRequestsForRun(human.id,{ok:true}); expect(q.getAgentRequest(initial.requestId!)?.status).toBe('queued');
    q.setAgentCoordinationHold(agentMain.id,false); await drainAgentCoordination(); await drainAgentCoordination();
    expect(accepted).toHaveLength(1); expect(accepted[0].content).toContain('Inspect the current state');
    expect(q.getAgentDelivery(initial.id)?.acceptedByRunId).toBe(human.id);
  });
  it('reserves one parent continuation after a human reads a held child answer', async () => {
    const initial = await send(); const child = await send(agentMain,{target:'requester'});
    await complete(agentMain.id,'Waiting.'); q.setAgentCoordinationHold(agentMain.id,true); await complete(main.id,'Child answer.');
    const answer = q.terminalAgentDelivery(child.requestId!)!;
    const human = q.createRun({chatSessionId:agentMain.id,harness:'claude',triggerKind:'manual',status:'running'});
    q.acceptAgentDeliveriesForRun(human.id,agentMain.id,[answer.id]);
    expect(q.getAgentRequest(initial.requestId!)?.status).toBe('waiting');
    q.setAgentCoordinationHold(agentMain.id,false); await drainAgentCoordination(); const reserved = q.getAgentRequest(initial.requestId!)?.runId;
    await drainAgentCoordination(); expect(q.getAgentRequest(initial.requestId!)?.runId).toBe(reserved);
    expect(q.getAgentDelivery(answer.id)).toMatchObject({acceptedByRunId:human.id,continuationRunId:reserved});
    expect(accepted.filter(row=>row.sessionId===agentMain.id)).toHaveLength(2);
  });
  it('never overwrites destination ask when initializing child permission', () => {
    const {session} = q.createExecutionWithChat({workspaceId:agent.id,harness:'claude',label:null});
    q.setAgentCoordinationPolicy('agent',agent.id,'ask'); q.initializeAgentChildPolicy(main.id,session.id);
    expect(q.agentCoordinationPolicy(session.id)).toMatchObject({policy:'ask',source:'chat'});
    q.setAgentCoordinationPolicy('global','1','allow'); expect(q.agentCoordinationPolicy(session.id).policy).toBe('ask');
  });
});

describe('launch, provenance and guards', () => {
  it('waits for approval before creating a destination, then reserves stable launch and prompt identities', async () => {
    main = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label: null }).session;
    q.setAgentCoordinationPolicy('global','1','ask');
    const input = {workspace_id:agent.id,request_id:'launch',prompt:'Implement the fix.',provider:'claude',model:'sonnet',effort:'high',permission_mode:'plan'};
    const result = await act(main,'delegate_work',input); expect(result.ok).toBe(true);
    const id = stableCoordinationId('request',main.id,'launch'); await drainAgentCoordination(); expect(fake.launch).not.toHaveBeenCalled();
    q.decideAgentDelivery(id,'allow'); await drainAgentCoordination();
    expect(q.getAgentRequest(id)).toMatchObject({targetSessionId:requestScopedId('session',agent.id,id),status:'working'});
    expect(q.initialAgentDelivery(id)?.eventId).toBe(requestScopedId('prompt',agent.id,id));
    await act(main,'delegate_work',input); await drainAgentCoordination(); expect(fake.launch).toHaveBeenCalledOnce();
    // The new chat is named from the work it was given, once.
    expect(deriveTitle.mock.calls.filter(([sessionId]) => sessionId === requestScopedId('session',agent.id,id))).toEqual([[requestScopedId('session',agent.id,id),'Implement the fix.','claude']]);
  });
  it('says a delegated chat\u2019s title is on its way until naming has it, or until it could not be started', async () => {
    main = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label: null }).session;
    const targetOf = (key: string) => requestScopedId('session', agent.id, stableCoordinationId('request', main.id, key));
    const seen: (boolean | undefined)[] = [];
    const take = fake.dispatch.getMockImplementation()!;
    fake.dispatch.mockImplementation(async (sessionId: string, ...rest: unknown[]) => { seen.push(q.getChatSessionWithExecution(sessionId)?.titleOnItsWay); return take(sessionId, ...rest); });
    await act(main, 'delegate_work', { workspace_id: agent.id, request_id: 'named', prompt: 'Implement the fix.', provider: 'claude' });
    await drainAgentCoordination();
    expect(seen).toEqual([true]);
    // Naming has it from here (derive-label.test.ts), and it shows what was asked meanwhile.
    expect(q.getChatSessionWithExecution(targetOf('named'))).toMatchObject({ titleOnItsWay: true, standInTitle: 'Implement the fix.' });

    fake.dispatch.mockRejectedValue(new Error('no engine'));
    await act(main, 'delegate_work', { workspace_id: agent.id, request_id: 'refused', prompt: 'Write the docs.', provider: 'claude' });
    await drainAgentCoordination();
    expect(q.getChatSessionWithExecution(targetOf('refused'))).toMatchObject({ titleOnItsWay: false });
  });
  it('forwards full selected material and truthful human authorship once, without automatic return', async () => {
    const text='Review detail. '.repeat(1000); const material=q.insertChatEvent({sessionId:main.id,role:'assistant',source:'agent',content:text})!;
    const input={sendId:'forward-once',sourceEventId:material.id,directions:'Please compare.',target:agentMain.id};
    const delivery=await forwardToChat(input); await drainAgentCoordination();
    expect(await forwardToChat(input)).toMatchObject({id:delivery.id}); await drainAgentCoordination();
    expect(q.getChatEventById(delivery.eventId)).toMatchObject({senderSessionId:null,raw:{agentCoordination:{senderKind:'human',sourceSessionId:main.id,sourceEventId:material.id,content:text}}});
    expect(accepted[0].content).toContain(text); await complete(agentMain.id,'Review done.'); expect(accepted).toHaveLength(1);
  });
  it('never reroutes a pinned target after it is archived', async () => {
    q.setAgentCoordinationHold(agentMain.id,true); const delivery=await send();
    q.archiveChatSession(agentMain.id); q.setAgentCoordinationHold(agentMain.id,false); await drainAgentCoordination();
    expect(q.getAgentRequest(delivery.requestId!)?.status).toBe('failed'); expect(accepted.some(row=>row.sessionId===agentMain.id)).toBe(false);
  });
  it('refuses unsigned, self-directed, foreign-owner and restricted callers', async () => {
    const input={response:'required',target:'coordinator',request_id:'restricted',content:'Do something.'};
    expect(await runAction('message_agent',input,{remote:true})).toMatchObject({ok:false}); expect(await act(main,'message_agent',input)).toMatchObject({ok:false});
    for(const surfaceKind of ['team_chat','result_review']) expect(await act(q.createChatSession({harness:'claude',type:'coordinator',surfaceKind}),'message_agent',input)).toMatchObject({ok:false});
    const foreign=q.createChatSession({harness:'claude',type:'content',userId:'other'});
    expect(await act(main,'message_agent',{...input,target:`session:${foreign.id}`})).toMatchObject({ok:false});
  });
  it('requires explicit response policy and rejects unsupported or misspelled fields', async () => {
    const input={target:`session:${agentMain.id}`,request_id:'schema',content:'Inspect.'};
    expect(await act(main,'message_agent',input)).toMatchObject({ok:false});
    expect(await act(main,'message_agent',{...input,response:'none',related_request:'typo'})).toMatchObject({ok:false});
    expect(await act(main,'message_agent',{...input,response:'required',related_request_id:'other'})).toMatchObject({ok:false});
  });
});

it('resumes an approved parent after its proposed child is denied, without starting the child target', async () => {
  agentMain = q.createChatSession({ type: 'content', harness: 'claude', workspaceId: agent.id });
  const initial=await send();
  const third=q.createChatSession({type:'content',harness:'claude'});
  q.setAgentCoordinationPolicy('chat',agentMain.id,'ask');
  const child=await send(agentMain,{target:`session:${third.id}`});
  expect(child.status).toBe('awaiting_approval');
  await complete(agentMain.id,'Waiting for approval.');
  expect(q.getAgentRequest(initial.requestId!)?.status).toBe('waiting');
  q.decideAgentDelivery(child.id,'deny');await drainAgentCoordination();
  expect(q.getAgentRequest(initial.requestId!)?.status).toBe('working');
  expect(accepted.some(row=>row.sessionId===third.id)).toBe(false);
  expect(accepted.at(-1)?.content).toContain('do not manufacture a new retry key');
});

it('batches held child outcomes in one durable reservation and handles a later outcome in a successor continuation', async () => {
  const initial=await send();
  const peers=Array.from({length:3},()=>q.createChatSession({type:'content',harness:'claude'}));
  const children=[];
  for(const peer of peers) children.push(await send(agentMain,{target:`session:${peer.id}`}));
  await complete(agentMain.id,'Waiting for three consultations.');
  q.setAgentCoordinationHold(agentMain.id,true);
  await complete(peers[0].id,'First result.');await complete(peers[1].id,'Second result.');
  q.setAgentCoordinationHold(agentMain.id,false);
  const reservation=q.reserveAgentRequestTurn(initial.requestId!)!;
  expect(reservation.updates).toHaveLength(2);
  q.setAgentCoordinationHold(agentMain.id,true);recoverAgentCoordination();
  expect(q.reserveAgentRequestTurn(initial.requestId!)?.run.id).toBe(reservation.run.id);
  await complete(peers[2].id,'Late result.');
  q.setAgentCoordinationHold(agentMain.id,false);await drainAgentCoordination();
  expect(q.getAgentRequest(initial.requestId!)?.runId).toBe(reservation.run.id);
  await complete(agentMain.id,'Handled the first batch.');
  expect(q.getAgentRequest(initial.requestId!)?.status).toBe('working');
  expect(q.getAgentRequest(initial.requestId!)?.runId).not.toBe(reservation.run.id);
  await complete(agentMain.id,'All results reconciled.');
  expect(q.getAgentRequest(initial.requestId!)?.status).toBe('completed');
  expect(q.terminalAgentDelivery(children[2].requestId!)?.continuationRunId).toBe(q.getAgentRequest(initial.requestId!)?.runId);
});

describe('delegating into an existing execution', () => {
  it('waits for approval, shares the execution, returns the outcome and reuses the chat on retry', async () => {
    const { execution, session: source } = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', permissionMode: 'ask', label: 'Existing work' });
    q.setAgentCoordinationPolicy('chat', source.id, 'ask');
    const input = { workspace_id: agent.id, execution_id: execution.id, request_id: 'sibling-review', prompt: 'Review the current changes.', provider: 'claude', model: 'sonnet', effort: 'high', permission_mode: 'auto_all', label: 'Review' };
    const result = await act(source, 'delegate_work', input);
    expect(result).toMatchObject({ ok: true, result: { status: 'awaiting_approval' } });
    const id = stableCoordinationId('request', source.id, input.request_id);
    await drainAgentCoordination();
    expect(q.listChatSessions({ executionId: execution.id })).toHaveLength(1);
    q.decideAgentDelivery(id, 'allow');
    await drainAgentCoordination();
    const childId = requestScopedId('session', agent.id, id);
    expect(q.getChatSession(childId)).toMatchObject({ executionId: execution.id, harness: 'claude', model: 'sonnet', effort: 'high', permissionMode: 'ask', label: 'Review' });
    expect(q.agentCoordinationPolicy(childId)).toMatchObject({ policy: 'ask', source: 'chat', unrestricted: false });
    expect(q.getExecution(execution.id)?.label).toBe('Existing work');
    expect(q.getChatSession(source.id)?.status).toBe('active');
    expect(fake.launch).not.toHaveBeenCalled();
    expect(q.initialAgentDelivery(id)?.eventId).toBe(requestScopedId('prompt', agent.id, id));
    await complete(childId, 'The changes pass review.');
    expect(q.terminalAgentDelivery(id)).toMatchObject({ payload: { content: 'The changes pass review.' }, targetSessionId: source.id, status: 'accepted' });
    expect(await act(source, 'delegate_work', input)).toMatchObject({ ok: true, result: { targetSessionId: childId } });
    await drainAgentCoordination();
    expect(q.listChatSessions({ executionId: execution.id })).toHaveLength(2);
    expect(accepted.filter(row => row.sessionId === childId)).toHaveLength(1);
    expect(await act(source, 'delegate_work', { ...input, execution_id: 'another-execution' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('refuses missing, foreign, archived and mismatched executions before saving a request', async () => {
    const other = q.createWorkspace({ name: 'Other agent', cwd: home.root, isGit: false });
    const wrongAgent = q.createExecutionWithChat({ workspaceId: other.id, harness: 'claude', label: null }).execution;
    const archived = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label: null }).execution;
    q.archiveExecution(archived.id);
    const foreign = q.createExecution({ workspaceId: agent.id, userId: 'another-owner' });
    for (const [executionId, code] of [['missing', 'not_found'], [wrongAgent.id, 'invalid_params'], [archived.id, 'conflict'], [foreign.id, 'not_found']]) {
      expect(await act(main, 'delegate_work', { workspace_id: agent.id, execution_id: executionId, request_id: executionId, prompt: 'Review.' })).toMatchObject({ ok: false, error: { code } });
    }
    expect(q.listAgentRequests(main.id)).toEqual([]);
    expect(fake.launch).not.toHaveBeenCalled();
  });

  it.each(['device_id', 'task_id'])('refuses %s overrides when sharing an execution', async field => {
    const { execution } = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label: null });
    expect(await act(main, 'delegate_work', { workspace_id: agent.id, execution_id: execution.id, request_id: field, prompt: 'Review.', [field]: 'override' })).toMatchObject({ ok: false, error: { code: 'invalid_params' } });
    expect(q.listAgentRequests(main.id)).toEqual([]);
  });

  it('rechecks the execution after approval and never launches replacement work for an archived destination', async () => {
    const { execution, session: source } = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label: null });
    const { execution: destination } = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label: null });
    q.setAgentCoordinationPolicy('chat', source.id, 'ask');
    await act(source, 'delegate_work', { workspace_id: agent.id, execution_id: destination.id, request_id: 'archive-before-approval', prompt: 'Review.' });
    const id = stableCoordinationId('request', source.id, 'archive-before-approval');
    q.archiveExecution(destination.id);
    q.decideAgentDelivery(id, 'allow');
    await drainAgentCoordination();
    expect(q.getAgentRequest(id)?.status).toBe('failed');
    expect(q.terminalAgentDelivery(id)?.payload.content).toContain('archived');
    expect(q.listChatSessions({ executionId: destination.id })).toHaveLength(1);
    expect(q.listChatSessions({ executionId: execution.id })).toHaveLength(1);
    expect(fake.launch).not.toHaveBeenCalled();
  });
});

describe('personal conversation retrieval', () => {
  it('searches main and content conversations while keeping team and reviewer history separate', async () => {
    const content = q.createChatSession({ type: 'content', harness: 'claude', status: 'active' });
    const team = q.createChatSession({ type: 'coordinator', harness: 'claude', surfaceKind: 'team_chat', status: 'active' });
    const reviewer = q.createChatSession({ type: 'execution', harness: 'claude', surfaceKind: 'result_review', status: 'active' });
    for (const chat of [main, agentMain, content, team, reviewer]) q.insertChatEvent({ sessionId: chat.id, role: 'assistant', source: 'agent', content: 'quartz retention decision' });
    const result = await act(main, 'search_sessions', { query: 'quartz' });
    expect(result.ok).toBe(true);
    if (result.ok) expect((result.result as Array<{ sessionId: string }>).map(row => row.sessionId).sort()).toEqual([main.id, agentMain.id, content.id].sort());
    expect(await act(main, 'get_session_events', { session_id: team.id })).toMatchObject({ ok: false, error: { code: 'unsupported' } });
  });

  it('pages equal-timestamp messages without gaps and retrieves long text without provider raw data', async () => {
    const text = 'A'.repeat(45_000);
    const events = Array.from({ length: 6 }, (_, n) => q.insertChatEvent({ id: uuidv7(), sessionId: agentMain.id, role: 'assistant', source: 'agent', content: n === 5 ? text : String(n), createdAt: '2026-10-15T12:00:00.000Z', raw: { privateProviderRecord: true } })!);
    const first = await act(main, 'get_session_events', { session_id: agentMain.id, limit: 3 });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const page = first.result as { events: Array<{ id: string; content: string; raw?: unknown }>; next_before: string };
    expect(page.events.map(row => row.id)).toEqual(events.slice(3).map(row => row.id));
    expect(page.events.at(-1)!.content).toHaveLength(20_000);
    expect(page.events.some(row => 'raw' in row)).toBe(false);
    const second = await act(main, 'get_session_events', { session_id: agentMain.id, limit: 3, before: page.next_before });
    expect(second).toMatchObject({ ok: true, result: { hasOlder: false, events: events.slice(0, 3).map(row => ({ id: row.id })) } });
    let reconstructed = '';
    let offset: number | null = 0;
    while (offset !== null) {
      const chunk = await act(main, 'get_chat_event', { id: events[5].id, offset, max_chars: 10_000 });
      expect(chunk.ok).toBe(true);
      if (!chunk.ok) break;
      const part = chunk.result as { content: string; next_offset: number | null };
      reconstructed += part.content;
      offset = part.next_offset;
    }
    expect(reconstructed).toBe(text);
    const alien = q.insertChatEvent({ sessionId: main.id, source: 'user', role: 'user', content: 'cursor' })!;
    expect(await act(main, 'get_session_events', { session_id: agentMain.id, before: alien.id })).toMatchObject({ ok: false, error: { code: 'invalid_params' } });
  });

  it('keeps history reads on the session index and rejects another user\'s records', async () => {
    const { getRawDb } = await import('@/lib/db');
    const plans = getRawDb().prepare('EXPLAIN QUERY PLAN SELECT id, content FROM chat_events WHERE session_id = ? ORDER BY created_at DESC, id DESC LIMIT 21').all(main.id) as Array<{ detail: string }>;
    expect(plans.some(row => row.detail.includes('idx_chat_events_session_created'))).toBe(true);
    expect(plans.some(row => /SCAN chat_events\b/.test(row.detail))).toBe(false);
    const other = q.createChatSession({ harness: 'claude', type: 'coordinator', userId: 'other-user' });
    const event = q.insertChatEvent({ sessionId: other.id, role: 'assistant', source: 'agent', content: 'private zircon context' })!;
    expect(await act(main, 'get_chat_event', { id: event.id })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await act(main, 'search_sessions', { query: 'zircon' })).toMatchObject({ ok: true, result: [] });
  });
});

it('does not turn a cancelled producing assignment into fresh independent work',async()=>{
  const initial=await send();
  await act(main,'cancel_agent_request',{id:initial.requestId});
  const third=q.createChatSession({type:'content',harness:'claude'});
  expect(await act(agentMain,'message_agent',{target:`session:${third.id}`,request_id:'resurrect',content:'Continue the cancelled work.',response:'required'})).toMatchObject({ok:false,error:{code:'conflict'}});
  expect(q.listAgentRequests(agentMain.id)).toHaveLength(0);
});

it('settles an unaccepted assignment before its empty destination is deleted', async () => {
  main = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label: null }).session;
  const target = q.createChatSession({ type: 'content', harness: 'claude' });
  q.setAgentCoordinationPolicy('chat', main.id, 'ask');
  const delivery = await send(main, { target: `session:${target.id}` });
  expect(delivery.status).toBe('awaiting_approval');
  expect(q.deleteChatSessionIfEmpty(target.id)).toBe(true);
  expect(q.getAgentRequest(delivery.requestId!)).toMatchObject({ status: 'cancelled', targetSessionId: null });
  expect(q.getAgentDelivery(delivery.id)).toMatchObject({ status: 'cancelled', targetSessionId: null });
  await drainAgentCoordination();
  expect(accepted.some(row => row.sessionId === target.id)).toBe(false);
});

it('retains accepted history through soft-event and chat deletion and restricts removal of an assignment run', async () => {
  const initial = await send();
  await complete(agentMain.id, 'Saved outcome remains available.');
  const request = q.getAgentRequest(initial.requestId!)!;
  const { getRawDb } = await import('@/lib/db');
  expect(() => getRawDb().prepare('DELETE FROM runs WHERE id=?').run(request.runId)).toThrow(/FOREIGN KEY/i);
  getRawDb().prepare('DELETE FROM chat_events WHERE id=?').run(request.responseEventId);
  expect(q.terminalAgentDelivery(request.id)?.payload.content).toBe('Saved outcome remains available.');
  q.settleCoordinationForDeletedChat(agentMain.id);
  getRawDb().prepare('DELETE FROM chat_sessions WHERE id=?').run(agentMain.id);
  expect(q.getAgentRequest(request.id)).toMatchObject({ status: 'completed', targetSessionId: null });
  expect(q.getAgentDelivery(initial.id)).toMatchObject({ status: 'accepted', targetSessionId: null });
  const count = accepted.length;
  await drainAgentCoordination();
  expect(accepted).toHaveLength(count);
  expect(q.getChatSession(main.id)).not.toBeNull();
  expect(getRawDb().pragma('foreign_key_check')).toEqual([]);
});

it('rolls back receiving text, outgoing receipt and delivery state without publishing a phantom message',async()=>{
  const {getRawDb}=await import('@/lib/db');
  const {subscribe}=await import('@/lib/realtime/bus');
  const id='atomic-send';
  q.createAgentDelivery({id,kind:'message',senderKind:'agent',sourceSessionId:main.id,targetAddress:`session:${agentMain.id}`,targetSessionId:agentMain.id,eventId:'atomic-event',payload:{version:1,content:'Exact atomic input',prompt:'Exact atomic input',attachments:[]},status:'queued'});
  const heard:unknown[]=[];
  const unsub=[subscribe(`session:${main.id}`,message=>{if(message.kind==='chat_event')heard.push(message);}),subscribe(`session:${agentMain.id}`,message=>{if(message.kind==='chat_event')heard.push(message);})];
  getRawDb().exec("CREATE TRIGGER fail_delivery BEFORE UPDATE OF status ON agent_coordination_deliveries WHEN NEW.id='atomic-send' BEGIN SELECT RAISE(ABORT,'simulated transaction failure'); END;");
  try {
    expect(()=>q.persistAgentDelivery(id)).toThrow('simulated transaction failure');
    expect(q.getChatEventById('atomic-event')).toBeNull();
    expect(q.getAgentDelivery(id)?.status).toBe('queued');
    expect(heard).toEqual([]);
  } finally {getRawDb().exec('DROP TRIGGER fail_delivery');for(const stop of unsub)stop();}
});


it.each(['agent', 'coordinator'] as const)('%s manager messages and delegations bypass every saved Ask preference', async kind => {
  const source = kind === 'agent' ? agentMain : main;
  q.updateChatSession(source.id, { surfaceKind: kind === 'agent' ? 'main' : null });
  q.setAgentCoordinationPolicy('global', '1', 'ask');
  q.setAgentCoordinationPolicy('agent', agent.id, 'ask');
  q.setAgentCoordinationPolicy('chat', source.id, 'ask');
  expect(q.agentCoordinationPolicy(source.id)).toMatchObject({ unrestricted: true, policy: 'ask' });
  const target = q.createChatSession({ type: 'content', harness: 'claude' });
  for (const response of ['none', 'required']) {
    expect(await act(source, 'message_agent', { target: `session:${target.id}`, request_id: `manager-${response}`, content: 'Review the implementation.', response }))
      .toMatchObject({ ok: true, result: { status: 'queued' } });
  }
  const result = await act(source, 'delegate_work', { workspace_id: agent.id, request_id: 'manager-delegation', prompt: 'Implement the change.' });
  expect(result).toMatchObject({ ok: true, result: { status: 'queued' } });
  await drainAgentCoordination();
  expect(q.pendingAgentApprovals(source.id)).toEqual([]);
  const child = q.listAgentRequests(source.id).find(request => request.kind === 'delegation')!;
  expect(q.agentCoordinationPolicy(child.targetSessionId!)).toMatchObject({ unrestricted: false, policy: 'ask' });
});

it.each(['execution', 'content', 'scheduled', 'coordinator-in-execution'] as const)('%s chat retains Ask and Allow for messages and delegation', async kind => {
  const execution = q.createExecutionWithChat({ workspaceId: agent.id, harness: 'claude', label: null });
  const source = kind === 'execution' ? execution.session : q.createChatSession({
    type: kind === 'content' ? 'content' : 'coordinator', harness: 'claude',
    ...(kind === 'scheduled' ? { createdByRunId: q.createRun({ harness: 'claude', triggerKind: 'manual', status: 'completed' }).id } : {}),
    ...(kind === 'coordinator-in-execution' ? { workspaceId: agent.id, executionId: execution.execution.id } : {}),
  });
  q.setAgentCoordinationPolicy('global', '1', 'ask');
  expect(q.agentCoordinationPolicy(source.id)).toMatchObject({ unrestricted: false, policy: 'ask' });
  for (const policy of ['ask', 'allow'] as const) {
    q.setAgentCoordinationPolicy('chat', source.id, policy);
    const status = policy === 'ask' ? 'awaiting_approval' : 'queued';
    expect(await act(source, 'message_agent', { target: `session:${agentMain.id}`, request_id: `worker-${policy}`, content: 'Inspect this.', response: 'none' })).toMatchObject({ ok: true, result: { status } });
    expect(await act(source, 'delegate_work', { workspace_id: agent.id, request_id: `worker-delegate-${policy}`, prompt: 'Inspect this.' })).toMatchObject({ ok: true, result: { status } });
  }
  await drainAgentCoordination();
  expect(q.pendingAgentApprovals(source.id)).toHaveLength(2);
});

it('leaves earlier manager approvals and their retries waiting while new sends proceed', async () => {
  const key = 'historical-manager-proposal';
  const id = stableCoordinationId('request', main.id, key);
  q.createInitiatingAgentDelivery({ id, source: main, sourceRunId: null, address: `session:${agentMain.id}`, targetSessionId: agentMain.id, requestKey: key, parentRequestId: null, kind: 'message', content: 'Review the change.', options: null, eventId: 'old-input', prompt: 'Review the change.', status: 'awaiting_approval' });
  q.setAgentCoordinationPolicy('global', '1', 'ask');
  recoverAgentCoordination();
  expect(await act(main, 'message_agent', { target: `session:${agentMain.id}`, request_id: key, content: 'Review the change.', response: 'none' })).toMatchObject({ ok: true, result: { status: 'awaiting_approval' } });
  await send(main, { response: 'none' });
  expect(q.getAgentDelivery(id)?.status).toBe('awaiting_approval');
  expect(q.pendingAgentApprovals(main.id).map(row => row.id)).toEqual([id]);
});


it('keeps incoming Hold in force for unrestricted manager sends', async () => {
  q.setAgentCoordinationPolicy('global', '1', 'ask');
  q.setAgentCoordinationPolicy('chat', main.id, 'ask');
  q.setAgentCoordinationHold(agentMain.id, true);
  const delivery = await send(main, { response: 'none' });
  expect(delivery.status).toBe('delivered');
  expect(accepted).toHaveLength(0);
  expect(q.pendingAgentApprovals(main.id)).toEqual([]);
  expect(q.getChatSession(agentMain.id)?.coordinationHeldAt).toBeTruthy();
  q.setAgentCoordinationHold(agentMain.id, false);
  await drainAgentCoordination();
  expect(q.getAgentDelivery(delivery.id)?.status).toBe('accepted');
});

it('returns an explicit manager answer under Ask without a new approval', async () => {
  q.setAgentCoordinationPolicy('global', '1', 'ask');
  q.setAgentCoordinationPolicy('chat', main.id, 'ask');
  const worker = q.createChatSession({ type: 'content', harness: 'claude', agentCoordinationPolicy: 'allow' });
  const question = await send(worker, { target: `session:${main.id}` });
  expect(await act(main, 'reply_agent_request', { id: question.requestId, content: 'Use the existing implementation.' })).toMatchObject({ ok: true });
  await drainAgentCoordination();
  expect(q.terminalAgentDelivery(question.requestId!)?.status).toBe('accepted');
  expect(q.pendingAgentApprovals(main.id)).toEqual([]);
});

describe('a review a chat asked for', () => {
  const chatsOf = (sessionId: string) => accepted.filter(row => row.sessionId === sessionId);
  const returned = (sessionId: string) => q.listChatEvents(sessionId).filter(event => (event.raw as { agentCoordination?: { review?: unknown } } | null)?.agentCoordination?.review);

  it('comes back to that chat with its findings, once, as a turn of its own', async () => {
    const asked = putUnderReview(agentMain, { askedBy: agentMain.id });
    fake.busy.add(agentMain.id); fake.concurrentSend = false;
    reportFindings(asked, 'Fix the date math.');
    reportFindings(asked, 'Fix the date math.');
    await drainAgentCoordination();
    // Its agent is still in the turn that asked.
    expect(accepted).toHaveLength(0);
    fake.busy.delete(agentMain.id);
    q.updateAgentDelivery(q.pendingAgentDeliveries(agentMain.id)[0].id, { nextAttemptAt: new Date().toISOString() });
    await drainAgentCoordination();
    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toMatchObject({ sessionId: agentMain.id });
    expect(accepted[0].content).toContain('Fix the date math.');
    expect(accepted[0].content).toContain('It repeats weekly');
    expect(accepted[0].content).toContain('Do what the person asked for');
    // The person reads the findings where they landed, without what Ri tells the agent.
    expect(returned(agentMain.id)).toHaveLength(1);
    expect(returned(agentMain.id)[0]).toMatchObject({ role: 'system', raw: { agentCoordination: { content: 'Fix the date math.', senderKind: 'system', review: { reviewId: asked.review.id, outcome: 'completed' } } } });
    await complete(agentMain.id, 'It found one real problem, and I fixed it.');
    expect(accepted).toHaveLength(1);
  });

  it('says why there are no findings when it fails', async () => {
    const { review } = putUnderReview(agentMain, { askedBy: agentMain.id });
    q.transitionWorkResultAiReview(review.id, ['queued'], 'failed', { statusReason: 'interrupted' });
    await drainAgentCoordination();
    expect(chatsOf(agentMain.id)).toHaveLength(1);
    expect(accepted[0].content).toContain('The review stopped when Ri restarted');
    expect(returned(agentMain.id)[0].raw).toMatchObject({ agentCoordination: { content: 'The review stopped when Ri restarted', review: { outcome: 'failed' } } });
  });

  it('is asked for once more when it fails, with what went wrong, and then the person is told', async () => {
    const fail = (attempt: number) => {
      const { review, run } = putUnderReview(agentMain, { askedBy: agentMain.id, attempt });
      q.updateRun(run.id, { status: 'failed', errorMessage: 'Codex is signed out on this computer.' });
      q.transitionWorkResultAiReview(review.id, ['queued'], 'failed', { statusReason: 'dispatch_failed' });
    };
    fail(1);
    await drainAgentCoordination();
    expect(accepted[0].content).toContain('Codex is signed out on this computer.');
    expect(accepted[0].content).toContain('ask for it once more');
    await complete(agentMain.id, 'I asked for the review again.');
    fail(2);
    await drainAgentCoordination();
    expect(chatsOf(agentMain.id)).toHaveLength(2);
    expect(accepted[1].content).not.toContain('once more');
    expect(accepted[1].content).toContain("Don't ask for it again");
  });

  it('goes to the chat that asked when another did the work', async () => {
    const asked = putUnderReview(agentMain, { askedBy: main.id });
    reportFindings(asked);
    await drainAgentCoordination();
    expect(chatsOf(main.id)).toHaveLength(1);
    expect(chatsOf(agentMain.id)).toHaveLength(0);
  });

  it('starts nobody when the person cancels it, or when no chat asked', async () => {
    const cancelled = putUnderReview(agentMain, { askedBy: agentMain.id });
    q.transitionWorkResultAiReview(cancelled.review.id, ['queued'], 'cancelled', { statusReason: 'user_cancelled' });
    reportFindings(putUnderReview(main));
    await drainAgentCoordination();
    expect(accepted).toHaveLength(0);
    expect(returned(main.id)).toHaveLength(0);
  });

  it('keeps an assignment open until its findings are in, so the chat that gave it gets the finished answer', async () => {
    const assignment = await send();
    const asked = putUnderReview(agentMain, { askedBy: agentMain.id });
    await complete(agentMain.id, 'Built it. Waiting for the review.');
    expect(q.getAgentRequest(assignment.requestId!)?.status).toBe('waiting');
    expect(chatsOf(main.id)).toHaveLength(0);
    reportFindings(asked);
    await drainAgentCoordination();
    expect(chatsOf(agentMain.id).at(-1)?.content).toContain('Fix the date math.');
    await complete(agentMain.id, 'Built it, and fixed what the review found.');
    expect(q.terminalAgentDelivery(assignment.requestId!)?.payload.content).toBe('Built it, and fixed what the review found.');
    expect(chatsOf(main.id)).toHaveLength(1);
  });

  it('keeps an assignment open for a review that was already running when its chat asked', async () => {
    const assignment = await send();
    const running = putUnderReview(agentMain);
    expect(askForReview(running.result, { askedBy: agentMain.id, requestId: 'joins' })).toMatchObject({ reused: true, review: { id: running.review.id } });
    await complete(agentMain.id, 'Built it. Waiting for the review.');
    expect(q.getAgentRequest(assignment.requestId!)?.status).toBe('waiting');
    expect(chatsOf(main.id)).toHaveLength(0);
    reportFindings(running);
    await drainAgentCoordination();
    expect(chatsOf(agentMain.id).at(-1)?.content).toContain('Fix the date math.');
    await complete(agentMain.id, 'Built it, and fixed what the review found.');
    expect(q.terminalAgentDelivery(assignment.requestId!)?.payload.content).toBe('Built it, and fixed what the review found.');
    expect(chatsOf(main.id)).toHaveLength(1);
  });

  it('counts a review that started by itself as the first try', async () => {
    const automatic = putUnderReview(agentMain);
    askForReview(automatic.result, { askedBy: agentMain.id, requestId: 'joins' });
    q.transitionWorkResultAiReview(automatic.review.id, ['queued'], 'failed', { statusReason: 'missing_report' });
    await drainAgentCoordination();
    expect(accepted[0].content).toContain('ask for it once more');
    await complete(agentMain.id, 'I asked for the review again.');
    const again = putUnderReview(agentMain, { askedBy: agentMain.id, attempt: 2 });
    q.transitionWorkResultAiReview(again.review.id, ['queued'], 'failed', { statusReason: 'missing_report' });
    await drainAgentCoordination();
    expect(accepted[1].content).toContain("Don't ask for it again");
  });

  it('lets an assignment finish when the review it joined never starts', async () => {
    const assignment = await send();
    const earlier = putUnderReview(agentMain);
    q.transitionWorkResultAiReview(earlier.review.id, ['queued'], 'cancelled', { statusReason: 'user_cancelled' });
    const { review } = askForReview(earlier.result, { requestId: 'no reviewer yet' });
    askForReview(earlier.result, { askedBy: agentMain.id, requestId: 'joins' });
    await complete(agentMain.id, 'Built it. Waiting for the review.');
    expect(q.getAgentRequest(assignment.requestId!)?.status).toBe('waiting');
    q.transitionWorkResultAiReview(review.id, ['queued'], 'failed', { statusReason: 'dispatch_failed' });
    await drainAgentCoordination();
    await complete(agentMain.id, 'Built it. Nobody reviewed it.');
    expect(q.getAgentRequest(assignment.requestId!)?.status).toBe('completed');
  });

  it('comes back to each assignment waiting for it', async () => {
    const first = await send();
    const asked = putUnderReview(agentMain, { askedBy: agentMain.id });
    await complete(agentMain.id, 'Built it. Waiting for the review.');
    const second = await send();
    askForReview(asked.result, { askedBy: agentMain.id, requestId: 'joins' });
    await complete(agentMain.id, 'Waiting for the same review.');
    expect([first, second].map(({ requestId }) => q.getAgentRequest(requestId!)?.status)).toEqual(['waiting', 'waiting']);
    reportFindings(asked);
    for (const answer of ['Fixed what it found.', 'Nothing else to do.']) { await drainAgentCoordination(); await complete(agentMain.id, answer); }
    expect([first, second].map(({ requestId }) => q.getAgentRequest(requestId!)?.status)).toEqual(['completed', 'completed']);
  });

  it('lets an assignment finish when the person cancels its review', async () => {
    const assignment = await send();
    const { review } = putUnderReview(agentMain, { askedBy: agentMain.id });
    await complete(agentMain.id, 'Built it. Waiting for the review.');
    q.transitionWorkResultAiReview(review.id, ['queued'], 'cancelled', { statusReason: 'user_cancelled' });
    await drainAgentCoordination();
    expect(chatsOf(agentMain.id).at(-1)?.content).toContain('was cancelled');
    await complete(agentMain.id, 'Built it. Nobody reviewed it.');
    expect(q.getAgentRequest(assignment.requestId!)?.status).toBe('completed');
  });
});

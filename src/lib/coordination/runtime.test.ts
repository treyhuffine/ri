import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { getProvider, type AgentSession } from '@agentex/agent';
import { afterEach, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { installFakeHarness, type FakeHarness, type FakeTurn } from '@/test/fixtures/fake-harness';
import { restartRi } from '@/test/fixtures/restart';
import { operationResponse, type OperationContext } from '@/lib/server/operation';
import { verifySessionCredential } from '@/lib/actions/session-credential';
import * as q from '@/lib/db/queries';

const bridge = vi.hoisted(() => ({ fetch: vi.fn() }));
const worktrees = vi.hoisted(() => ({ beforeCreate: null as (() => Promise<void>) | null }));
vi.mock('@/lib/actions/server-client', async (original) => ({ ...await original<object>(), serverFetch: bridge.fetch }));
vi.mock('@/lib/workspaces', async original => {
  const actual = await original<typeof import('@/lib/workspaces')>();
  return { ...actual, createWorktreeForSession: async (args: Parameters<typeof actual.createWorktreeForSession>[0]) => {
    await worktrees.beforeCreate?.();
    return actual.createWorktreeForSession(args);
  } };
});

let home: TestHome | undefined;
let harness: FakeHarness | undefined;

afterEach(async () => {
  worktrees.beforeCreate = null;
  await (await import('./service')).stopAgentCoordination();
  const executor = await import('@/lib/executor/adapter');
  await vi.waitFor(() => expect(executor.listRunningSessions()).toHaveLength(0));
  executor._resetExecutorState();
  harness?.restore();
  await home?.cleanup();
});

function makeGitWorkspace(workspace: ReturnType<typeof q.createWorkspace>) {
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: workspace.cwd });
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', 'Initial'], { cwd: workspace.cwd });
  q.updateWorkspace(workspace.id, { isGit: true, baseBranch: 'main', filesToCopy: [], worktreeRoot: path.join(home!.root, 'worktrees') });
}

function mockNativeTitle(generateNativeTitle: NonNullable<AgentSession['generateNativeTitle']>) {
  const provider = getProvider(harness!.providerType);
  const createSession = provider.createSession!;
  vi.spyOn(provider, 'createSession').mockImplementation(async ctx => {
    const session = await createSession(ctx);
    session.generateNativeTitle = generateNativeTitle;
    return session;
  });
}

it('waits for a delegated worktree before the first native send and preserves one launch and one outcome', async () => {
  const { workspace, main, runAction } = await setupRuntime();
  makeGitWorkspace(workspace);
  q.setAgentCoordinationPolicy('global', '1', 'ask');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let provisions = 0;
  worktrees.beforeCreate = async () => { provisions++; await gate; };
  harness!.onTurn(async turn => {
    const id = verifySessionCredential(turn.session.ctx.env?.RI_SESSION_CREDENTIAL, home!.token)!;
    if (id === main.id) { await turn.say('The work is ready for review.'); return; }
    const session = q.getChatSessionWithExecution(id)!;
    expect(session.worktreePath).toBeTruthy();
    expect(fs.existsSync(session.worktreePath!)).toBe(true);
    expect(turn.session.ctx.cwd).toBe(session.worktreePath);
    expect(turn.session.ctx.cwd).not.toBe(workspace.cwd);
    await turn.say('The delegated work ran in its own worktree.');
  });
  const { drainAgentCoordination } = await import('./service');
  try {
    expect(await runAction('delegate_work', { workspace_id: workspace.id, request_id: 'slow-worktree', prompt: 'Inspect the implementation.', provider: 'claude' }, { remote: true, actor: { source: 'ai', sessionId: main.id } })).toMatchObject({ ok: true, result: { status: 'queued' } });
    await vi.waitFor(() => {
      const [request] = q.listAgentRequests(main.id);
      expect(request.runId).toBeTruthy();
      expect(q.getRun(request.runId!)?.status).toBe('queued');
    });
    expect(provisions).toBe(1);
    expect(harness!.sessions).toHaveLength(0);
    release();
    await drainAgentCoordination();
    await vi.waitFor(() => expect(q.listAgentRequests(main.id)[0].status).toBe('completed'), { timeout: 10_000, interval: 25 });
    await drainAgentCoordination();
    const [request] = q.listAgentRequests(main.id);
    expect(q.getRun(request.runId!)?.status).toBe('completed');
    expect(q.listAgentDeliveries(request.id).filter(row => row.kind === 'answer')).toHaveLength(1);
    expect(q.getExecution(q.getChatSession(request.targetSessionId!)!.executionId!)?.setupError).toBeNull();
    expect(provisions).toBe(1);
    expect(harness!.sessions.filter(session => verifySessionCredential(session.ctx.env?.RI_SESSION_CREDENTIAL, home!.token) === request.targetSessionId)).toHaveLength(1);
  } finally { release(); }
}, 20_000);

it('reports delegated worktree setup failure without starting the destination harness', async () => {
  const { workspace, main, runAction } = await setupRuntime();
  makeGitWorkspace(workspace);
  worktrees.beforeCreate = async () => { throw new Error('Fixture worktree creation failed'); };
  harness!.onTurn(async turn => { await turn.say('The delegated work could not start.'); });
  await runAction('delegate_work', { workspace_id: workspace.id, request_id: 'failed-worktree', prompt: 'Inspect the implementation.', provider: 'claude' }, { remote: true, actor: { source: 'ai', sessionId: main.id } });
  await (await import('./service')).drainAgentCoordination();
  const [request] = q.listAgentRequests(main.id);
  expect(request.status).toBe('failed');
  expect(q.getRun(request.runId!)).toMatchObject({ status: 'failed', errorMessage: expect.stringContaining('Fixture worktree creation failed') });
  expect(harness!.sessions.every(session => verifySessionCredential(session.ctx.env?.RI_SESSION_CREDENTIAL, home!.token) !== request.targetSessionId)).toBe(true);
  expect(q.terminalAgentDelivery(request.id)?.payload.content).toContain('Fixture worktree creation failed');
}, 15_000);

it('runs a sibling delegation in the existing worktree and returns its result without provisioning again', async () => {
  const { workspace, runAction } = await setupRuntime();
  makeGitWorkspace(workspace);
  let provisions = 0;
  worktrees.beforeCreate = async () => { provisions++; };
  const { dispatchExecutionSession } = await import('@/lib/sessions/dispatch');
  const source = await dispatchExecutionSession({ workspaceId: workspace.id, harness: 'claude', permissionMode: 'ask', label: 'Shared work' });
  await vi.waitFor(() => expect(q.getChatSessionWithExecution(source.id)?.worktreePath).toBeTruthy());
  const execution = q.getExecution(source.executionId!)!;
  const placement = q.chatPlacement(source.id);
  q.setAgentCoordinationPolicy('chat', source.id, 'ask');
  const input = { workspace_id: workspace.id, execution_id: execution.id, request_id: 'shared-review', prompt: 'Review the current changes.', provider: 'claude', label: 'Review' };
  harness!.onTurn(async turn => {
    const chatId = verifySessionCredential(turn.session.ctx.env?.RI_SESSION_CREDENTIAL, home!.token)!;
    expect(turn.session.ctx.cwd).toBe(execution.worktreePath);
    if (chatId === source.id) {
      expect(turn.message).toContain('The shared changes pass review.');
      await turn.say('The review is ready.');
    } else {
      expect(q.getChatSession(chatId)?.executionId).toBe(execution.id);
      expect(q.getChatSession(chatId)?.permissionMode).toBe('ask');
      expect(q.chatPlacement(chatId)).toEqual(placement);
      expect(q.getChatSession(source.id)?.status).toBe('active');
      await turn.say('The shared changes pass review.');
    }
  });
  const ctx = { remote: true, actor: { source: 'ai' as const, sessionId: source.id } };
  const result = await runAction('delegate_work', input, ctx);
  expect(result).toMatchObject({ ok: true, result: { status: 'awaiting_approval' } });
  expect(q.listChatSessions({ executionId: execution.id })).toHaveLength(1);
  if (!result.ok) throw new Error(result.error.message);
  q.decideAgentDelivery((result.result as { id: string }).id, 'allow');
  const { drainAgentCoordination } = await import('./service');
  await drainAgentCoordination();
  await vi.waitFor(() => expect(q.getLastChatEventBySource(source.id, 'agent')?.content).toBe('The review is ready.'), { timeout: 10_000, interval: 25 });
  const [request] = q.listAgentRequests(source.id);
  expect(request.status).toBe('completed');
  expect(q.terminalAgentDelivery(request.id)).toMatchObject({ payload: { content: 'The shared changes pass review.' }, status: 'accepted' });
  expect(q.getExecution(execution.id)).toEqual(execution);
  expect(q.listChatSessions({ workspaceId: workspace.id, type: 'execution' })).toHaveLength(2);
  expect(provisions).toBe(1);
  expect(await runAction('delegate_work', input, ctx)).toMatchObject({ ok: true, result: { targetSessionId: request.targetSessionId } });
  expect(q.listChatSessions({ executionId: execution.id })).toHaveLength(2);
}, 20_000);

/** Real Ri operations, dispatcher, runner, event ingestion, run completion,
 * SQLite migration and reply queue. Only the harness model is a stand-in. */
async function setupRuntime() {
  home = await createTestHome({ prefix: 'ri-coordination-runtime-' });
  q.setAgentCoordinationPolicy('global', '1', 'allow');
  harness = installFakeHarness('claude');
  (await import('@/lib/home/identity')).ensureHomeIdentity();
  const folder = path.join(home.root, 'project');
  fs.mkdirSync(folder);
  const workspace = q.createWorkspace({ name: 'Frontend', cwd: folder, isGit: false, browserEnabled: false });
  const main = q.createChatSession({ harness: 'claude', type: 'coordinator' });
  const agentMain = q.createChatSession({ harness: 'claude', type: 'coordinator', workspaceId: workspace.id });
  const { runAction } = await import('@/lib/actions/dispatch');
  const { POST: postMessage, POSTInput: messageInput } = await import('@/lib/server/operations/sessions/[id]/messages');
  const { POST: createExecution, POSTInput: executionInput } = await import('@/lib/server/operations/workspaces/[id]/sessions');
  const context = (url: string, init?: RequestInit): OperationContext => ({ url, nextUrl: new URL(url), headers: new Headers(init?.headers), signal: new AbortController().signal });
  bridge.fetch.mockImplementation(async (route: string, init?: RequestInit) => {
    const url = `http://localhost:42241/api${route}`;
    const body = JSON.parse(String(init?.body ?? '{}'));
    const send = route.match(/^\/sessions\/([^/]+)\/messages$/);
    const create = route.match(/^\/workspaces\/([^/]+)\/sessions$/);
    const result = send
      ? await postMessage(messageInput.parse({ params: { id: send[1] }, body }), context(url, init))
      : create ? await createExecution(executionInput.parse({ params: { id: create[1] }, body }), context(url, init)) : null;
    if (!result) throw new Error(`Unexpected internal request ${route}`);
    const response = operationResponse(result);
    const data = await response.json();
    if (!response.ok) throw new Error(JSON.stringify(data));
    return data;
  });
  return { workspace, main, agentMain, runAction, postMessage, messageInput, context };
}

it('returns a useful reply to an approved one-way message under Ask first through the real runner', async () => {
  const { workspace, runAction } = await setupRuntime();
  const source = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: null }).session;
  const recipient = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: null }).session;
  q.setAgentCoordinationPolicy('global', '1', 'ask');
  let replyId = '';
  harness!.onTurn(async turn => {
    const chatId = verifySessionCredential(turn.session.ctx.env?.RI_SESSION_CREDENTIAL, home!.token)!;
    if (chatId === recipient.id) {
      expect(turn.message).toContain('Review this implementation.');
      const reply = await runAction('message_agent', { target: `session:${source.id}`, request_id: 'one-way-review-reply', content: 'The implementation passes review.', response: 'none' }, { remote: true, actor: { source: 'ai', sessionId: chatId } });
      expect(reply).toMatchObject({ ok: true, result: { status: 'queued' } });
      if (reply.ok) replyId = (reply.result as { id: string }).id;
      await turn.say('The findings were sent to the original chat.');
    } else {
      expect(chatId).toBe(source.id);
      expect(turn.message).toContain('The implementation passes review.');
      await turn.say('The review is ready for the user.');
    }
  });
  const { startAgentCoordination, drainAgentCoordination } = await import('./service');
  startAgentCoordination();
  const initial = await runAction('message_agent', { target: `session:${recipient.id}`, request_id: 'one-way-review', content: 'Review this implementation.', response: 'none' }, { remote: true, actor: { source: 'ai', sessionId: source.id } });
  expect(initial).toMatchObject({ ok: true, result: { status: 'awaiting_approval' } });
  if (!initial.ok) throw new Error(initial.error.message);
  q.decideAgentDelivery((initial.result as { id: string }).id, 'allow');
  await drainAgentCoordination();
  await vi.waitFor(() => expect(q.getLastChatEventBySource(source.id, 'agent')?.content).toBe('The review is ready for the user.'), { timeout: 10_000, interval: 25 });
  expect(q.getAgentDelivery(replyId)).toMatchObject({ status: 'accepted', targetSessionId: source.id });
  for (const chat of [source, recipient]) {
    expect(q.pendingAgentApprovals(chat.id)).toEqual([]);
    expect(q.agentCoordinationPolicy(chat.id).policy).toBe('ask');
    expect(q.listAgentRequests(chat.id)).toEqual([]);
  }
}, 15_000);

it('runs a coordinator delegation through executor consultation and returns the finished work automatically', async () => {
  const { workspace, main, agentMain, runAction, postMessage, messageInput, context } = await setupRuntime();
  harness!.onTurn(async turn => {
    const chatId = verifySessionCredential(turn.session.ctx.env?.RI_SESSION_CREDENTIAL, home!.token);
    expect(chatId).toBeTruthy();
    const chat = q.getChatSession(chatId!)!;
    const ctx = { remote: true, actor: { source: 'ai' as const, sessionId: chat.id } };
    if (chat.id === main.id && !turn.message.includes('[Ri agent request')) {
      expect(await runAction('delegate_work', { workspace_id: workspace.id, request_id: 'runtime-work', prompt: 'Fix the login redirect.', provider: 'claude' }, ctx)).toMatchObject({ ok: true });
      await turn.say('The work is delegated. I will return with the result.');
    } else if (chat.id === agentMain.id) {
      await turn.say('Preserve the destination through login.');
    } else if (chat.type === 'execution' && !turn.message.includes('[Ri agent request')) {
      expect(await runAction('message_agent', { response: 'required', target: 'agent', request_id: 'runtime-context', content: 'What should happen after login?' }, ctx)).toMatchObject({ ok: true });
      await turn.say('Waiting for the project context.');
    } else if (chat.type === 'execution') {
      expect(turn.message).toContain('Preserve the destination');
      await turn.say('The login redirect is implemented and verified.');
    } else {
      expect(turn.message).toContain('implemented and verified');
      await turn.say('Your login fix is ready for review.');
    }
  });
  const { startAgentCoordination } = await import('./service');
  startAgentCoordination();
  const initial = await postMessage(messageInput.parse({ params: { id: main.id }, body: { content: 'Fix the login behavior in Frontend.' } }), context('http://localhost:42241/api/sessions/send'));
  expect(initial.ok).toBe(true);
  await vi.waitFor(() => expect(q.getLastChatEventBySource(main.id, 'agent')?.content).toBe('Your login fix is ready for review.'), { timeout: 15_000, interval: 25 });
  const [delegation] = q.listAgentRequests(main.id);
  expect(delegation).toMatchObject({ status: 'completed', kind: 'delegation' });
  expect(q.terminalAgentDelivery(delegation.id)?.payload.content).toBe('The login redirect is implemented and verified.');
  expect(q.listAgentRequests(delegation.targetSessionId!)).toMatchObject([{ status: 'completed', kind: 'question' }]);
  expect(q.terminalAgentDelivery(q.listAgentRequests(delegation.targetSessionId!)[0].id)?.payload.content).toBe('Preserve the destination through login.');
  expect(q.terminalAgentDelivery(delegation.id)).toMatchObject({ status: 'accepted', targetSessionId: main.id });
  expect(harness!.sessions).toHaveLength(3);
}, 20_000);

it('returns a failed provider result as failure instead of reporting a successful delegation', async () => {
  const { workspace, main, runAction, postMessage, messageInput, context } = await setupRuntime();
  harness!.onTurn(async turn => {
    const chatId = verifySessionCredential(turn.session.ctx.env?.RI_SESSION_CREDENTIAL, home!.token)!;
    if (chatId !== main.id) throw new Error('failure from provider');
    if (!turn.message.includes('[Ri agent request')) {
      expect(await runAction('delegate_work', { workspace_id: workspace.id, request_id: 'failed-runtime', prompt: 'Investigate.', provider: 'claude' },
        { remote: true, actor: { source: 'ai', sessionId: main.id } })).toMatchObject({ ok: true });
      await turn.say('The investigation has started.');
    } else {
      expect(turn.message).toContain('failure from provider');
      await turn.say('The investigation failed and needs attention.');
    }
  });
  (await import('./service')).startAgentCoordination();
  await postMessage(messageInput.parse({ params: { id: main.id }, body: { content: 'Investigate the problem.' } }), context('http://localhost:42241/api/sessions/send'));
  await vi.waitFor(() => expect(q.getLastChatEventBySource(main.id, 'agent')?.content).toBe('The investigation failed and needs attention.'), { timeout: 15_000, interval: 25 });
  const [request] = q.listAgentRequests(main.id);
  expect(request.status).toBe('failed');
  expect(q.getRun(request.runId!)?.status).toBe('failed');
  expect(q.terminalAgentDelivery(request.id)).toMatchObject({ kind: 'failed', status: 'accepted' });
}, 20_000);

it('supplies held messages to a human turn without assigning their owed work, then starts one assignment on release', async () => {
  const {main,agentMain,runAction,postMessage,messageInput,context}=await setupRuntime();
  q.setAgentCoordinationHold(agentMain.id,true);
  const actor={remote:true,actor:{source:'ai' as const,sessionId:main.id}};
  let requestId='';
  for(let n=0;n<5;n++) {
    const result=await runAction('message_agent',{target:`session:${agentMain.id}`,request_id:`held-${n}`,content:`Held material ${n}`,response:n===0?'required':'none'},actor);
    expect(result.ok).toBe(true);
    if(n===0 && result.ok) requestId=(result.result as {request_id:string}).request_id;
  }
  await (await import('./service')).drainAgentCoordination();
  expect(harness!.sessions).toHaveLength(0);
  harness!.onTurn(async turn=>{
    const chatId=verifySessionCredential(turn.session.ctx.env?.RI_SESSION_CREDENTIAL,home!.token)!;
    if(chatId===main.id) { await turn.say('The assignment outcome was received.'); return; }
    if(turn.message.includes('Human inspection')) {
      for(let n=0;n<5;n++) expect(turn.message).toContain(`Held material ${n}`);
      await turn.say('Human turn output is context, not the owed answer.');
    } else {
      expect(turn.message).toContain('Inspect the current state');
      await turn.say('This is the assigned outcome.');
    }
  });
  await postMessage(messageInput.parse({params:{id:agentMain.id},body:{content:'Human inspection'}}),context('http://localhost:42241/api/sessions/send'));
  await vi.waitFor(()=>expect(q.getLastChatEventBySource(agentMain.id,'agent')?.content).toBe('Human turn output is context, not the owed answer.'));
  expect(q.getAgentRequest(requestId)).toMatchObject({status:'queued',runId:null});
  expect(q.getChatSession(agentMain.id)?.coordinationHeldAt).toBeTruthy();
  const readBy=q.initialAgentDelivery(requestId)!.acceptedByRunId;
  q.setAgentCoordinationHold(agentMain.id,false);
  await (await import('./service')).drainAgentCoordination();
  await vi.waitFor(()=>expect(q.getAgentRequest(requestId)?.status).toBe('completed'));
  expect(q.terminalAgentDelivery(requestId)?.payload.content).toBe('This is the assigned outcome.');
  expect(q.getAgentRequest(requestId)?.runId).not.toBe(readBy);
  expect(q.initialAgentDelivery(requestId)?.acceptedByRunId).toBe(readBy);
},20_000);

it('keeps the producing assignment when human input folds into its active native turn', async () => {
  const {main,agentMain,runAction,postMessage,messageInput,context}=await setupRuntime();
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  harness!.onTurn(async turn=>{
    const chatId=verifySessionCredential(turn.session.ctx.env?.RI_SESSION_CREDENTIAL,home!.token)!;
    if(chatId===agentMain.id) {
      await gate;
      expect(turn.session.messages.some(message=>message.includes('Preserve the existing API'))).toBe(true);
      await turn.say('Reconciled the human direction and finished the assignment.');
    } else await turn.say('Result received.');
  });
  const result=await runAction('message_agent',{target:`session:${agentMain.id}`,request_id:'human-overlap',content:'Implement the change.',response:'required'},{remote:true,actor:{source:'ai',sessionId:main.id}});
  expect(result.ok).toBe(true); if(!result.ok) return;
  const id=(result.result as {request_id:string}).request_id;
  await (await import('./service')).drainAgentCoordination();
  await vi.waitFor(()=>expect(q.getAgentRequest(id)?.status).toBe('working'));
  const assigned=q.getAgentRequest(id)!.runId;
  await postMessage(messageInput.parse({params:{id:agentMain.id},body:{content:'Preserve the existing API'}}),context('http://localhost:42241/api/sessions/send'));
  await vi.waitFor(()=>expect(harness!.sessions[0].messages).toHaveLength(2));
  expect(q.getAgentRequest(id)?.runId).toBe(assigned);
  release();
  await vi.waitFor(()=>expect(q.getAgentRequest(id)?.status).toBe('completed'));
  expect(q.terminalAgentDelivery(id)?.payload).toMatchObject({humanDirected:true,content:'Reconciled the human direction and finished the assignment.'});
  expect(q.getAgentRequest(id)?.runId).toBe(assigned);
},20_000);

it('forwards once into a new chat with the selected model and effort and no automatic return', async () => {
  const { main, workspace } = await setupRuntime();
  const generateNativeTitle = vi.fn(async () => 'Shared findings review');
  mockNativeTitle(generateNativeTitle);
  harness!.onTurn(async turn => { await turn.say('The shared review is complete.'); });
  const selected = q.insertChatEvent({ sessionId: main.id, role: 'assistant', source: 'agent', content: 'Full original review and findings.' })!;
  const input = { sendId: 'new-human-share', sourceEventId: selected.id, directions: 'Check these findings.', launch: { workspaceId: workspace.id, provider: 'claude' as const, model: 'sonnet', effort: 'high' as const } };
  const { forwardToChat } = await import('./human');
  const first = await forwardToChat(input);
  await (await import('./service')).drainAgentCoordination();
  await vi.waitFor(() => expect(q.getAgentDelivery(first.id)?.status).toBe('accepted'));
  const second = await forwardToChat(input);
  await (await import('./service')).drainAgentCoordination();
  expect(second.id).toBe(first.id);
  const delivery = q.getAgentDelivery(first.id)!;
  expect(q.getChatSession(delivery.targetSessionId!)!).toMatchObject({ model: 'sonnet', effort: 'high' });
  await vi.waitFor(() => expect(q.getChatSession(delivery.targetSessionId!)).toMatchObject({ label: 'Shared findings review', labelSource: 'native' }));
  expect(q.getExecution(q.getChatSession(delivery.targetSessionId!)!.executionId!)?.label).toBe('Shared findings review');
  expect(generateNativeTitle).toHaveBeenCalledExactlyOnceWith('Check these findings.\n\nFull original review and findings.', expect.any(Object));
  expect(q.listChatSessions({ workspaceId: workspace.id }).filter(chat => chat.type === 'execution')).toHaveLength(1);
  expect(q.listAgentRequests(main.id)).toHaveLength(0);
  await vi.waitFor(() => expect(q.getLastChatEventBySource(delivery.targetSessionId!, 'agent')?.content).toBe('The shared review is complete.'));
  expect(q.getLastChatEventBySource(main.id, 'agent')?.id).toBe(selected.id);
  expect(q.getChatEventById(delivery.eventId)?.raw).toMatchObject({ agentCoordination: { senderKind: 'human', sourceEventId: selected.id, directions: 'Check these findings.' } });
}, 20_000);

it.each(['untitled', 'named', 'cleared', 'main'] as const)('preserves title ownership when forwarding to an existing %s chat', async kind => {
  const { main, workspace, agentMain } = await setupRuntime();
  const generateNativeTitle = vi.fn(async () => 'Deployment review');
  mockNativeTitle(generateNativeTitle);
  harness!.onTurn(async turn => { await turn.say('The deployment review is complete.'); });
  const target = kind === 'main' ? agentMain : q.createExecutionWithChat({
    workspaceId: workspace.id, harness: 'claude', label: kind === 'named' ? 'Chosen name' : null,
  }).session;
  if (kind === 'cleared') q.updateChatSession(target.id, { label: null });
  const selected = q.insertChatEvent({ sessionId: main.id, role: 'assistant', source: 'agent', content: 'Review the deployment checklist.' })!;
  const { forwardToChat } = await import('./human');
  const delivery = await forwardToChat({ sendId: 'existing-share', sourceEventId: selected.id, directions: '', target: target.id });
  await (await import('./service')).drainAgentCoordination();
  await vi.waitFor(() => expect(q.getAgentDelivery(delivery.id)?.status).toBe('accepted'));
  await vi.waitFor(() => expect(q.getLastChatEventBySource(target.id, 'agent')?.content).toBe('The deployment review is complete.'));
  if (kind === 'untitled') {
    await vi.waitFor(() => expect(q.getChatSession(target.id)?.label).toBe('Deployment review'));
    expect(q.getExecution(target.executionId!)?.label).toBe('Deployment review');
    expect(generateNativeTitle).toHaveBeenCalledExactlyOnceWith('Review the deployment checklist.', expect.any(Object));
  } else {
    expect(q.getChatSession(target.id)).toMatchObject({ label: kind === 'named' ? 'Chosen name' : null });
    expect(generateNativeTitle).not.toHaveBeenCalled();
  }
}, 20_000);

it.each(['at', 'cron'] as const)('delivers an unattended %s message under Ask first defaults without an approval or automatic fireback', async kind => {
  const {main,agentMain,runAction} = await setupRuntime();
  q.setAgentCoordinationPolicy('global','1','ask');
  q.setAgentCoordinationPolicy('agent',agentMain.workspaceId!,'ask');
  const content = 'Continue your current work. Commit when you are ready.';
  const received: string[] = [];
  harness!.onTurn(async turn => {
    const chatId = verifySessionCredential(turn.session.ctx.env?.RI_SESSION_CREDENTIAL,home!.token)!;
    if (chatId === agentMain.id) {
      received.push(turn.message);
      await turn.say('Continuing the work.');
      return;
    }
    expect(q.agentCoordinationPolicy(chatId)).toMatchObject({policy:'allow',source:'chat'});
    expect(await runAction('message_agent',{response:'none',target:`session:${agentMain.id}`,request_id:'scheduled-exact-send',content},{remote:true,actor:{source:'ai',sessionId:chatId}})).toMatchObject({ok:true,result:{status:'queued'}});
    await turn.say('The scheduled message is queued for delivery.');
  });
  (await import('./service')).startAgentCoordination();
  const trigger = q.createTrigger({name:'Scheduled message',targetKind:'coordinator',harness:'claude',prompt:'Send the requested message once.',kind,runAt:kind==='at'?new Date().toISOString():null,cronExpression:kind==='cron'?'* * * * *':null});
  const {run,chatSession} = await (await import('@/lib/runs/dispatch')).dispatchRun({trigger,triggerKind:kind,scheduledFor:new Date().toISOString()});
  await vi.waitFor(()=>expect(received).toHaveLength(1),{timeout:10_000,interval:25});
  const deliveries = q.activeCoordinationChats(chatSession!.id);
  expect(deliveries.starting).toBe(false);
  expect(received[0]).toContain(content);
  expect(q.pendingAgentApprovals(chatSession!.id)).toEqual([]);
  expect(q.listAgentRequests(chatSession!.id)).toEqual([]);
  await vi.waitFor(()=>expect(q.getRun(run.id)?.status).toBe('completed'));
  expect(q.listChatEvents(main.id)).toEqual([]);
  expect(harness!.sessions).toHaveLength(2);
},15_000);

it('allows a scheduled assignment to delegate and receive the finished outcome under Ask first defaults', async () => {
  const {workspace,runAction} = await setupRuntime();
  q.setAgentCoordinationPolicy('global','1','ask');
  harness!.onTurn(async turn => {
    const chatId = verifySessionCredential(turn.session.ctx.env?.RI_SESSION_CREDENTIAL,home!.token)!;
    const chat = q.getChatSession(chatId)!;
    if (chat.type === 'execution') {
      await turn.say('The scheduled review is complete.');
    } else if (turn.message.includes('[Ri agent request')) {
      expect(turn.message).toContain('The scheduled review is complete.');
      await turn.say('Your scheduled review is ready.');
    } else {
      expect(await runAction('delegate_work',{workspace_id:workspace.id,request_id:'scheduled-review',prompt:'Review the implementation.',provider:'claude'},{remote:true,actor:{source:'ai',sessionId:chatId}})).toMatchObject({ok:true});
      await turn.say('The review is underway.');
    }
  });
  (await import('./service')).startAgentCoordination();
  const trigger = q.createTrigger({name:'Scheduled review',targetKind:'coordinator',harness:'claude',prompt:'Delegate the review and bring back the outcome.',kind:'at',runAt:new Date().toISOString()});
  const {chatSession} = await (await import('@/lib/runs/dispatch')).dispatchRun({trigger,triggerKind:'at'});
  await vi.waitFor(()=>expect(q.getLastChatEventBySource(chatSession!.id,'agent')?.content).toBe('Your scheduled review is ready.'),{timeout:15_000,interval:25});
  const [request] = q.listAgentRequests(chatSession!.id);
  expect(request).toMatchObject({status:'completed',kind:'delegation'});
  expect(q.pendingAgentApprovals(chatSession!.id)).toEqual([]);
  expect(q.agentCoordinationPolicy(request.targetSessionId!).policy).toBe('allow');
},20_000);

it('surfaces a scheduled send blocked by a later human policy change as failed instead of completed', async () => {
  const {agentMain,runAction} = await setupRuntime();
  q.setAgentCoordinationPolicy('global','1','ask');
  harness!.onTurn(async turn => {
    const chatId = verifySessionCredential(turn.session.ctx.env?.RI_SESSION_CREDENTIAL,home!.token)!;
    // A person can still change the chat policy after the automation starts.
    q.setAgentCoordinationPolicy('chat',chatId,'ask');
    expect(await runAction('message_agent',{response:'none',target:`session:${agentMain.id}`,request_id:'human-policy-changed',content:'Scheduled message.'},{remote:true,actor:{source:'ai',sessionId:chatId}})).toMatchObject({ok:true,result:{status:'awaiting_approval'}});
    await turn.say('This message needs your approval before it can be sent.');
  });
  const trigger = q.createTrigger({name:'Changed policy',targetKind:'coordinator',harness:'claude',prompt:'Send the message.',kind:'at',runAt:new Date().toISOString()});
  const {run,chatSession} = await (await import('@/lib/runs/dispatch')).dispatchRun({trigger,triggerKind:'at'});
  await vi.waitFor(()=>expect(q.getRun(run.id)).toMatchObject({status:'failed',errorCode:'coordination_approval_required'}),{timeout:10_000,interval:25});
  expect(q.getTrigger(trigger.id)?.lastRunStatus).toBe('failed');
  expect(q.pendingAgentApprovals(chatSession!.id)).toMatchObject([{sourceRunId:run.id,status:'awaiting_approval'}]);
  expect(q.listChatEvents(agentMain.id)).toEqual([]);
},15_000);

it("shares the pad with the person's own message as they saw it, and never with a message an agent writes", async () => {
  const { workspace, runAction, postMessage, messageInput, context } = await setupRuntime();
  const source = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: null }).session;
  const recipient = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: null }).session;
  q.saveExecutionScratchpad(recipient.executionId!, 'Stored private notes', '');
  const received: string[] = [];
  harness!.onTurn(async turn => { received.push(turn.message); await turn.say('Noted.'); });

  // The person's send: the pad as their screen showed it, whatever was saved.
  const url = `http://localhost:42241/api/sessions/${recipient.id}/messages`;
  await postMessage(messageInput.parse({ params: { id: recipient.id }, body: { content: 'Plan from [[scratchpad]]', scratchpad: 'What I see right now' } }), context(url));
  await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 10_000, interval: 25 });
  expect(received[0]).toContain('<scratchpad>\nWhat I see right now\n</scratchpad>');
  expect(received[0]).not.toContain('Stored private notes');

  // An agent naming the pad in a message to that chat gets nothing from it.
  const { startAgentCoordination, drainAgentCoordination } = await import('./service');
  startAgentCoordination();
  const sent = await runAction('message_agent', { target: `session:${recipient.id}`, request_id: 'quote-the-pad', content: 'Quote [[scratchpad]] back to me.', response: 'none' }, { remote: true, actor: { source: 'ai', sessionId: source.id } });
  expect(sent).toMatchObject({ ok: true });
  await drainAgentCoordination();
  await vi.waitFor(() => expect(received).toHaveLength(2), { timeout: 10_000, interval: 25 });
  expect(received[1]).toContain('<scratchpad status="not shared" />');
  expect(received[1]).not.toContain('Stored private notes');
  expect(received[1]).not.toContain('What I see right now');
}, 20_000);

it('keeps a message\'s scratchpad copy through a retry and a resend, and shares nothing for a queued message from before copies were kept', async () => {
  const { workspace, postMessage, messageInput, context } = await setupRuntime();
  const chat = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: null }).session;
  q.saveExecutionScratchpad(chat.executionId!, 'Stored at the start', '');
  const received: string[] = [];
  harness!.onTurn(async turn => { received.push(turn.message); await turn.say('Noted.'); });
  const url = `http://localhost:42241/api/sessions/${chat.id}/messages`;
  const post = (body: Record<string, unknown>) => postMessage(messageInput.parse({ params: { id: chat.id }, body }), context(url));

  await post({ id: 'first-send-0001', content: 'Plan from [[scratchpad]]', scratchpad: 'What I saw at the first press' });
  await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 10_000, interval: 25 });
  q.saveExecutionScratchpad(chat.executionId!, 'Written after sending', 'Stored at the start');

  // A retry of the same message keeps its copy, whatever comes with it.
  await post({ id: 'first-send-0001', content: 'Plan from [[scratchpad]]', scratchpad: 'Something else' });
  expect(q.sharedScratchpadFor('first-send-0001')).toBe('What I saw at the first press');

  // Resending it as a new message shares the original's copy, not the pad now.
  await post({ content: 'Plan from [[scratchpad]]', resendOf: 'first-send-0001' });
  await vi.waitFor(() => expect(received).toHaveLength(2), { timeout: 10_000, interval: 25 });
  expect(received[1]).toContain('What I saw at the first press');
  expect(received[1]).not.toContain('Written after sending');

  // A message queued before copies were kept goes out sharing nothing.
  const { sendHumanMessage } = await import('@/lib/sessions/send-message');
  await sendHumanMessage(q.getChatSessionWithExecution(chat.id)!, {
    id: 'queued-before-0001', content: 'Old queued [[scratchpad]]', attachments: [], senderSessionId: null,
    actor: { source: 'human', sessionId: null, apiKeyId: null }, connectedContext: null, fromQueue: true, isExistingRetry: false,
  });
  await vi.waitFor(() => expect(received).toHaveLength(3), { timeout: 10_000, interval: 25 });
  expect(received[2]).toContain('<scratchpad status="not shared" />');
  expect(received[2]).not.toContain('Written after sending');
}, 20_000);

it('refuses a send whose scratchpad copy came from an out-of-date load, saving nothing', async () => {
  const { workspace, postMessage, messageInput, context } = await setupRuntime();
  const chat = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: null }).session;
  const first = q.saveExecutionScratchpad(chat.executionId!, 'What this screen loaded', '').record;
  await new Promise((resolve) => setTimeout(resolve, 5));
  q.saveExecutionScratchpad(chat.executionId!, 'Edited on another screen', 'What this screen loaded');
  const url = `http://localhost:42241/api/sessions/${chat.id}/messages`;
  const result = await postMessage(messageInput.parse({ params: { id: chat.id }, body: {
    id: 'stale-copy-0001', content: 'Plan from [[scratchpad]]', scratchpad: 'What this screen loaded', scratchpadVersion: first.updatedAt,
  } }), context(url));
  const response = operationResponse(result);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: expect.stringContaining('changed somewhere else') });
  expect(q.getChatEventById('stale-copy-0001')).toBeFalsy();
  expect(q.sharedScratchpadFor('stale-copy-0001')).toBeUndefined();
}, 20_000);

it.each([
  { update: true, status: 'completed', kind: 'answer', told: 'The palette passes review.' },
  { update: false, status: 'failed', kind: 'failed', told: 'Process restarted while this run was active.' },
])('an assignment cut off by Ri going down is $status (someone pressed Update now: $update), and the chat that asked hears it once', async ({ update, status, kind, told }) => {
  const { workspace, runAction } = await setupRuntime();
  const source = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: null }).session;
  const target = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: null }).session;
  const heard: string[] = [];
  let turns = 0;
  harness!.onTurn(async turn => {
    if (verifySessionCredential(turn.session.ctx.env?.RI_SESSION_CREDENTIAL, home!.token) === source.id) { heard.push(turn.message); await turn.say('Noted.'); return; }
    if (++turns === 1) {
      await turn.say('Looking at the palette.');
      await new Promise<void>(resolve => { turn.signal.addEventListener('abort', () => resolve()); });
      return;
    }
    expect(turn.message).toContain('Continue where you left off.');
    await turn.say('The palette passes review.');
  });
  const { drainAgentCoordination, recoverAgentCoordination } = await import('./service');
  await runAction('message_agent', { target: `session:${target.id}`, request_id: 'palette', content: 'Review the palette.', response: 'required' }, { remote: true, actor: { source: 'ai', sessionId: source.id } });
  await drainAgentCoordination();
  await vi.waitFor(() => expect(q.listRecentChatEvents(target.id, 5).some(event => event.content === 'Looking at the palette.')).toBe(true));

  await restartRi(harness!, { update });
  recoverAgentCoordination();
  await vi.waitFor(async () => { await drainAgentCoordination(); expect(q.listAgentRequests(source.id)[0].status).toBe(status); }, { timeout: 10_000 });
  await vi.waitFor(async () => { await drainAgentCoordination(); expect(heard).toHaveLength(1); }, { timeout: 10_000 });
  expect(heard[0]).toContain(told);
  expect(heard[0]).not.toContain('Human direction');
  const [request] = q.listAgentRequests(source.id);
  expect(q.listAgentDeliveries(request.id).filter(row => row.kind !== 'request').map(row => row.kind)).toEqual([kind]);
  expect(q.getRun(request.runId!)?.status).toBe(status);
  expect(turns).toBe(update ? 2 : 1);
}, 30_000);

/** A chat that asks another, and what each heard. `work` is the asked chat's turn, by number. */
async function askedAcrossUpdate(work: (turn: FakeTurn, number: number) => Promise<unknown>) {
  const { workspace, runAction } = await setupRuntime();
  const chat = () => q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: null }).session;
  const [source, target] = [chat(), chat()];
  const heard: string[] = [];
  const seen: string[] = [];
  harness!.onTurn(async turn => {
    if (verifySessionCredential(turn.session.ctx.env?.RI_SESSION_CREDENTIAL, home!.token) === source.id) { heard.push(turn.message); await turn.say('Noted.'); return; }
    seen.push(turn.message);
    await work(turn, seen.length);
  });
  const { drainAgentCoordination } = await import('./service');
  await runAction('message_agent', { target: `session:${target.id}`, request_id: 'palette', content: 'Review the palette.', response: 'required' }, { remote: true, actor: { source: 'ai', sessionId: source.id } });
  await drainAgentCoordination();
  await vi.waitFor(() => { expect(seen).toHaveLength(1); expect(q.listAgentRequests(source.id)[0].status).toBe('working'); });
  const answered = () => vi.waitFor(async () => { await drainAgentCoordination(); expect(heard).toHaveLength(1); }, { timeout: 10_000 });
  return { source, target, heard, seen, answered };
}
const untilEnded = (turn: FakeTurn) => new Promise<void>(resolve => { turn.signal.addEventListener('abort', () => resolve()); });

it("carries on an assignment the update ended before the agent's first word", async () => {
  const { heard, seen, answered } = await askedAcrossUpdate(async (turn, number) => {
    if (number === 1) await untilEnded(turn);
    else await turn.say('The palette passes review.');
  });
  expect(await restartRi(harness!, { update: true })).toMatchObject({ pickedUp: 1 });
  await answered();
  expect(seen[1]).toContain('Continue where you left off.');
  expect(heard[0]).toContain('The palette passes review.');
}, 30_000);

it('tells the chat that asked when the one the update ended cannot be started again', async () => {
  const { source, target, heard, answered } = await askedAcrossUpdate(async turn => { await turn.say('Looking at the palette.'); await untilEnded(turn); });
  await vi.waitFor(() => expect(q.listRecentChatEvents(target.id, 5).some(event => event.content === 'Looking at the palette.')).toBe(true));
  const dispatch = await import('@/lib/runs/dispatch');
  const ready = vi.spyOn(dispatch, 'ensureWorktreeReady').mockResolvedValue({ ok: false, error: 'The folder is gone.' } as never);
  try {
    expect(await restartRi(harness!, { update: true })).toMatchObject({ pickedUp: 1 });
    await vi.waitFor(() => expect(q.listRecentChatEvents(target.id, 5).some(event => event.content?.includes('The folder is gone.'))).toBe(true));
  } finally { ready.mockRestore(); }
  await answered();
  expect(q.listAgentRequests(source.id)[0].status).toBe('failed');
  expect(heard[0]).toContain('Process restarted while this run was active.');
}, 30_000);

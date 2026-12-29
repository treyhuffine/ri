import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Verifies the messages route's pre-flight behavior.
 *
 * Concurrent send: manual sends are NEVER gated on a run already in
 * flight against the execution. A follow-up reuses this chat's cached
 * AgentSession and the provider's native queue absorbs it. The route
 * used to run an execution-level mutex pre-flight that rejected a
 * user's own in-flight `trigger='manual'` turn with a misleading "a
 * scheduled run is in flight" 409; that gate is gone.
 *
 * Budget pre-flight remains, with one carve-out for retries: clients
 * re-POST the same `body.id` after a transient failure. Rejecting the
 * retry would surface an error while the original send is still in
 * flight, so the route peeks `getChatEventById(body.id)` first and
 * skips the budget gate when the row already exists, falling through to
 * the orphan-healing path. This test covers:
 *
 *  1. Fresh send while a run is in flight → 201 (concurrent send allowed)
 *  2. Retry (same body.id existed) → 201, dispatch delegated to health
 *  3. Fresh send → 201 (happy path)
 *  4. Fresh send + budget block → 402; retry + budget block → 201
 */

const getChatEventById = vi.fn();
const getChatSessionWithExecution = vi.fn();
const getExecution = vi.fn();
const insertChatEvent = vi.fn();
const materializeEventRefs = vi.fn();
const recordSkillUse = vi.fn();
/** A chat tied to a Slack or Buzz conversation mirrors what the person types there, and says there why a message was refused. */
const queueConversationHumanMessage = vi.fn();
const failConversationMessage = vi.fn();
const budgetGate = vi.fn(() => 'ok');
const dispatch = vi.fn(async () => {});
/** The options the route passed to the last dispatch (`onTaken`, `onQueued`, …). */
let dispatchOptions: { onTaken?: () => void; selectedSkillNames?: string[] } = {};
const PREPARATION_REF = { generation: 1, kind: 'preparation' as const };
const beginDispatchPreparation = vi.fn((id: string) => {
  void id;
  return PREPARATION_REF;
});
const endDispatchPreparation = vi.fn();
/** The saved message is held from the save until its dispatch has it. */
const releaseMessage = vi.fn();
const beginMessagePreparation = vi.fn((eventId: string) => {
  void eventId;
  return releaseMessage;
});
const ensureWorktreeReady = vi.fn(async () => ({ ok: true }) as { ok: true } | { ok: false; error: string });
const healthCheckSession = vi.fn(async () => {});
const expandMarkers = vi.fn(async (s: string) => s);
const expandEntityMarkers = vi.fn((s: string) => s);
const deriveAndSetSessionLabel = vi.fn(async () => {});
const getWorkspace = vi.fn();
const skipOnboardingStepOnScreen = vi.fn((id: string) => {
  void id;
  return false;
});

// Mocks reference the top-level spy fns via untyped pass-through. The
// `as never` casts paper over `vi.fn()`'s very-precise default
// signature — these factories just need to delegate.
vi.mock('@/lib/db/queries', () => ({
  getHome: () => ({ kind: 'personal' }),
  isTeamError: () => false,
  isTeamChatError: () => false,
  getChatEventById: (id: string) => (getChatEventById as unknown as (id: string) => unknown)(id),
  getChatSessionWithExecution: (id: string) =>
    (getChatSessionWithExecution as unknown as (id: string) => unknown)(id),
  insertChatEvent: (input: unknown) =>
    (insertChatEvent as unknown as (input: unknown) => unknown)(input),
  materializeEventRefs: (a: string, b: string, c: string) =>
    (materializeEventRefs as unknown as (...args: unknown[]) => unknown)(a, b, c),
  recordSkillUse: (name: string) => recordSkillUse(name),
  getExecution: (id: string) => (getExecution as unknown as (id: string) => unknown)(id),
  getWorkspace: (id: string) => (getWorkspace as unknown as (id: string) => unknown)(id),
  getChatSession: (id: string) => (getChatSessionWithExecution as unknown as (id: string) => unknown)(id),
  skipOnboardingStepOnScreen: (id: string) => skipOnboardingStepOnScreen(id),
  // No coordination request rides on these sends.
  failAgentRequestForMessage: () => false,
  agentRequestMessageRefusal: () => null,
  queueConversationHumanMessage: (sessionId: string, eventId: string) => queueConversationHumanMessage(sessionId, eventId),
  failConversationMessage: (eventId: string, reason: string) => failConversationMessage(eventId, reason),
  // None of these sends mentions @scratchpad, so nothing is shared.
  shareScratchpadWithMessage: () => {},
  sharedScratchpadFor: () => undefined,
  checkScratchpadCopy: () => {},
}));

// A local token, so the real session-credential module can mint and verify.
vi.mock('@/lib/auth/config-file', () => ({ readAuthConfig: () => ({ localToken: 'test-token' }) }));

vi.mock('@/lib/runs/budget', () => ({
  budgetGate: () => (budgetGate as unknown as () => string)(),
}));

vi.mock('@/lib/runs/dispatch', () => ({
  ensureWorktreeReady: (id: string, exec: unknown) =>
    (ensureWorktreeReady as unknown as (id: string, exec: unknown) => Promise<unknown>)(id, exec),
}));

vi.mock('@/lib/executor/adapter', () => ({
  beginDispatchPreparation: (id: string) => beginDispatchPreparation(id),
  beginMessagePreparation: (eventId: string) => beginMessagePreparation(eventId),
  dispatch: async (id: string, content: string, options: { onTaken?: () => void; selectedSkillNames?: string[] } = {}) => {
    dispatchOptions = options;
    return (dispatch as unknown as (id: string, content: string) => Promise<void>)(id, content);
  },
  endDispatchPreparation: (id: string, ref: unknown) => endDispatchPreparation(id, ref),
}));

vi.mock('@/lib/executor/health', () => ({
  healthCheckSession: async (id: string, opts?: unknown) =>
    (healthCheckSession as unknown as (id: string, opts?: unknown) => Promise<void>)(id, opts),
  // As the real one: the refusal is an error row orphan recovery treats as final.
  recordSendRefused: (sessionId: string, messageId: string, reason: string) =>
    (insertChatEvent as unknown as (input: unknown) => unknown)({ sessionId, role: 'system', source: 'error', content: reason, raw: { subtype: 'send_refused', messageId } }),
}));

vi.mock('@/lib/attachments/expand-markers', () => ({
  expandMarkers: async (s: string, attachments?: unknown) =>
    (expandMarkers as unknown as (s: string, attachments?: unknown) => Promise<string>)(s, attachments),
}));

vi.mock('@/lib/entity-refs/expand-markers', () => ({
  expandEntityMarkers: (s: string, sessionId: string) =>
    (expandEntityMarkers as unknown as (s: string, sessionId: string) => string)(s, sessionId),
}));

vi.mock('@/lib/sessions/derive-label', () => ({
  deriveAndSetSessionLabel: async (a: string, b: string, c: string) =>
    (deriveAndSetSessionLabel as unknown as (...args: unknown[]) => Promise<void>)(a, b, c),
}));

const freezeConnectedContext = vi.fn();
vi.mock('@/lib/mcp-apps/service', () => ({
  freezeConnectedContext: (...args: unknown[]) => (freezeConnectedContext as unknown as (...a: unknown[]) => Promise<unknown>)(...args),
}));

import { isTitleOnItsWay, titleSettled } from '@/lib/sessions/title-progress';
import { POST } from './route';

const SESSION_ID = 'sess-1';
const EXECUTION_ID = 'exec-1';
const CLIENT_ID = '019e6754-fbfb-7ec3-9d2e-1234567890ab';

function makeRequest(body: Record<string, unknown>): NextRequest {
  return new Request('http://localhost/api/sessions/sess-1/messages', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  }) as unknown as NextRequest;
}

function makeParams() {
  return { params: Promise.resolve({ id: SESSION_ID }) };
}

beforeEach(() => {
  getChatEventById.mockReset();
  getChatSessionWithExecution.mockReset();
  skipOnboardingStepOnScreen.mockReset().mockReturnValue(false);
  insertChatEvent.mockReset();
  materializeEventRefs.mockReset();
  recordSkillUse.mockReset();
  queueConversationHumanMessage.mockReset();
  failConversationMessage.mockReset();
  getExecution.mockReset().mockReturnValue({ id: EXECUTION_ID, workspaceId: 'ws-1', worktreePath: null });
  budgetGate.mockReset().mockReturnValue('ok');
  dispatch.mockReset().mockResolvedValue(undefined);
  beginDispatchPreparation.mockReset().mockReturnValue(PREPARATION_REF);
  endDispatchPreparation.mockReset();
  releaseMessage.mockReset();
  beginMessagePreparation.mockReset().mockReturnValue(releaseMessage);
  ensureWorktreeReady.mockReset().mockResolvedValue({ ok: true });
  healthCheckSession.mockReset().mockResolvedValue(undefined);
  expandMarkers.mockReset().mockImplementation(async (s: string) => s);
  expandEntityMarkers.mockReset().mockImplementation((s: string) => s);
  deriveAndSetSessionLabel.mockReset().mockResolvedValue(undefined);

  getChatSessionWithExecution.mockReturnValue({
    id: SESSION_ID,
    status: 'active',
    executionId: EXECUTION_ID,
    harness: 'claude',
    label: 'Test',
    workspaceId: 'ws-1',
  });
});

describe('POST /api/sessions/[id]/messages — pre-flight behavior', () => {
  it('takes skill selections from the original input before attached content expands', async () => {
    const content = 'please [[skill:review]] inspect this';
    getChatEventById.mockReturnValue(undefined);
    insertChatEvent.mockReturnValue({ id: CLIENT_ID, sessionId: SESSION_ID, role: 'user', source: 'user', content });
    expandMarkers.mockResolvedValue(`${content}\nAttached example: [[skill:ship]]`);
    const res = await POST(makeRequest({ content, id: CLIENT_ID }), makeParams());
    expect(res.status).toBe(201);
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalled());
    expect(dispatchOptions.selectedSkillNames).toEqual(['review']);
  });

  it('sends inline skills in place and counts each skill once without counting a retry', async () => {
    const content = 'please use [[skill:review]] then\n[[skill:ship]] and [[skill:Review]] on /tmp/review';
    const saved = { id: CLIENT_ID, sessionId: SESSION_ID, role: 'user', source: 'user', content };
    getChatEventById.mockReturnValue(undefined);
    insertChatEvent.mockReturnValue(saved);

    const res = await POST(makeRequest({ content, id: CLIENT_ID }), makeParams());
    expect(res.status).toBe(201);
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledWith(SESSION_ID, content));
    expect(recordSkillUse.mock.calls).toEqual([['review'], ['ship']]);

    getChatEventById.mockReturnValue(saved);
    insertChatEvent.mockReturnValue(null);
    const retry = await POST(makeRequest({ content, id: CLIENT_ID }), makeParams());
    expect(retry.status).toBe(201);
    expect(recordSkillUse.mock.calls).toEqual([['review'], ['ship']]);
  });

  it('fresh send while a run is in flight → 201 (concurrent send allowed)', async () => {
    // No prior chat_event for this body.id. A previous turn for this
    // chat is still running — the user's own in-flight `manual` run.
    // This must NOT be rejected: concurrent sends ride the provider's
    // native queue. (Regression guard for the misleading "a scheduled
    // run is in flight" 409 the execution-mutex pre-flight used to
    // throw against a user's own turn.)
    getChatEventById.mockReturnValue(undefined);
    insertChatEvent.mockReturnValue({
      id: CLIENT_ID,
      sessionId: SESSION_ID,
      role: 'user',
      source: 'user',
      content: 'hello',
    });

    const res = await POST(
      makeRequest({ content: 'hello', id: CLIENT_ID }),
      makeParams(),
    );
    expect(res.status).toBe(201);
    expect(insertChatEvent).toHaveBeenCalled();
    // Dispatch is fire-and-forget and now runs after the worktree self-heal
    // (`ensureWorktreeReady`) resolves — await that deferred continuation.
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledWith(SESSION_ID, 'hello'));
    expect(ensureWorktreeReady).toHaveBeenCalled();
    expect(beginDispatchPreparation).toHaveBeenCalledWith(SESSION_ID);
    await vi.waitFor(() => expect(endDispatchPreparation).toHaveBeenCalledWith(
      SESSION_ID,
      PREPARATION_REF,
    ));
  });

  it('retry of an existing send → 201 (budget pre-flight bypassed, health redispatches)', async () => {
    // body.id matches a previously-persisted chat_event row — this is
    // a retry. The original send is already in flight; the route skips
    // the budget pre-flight and delegates the redispatch decision to
    // the orphan-healing path.
    getChatEventById.mockReturnValue({
      id: CLIENT_ID,
      sessionId: SESSION_ID,
      role: 'user',
      source: 'user',
      content: 'hello',
    });
    // PK conflict → insertChatEvent returns null (existing row).
    insertChatEvent.mockReturnValue(null);

    const res = await POST(
      makeRequest({ content: 'hello', id: CLIENT_ID }),
      makeParams(),
    );
    expect(res.status).toBe(201);
    // healthCheckSession should be called with redispatchOrphans: true
    // (the route's existing retry path).
    expect(healthCheckSession).toHaveBeenCalledWith(SESSION_ID, { redispatchOrphans: true });
    // executor.dispatch should NOT be called directly on retry —
    // health's orphan logic owns the redispatch decision.
    expect(dispatch).not.toHaveBeenCalled();
    expect(beginDispatchPreparation).not.toHaveBeenCalled();
    // The first attempt already mirrored it to a connected conversation.
    expect(queueConversationHumanMessage).not.toHaveBeenCalled();
  });

  it('fresh send → 201 (happy path)', async () => {
    getChatEventById.mockReturnValue(undefined);
    insertChatEvent.mockReturnValue({
      id: CLIENT_ID,
      sessionId: SESSION_ID,
      role: 'user',
      source: 'user',
      content: 'hello',
    });

    const res = await POST(
      makeRequest({ content: 'hello', id: CLIENT_ID }),
      makeParams(),
    );
    expect(res.status).toBe(201);
    expect(insertChatEvent).toHaveBeenCalled();
    // Dispatch is fire-and-forget and now runs after the worktree self-heal
    // (`ensureWorktreeReady`) resolves — await that deferred continuation.
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledWith(SESSION_ID, 'hello'));
    expect(ensureWorktreeReady).toHaveBeenCalled();
    expect(queueConversationHumanMessage).toHaveBeenCalledExactlyOnceWith(SESSION_ID, CLIENT_ID);
  });

  it('says a title is on its way from the save until naming has it, or until the message goes nowhere', async () => {
    getChatEventById.mockReturnValue(undefined);
    insertChatEvent.mockReturnValue({ id: CLIENT_ID, sessionId: SESSION_ID, role: 'user', source: 'user', content: 'hello' });
    getChatSessionWithExecution.mockReturnValue({ id: SESSION_ID, status: 'active', executionId: EXECUTION_ID, harness: 'claude', label: null, workspaceId: 'ws-1' });
    const send = () => POST(makeRequest({ content: 'hello', id: CLIENT_ID }), makeParams());

    // Its folder is still being made: nothing is running, and it can't be renamed.
    let ready!: (value: { ok: boolean; error?: string }) => void;
    ensureWorktreeReady.mockReturnValue(new Promise((resolve) => { ready = resolve; }) as never);
    expect((await send()).status).toBe(201);
    expect(isTitleOnItsWay(SESSION_ID)).toBe(true);
    // The folder failed, so no agent takes the message and no title comes.
    ready({ ok: false, error: 'worktree gone' });
    await vi.waitFor(() => expect(isTitleOnItsWay(SESSION_ID)).toBe(false));

    // Taken: naming ends the wait, however soon the reply does.
    ensureWorktreeReady.mockResolvedValue({ ok: true });
    dispatch.mockImplementation(async () => { dispatchOptions.onTaken?.(); });
    await send();
    await vi.waitFor(() => expect(deriveAndSetSessionLabel).toHaveBeenCalledWith(SESSION_ID, 'hello', 'claude'));
    await vi.waitFor(() => expect(releaseMessage).toHaveBeenCalledTimes(2));
    expect(isTitleOnItsWay(SESSION_ID)).toBe(true);
    titleSettled(SESSION_ID);
  });

  it('never says a title is on its way for a chat that has one', async () => {
    getChatEventById.mockReturnValue(undefined);
    insertChatEvent.mockReturnValue({ id: CLIENT_ID, sessionId: SESSION_ID, role: 'user', source: 'user', content: 'hello' });
    ensureWorktreeReady.mockReturnValue(new Promise(() => {}) as never);
    await POST(makeRequest({ content: 'hello', id: CLIENT_ID }), makeParams());
    expect(isTitleOnItsWay(SESSION_ID)).toBe(false);
  });

  it('fresh send but worktree cannot be made ready → does NOT dispatch the agent', async () => {
    // Regression guard: if the per-execution worktree is gone and can't be
    // reprovisioned, the agent must not run (it would otherwise fall into
    // the workspace's main checkout). The route still 201s the persisted
    // message; it just never dispatches.
    getChatEventById.mockReturnValue(undefined);
    insertChatEvent.mockReturnValue({
      id: CLIENT_ID,
      sessionId: SESSION_ID,
      role: 'user',
      source: 'user',
      content: 'hello',
    });
    ensureWorktreeReady.mockResolvedValue({ ok: false, error: 'worktree gone' });

    const res = await POST(makeRequest({ content: 'hello', id: CLIENT_ID }), makeParams());
    expect(res.status).toBe(201);
    await vi.waitFor(() => expect(ensureWorktreeReady).toHaveBeenCalled());
    // Give any (incorrect) deferred dispatch a chance to fire, then assert it didn't.
    await new Promise((r) => setTimeout(r, 20));
    expect(dispatch).not.toHaveBeenCalled();
    expect(beginDispatchPreparation).toHaveBeenCalledWith(SESSION_ID);
    expect(endDispatchPreparation).toHaveBeenCalledWith(SESSION_ID, PREPARATION_REF);
    // And the chat says why, rather than the message sitting unanswered.
    expect(insertChatEvent).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: SESSION_ID, role: 'system', source: 'error', content: "This message wasn't sent: worktree gone" }),
    );
  });

  it('says in the chat why a message was refused before anything took it', async () => {
    getChatEventById.mockReturnValue(undefined);
    insertChatEvent.mockReturnValue({ id: CLIENT_ID, sessionId: SESSION_ID, role: 'user', source: 'user', content: 'hello' });
    const reason = "MacBook doesn't run agents yet. To turn it on, run `ri worker enroll` on it. Or set Bounce up on Mac Mini in its Setup tab.";
    dispatch.mockRejectedValue(new Error(reason));
    const res = await POST(makeRequest({ content: 'hello', id: CLIENT_ID }), makeParams());
    expect(res.status).toBe(201);
    await vi.waitFor(() =>
      expect(insertChatEvent).toHaveBeenCalledWith(expect.objectContaining({ sessionId: SESSION_ID, role: 'system', source: 'error', content: reason })),
    );
    // Final: the refusal names its message, so opening the chat never sends it after all.
    expect(insertChatEvent).toHaveBeenCalledWith(expect.objectContaining({ raw: { subtype: 'send_refused', messageId: CLIENT_ID } }));
    expect(failConversationMessage).toHaveBeenCalledWith(CLIENT_ID, reason);
  });

  it('settles a refused message even when the chat cannot record why, without an unhandled rejection', async () => {
    getChatEventById.mockReturnValue(undefined);
    insertChatEvent
      .mockReturnValueOnce({ id: CLIENT_ID, sessionId: SESSION_ID, role: 'user', source: 'user', content: 'hello' })
      // The refusal's row: the chat is gone from the database by now.
      .mockImplementationOnce(() => { throw new Error('FOREIGN KEY constraint failed'); });
    dispatch.mockRejectedValue(new Error('the harness would not start'));
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await POST(makeRequest({ content: 'hello', id: CLIENT_ID }), makeParams());
      expect(res.status).toBe(201);
      await vi.waitFor(() => expect(failConversationMessage).toHaveBeenCalledWith(CLIENT_ID, 'the harness would not start'));
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
      expect(logged).toHaveBeenCalledWith(
        `[send message] could not say in the chat why its message was not sent for ${SESSION_ID}:`, 'FOREIGN KEY constraint failed',
      );
    } finally {
      process.off('unhandledRejection', onUnhandled);
      logged.mockRestore();
    }
  });

  it('adds nothing when a turn fails after the message was taken: the turn says why itself', async () => {
    getChatEventById.mockReturnValue(undefined);
    insertChatEvent.mockReturnValue({ id: CLIENT_ID, sessionId: SESSION_ID, role: 'user', source: 'user', content: 'hello' });
    dispatch.mockImplementation(async () => {
      dispatchOptions.onTaken?.();
      throw new Error('the turn failed');
    });
    await POST(makeRequest({ content: 'hello', id: CLIENT_ID }), makeParams());
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(insertChatEvent).toHaveBeenCalledTimes(1);
    expect(failConversationMessage).not.toHaveBeenCalled();
  });

  it('an import nobody took over → 409, and nothing is saved or sent', async () => {
    getChatSessionWithExecution.mockReturnValue({
      id: SESSION_ID,
      status: 'active',
      executionId: EXECUTION_ID,
      harness: 'claude',
      workspaceId: 'ws-1',
      surfaceKind: 'imported_agent',
      externalSessionId: null,
    });
    getChatEventById.mockReturnValue(undefined);

    const res = await POST(makeRequest({ content: 'Hello', id: CLIENT_ID }), makeParams());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'session_is_import' });
    expect(insertChatEvent).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('fresh send + budget block → 402', async () => {
    getChatEventById.mockReturnValue(undefined);
    budgetGate.mockReturnValue('block');

    const res = await POST(
      makeRequest({ content: 'hello', id: CLIENT_ID }),
      makeParams(),
    );
    expect(res.status).toBe(402);
    const json = await (res as Response).json();
    expect(json.error).toBe('budget_exceeded');
    expect(insertChatEvent).not.toHaveBeenCalled();
  });

  it('retry + budget block → 201 (budget pre-flight bypassed on retry)', async () => {
    getChatEventById.mockReturnValue({ id: CLIENT_ID, sessionId: SESSION_ID, role: 'user', source: 'user', content: 'hello' });
    budgetGate.mockReturnValue('block');
    insertChatEvent.mockReturnValue(null);

    const res = await POST(
      makeRequest({ content: 'hello', id: CLIENT_ID }),
      makeParams(),
    );
    expect(res.status).toBe(201);
  });
});

/**
 * Provenance (docs/agents-view-spec.md Phase 4): a message another chat sends
 * carries that chat's signed credential. The route verifies it, records the
 * sender on the event, and labels the text the harness receives. A forged or
 * missing credential means "the user typed it".
 */
describe('POST /api/sessions/[id]/messages — sender provenance', () => {
  const AGENT_CHAT = 'agent-chat-1';

  function requestFrom(credential: string | null, body: Record<string, unknown>): NextRequest {
    return new Request('http://localhost/api/sessions/sess-1/messages', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: {
        'content-type': 'application/json',
        ...(credential ? { 'x-ri-session': credential } : {}),
      },
    }) as unknown as NextRequest;
  }

  beforeEach(() => {
    getChatEventById.mockReturnValue(undefined);
    getWorkspace.mockReset().mockReturnValue({ id: 'ws-1', name: 'ri' });
    getChatSessionWithExecution.mockImplementation((id: string) =>
      id === AGENT_CHAT
        ? { id: AGENT_CHAT, type: 'coordinator', workspaceId: 'ws-1', status: 'active', execution: null }
        : {
            id: SESSION_ID,
            status: 'active',
            type: 'execution',
            executionId: EXECUTION_ID,
            harness: 'claude',
            label: null,
            workspaceId: 'ws-1',
          },
    );
    insertChatEvent.mockImplementation((input: Record<string, unknown>) => ({
      ...input,
      id: CLIENT_ID,
    }));
  });

  it('requires signed inter-chat sends to use the durable coordination interface', async () => {
    const { sessionCredential } = await import('@/lib/actions/session-credential');
    const res = await POST(requestFrom(sessionCredential(AGENT_CHAT, 'test-token'), { content: 'hello', id: CLIENT_ID }), makeParams());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining('message_agent') });
    expect(insertChatEvent).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('ignores a forged credential: the message counts as typed by the user', async () => {
    const res = await POST(requestFrom(`${AGENT_CHAT}.not-a-real-signature`, { content: 'hello' }), makeParams());
    expect(res.status).toBe(201);
    expect(insertChatEvent).toHaveBeenCalledWith(expect.objectContaining({ senderSessionId: null }));
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledWith(SESSION_ID, 'hello'));
  });

  it('leaves a message with no credential unlabeled', async () => {
    await POST(requestFrom(null, { content: 'hello' }), makeParams());
    expect(insertChatEvent).toHaveBeenCalledWith(expect.objectContaining({ senderSessionId: null }));
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledWith(SESSION_ID, 'hello'));
  });

  it('refuses a chat messaging itself', async () => {
    const { sessionCredential } = await import('@/lib/actions/session-credential');
    const res = await POST(requestFrom(sessionCredential(SESSION_ID, 'test-token'), { content: 'hello' }), makeParams());
    expect(res.status).toBe(400);
    expect(insertChatEvent).not.toHaveBeenCalled();
  });
});

/**
 * The main chat's first-run conversation (docs/main-chat-onboarding.md): a
 * person who writes in the chat instead of answering the question on screen
 * there has passed it over. Only their own message counts, once.
 */
describe('POST /api/sessions/[id]/messages — the first-run question on screen', () => {
  beforeEach(() => {
    getChatEventById.mockReturnValue(undefined);
    insertChatEvent.mockImplementation((input: Record<string, unknown>) => ({ ...input, id: CLIENT_ID }));
  });

  it('skips the question on screen when the person writes in the chat instead', async () => {
    const res = await POST(makeRequest({ content: 'hello', id: CLIENT_ID }), makeParams());
    expect(res.status).toBe(201);
    expect(skipOnboardingStepOnScreen).toHaveBeenCalledWith(SESSION_ID);
  });

  it('counts a retried send once', async () => {
    getChatEventById.mockReturnValue({ id: CLIENT_ID, sessionId: SESSION_ID, role: 'user', source: 'user', content: 'hello' });
    insertChatEvent.mockReturnValue(null);
    const res = await POST(makeRequest({ content: 'hello', id: CLIENT_ID }), makeParams());
    expect(res.status).toBe(201);
    expect(skipOnboardingStepOnScreen).not.toHaveBeenCalled();
  });

  it('never counts a message another chat sent', async () => {
    const { sessionCredential } = await import('@/lib/actions/session-credential');
    getChatSessionWithExecution.mockImplementation((id: string) =>
      id === 'agent-chat-1'
        ? { id: 'agent-chat-1', type: 'coordinator', workspaceId: 'ws-1', status: 'active', execution: null }
        : { id: SESSION_ID, status: 'active', type: 'coordinator', harness: 'claude', label: null, workspaceId: null },
    );
    const res = await POST(
      new Request('http://localhost/api/sessions/sess-1/messages', {
        method: 'POST',
        body: JSON.stringify({ content: 'hello', id: CLIENT_ID }),
        headers: { 'content-type': 'application/json', 'x-ri-session': sessionCredential('agent-chat-1', 'test-token')! },
      }) as unknown as NextRequest,
      makeParams(),
    );
    expect(res.status).toBe(409);
    expect(skipOnboardingStepOnScreen).not.toHaveBeenCalled();
  });

  it('still sends when recording the skip fails', async () => {
    skipOnboardingStepOnScreen.mockImplementation(() => {
      throw new Error('database is locked');
    });
    const res = await POST(makeRequest({ content: 'hello', id: CLIENT_ID }), makeParams());
    expect(res.status).toBe(201);
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledWith(SESSION_ID, 'hello'));
  });
});

it('rejects a reused accepted ID with changed content or a different receiving chat', async () => {
  getChatEventById.mockReturnValue({ id: CLIENT_ID, sessionId: SESSION_ID, role: 'user', source: 'user', content: 'original' });
  const changed = await POST(makeRequest({ content: 'changed', id: CLIENT_ID }), makeParams());
  expect(changed.status).toBe(409); expect(insertChatEvent).not.toHaveBeenCalled();
  getChatEventById.mockReturnValue({ id: CLIENT_ID, sessionId: 'another-chat', role: 'user', source: 'user', content: 'hello' });
  const other = await POST(makeRequest({ content: 'hello', id: CLIENT_ID }), makeParams());
  expect(other.status).toBe(409); expect(dispatch).not.toHaveBeenCalled();
});
it('refuses a malformed source before accepting the event or dispatching a harness', async () => {
  getChatEventById.mockReturnValue(null);
  const response = await POST(makeRequest({ content: '[[source:broken]]', id: CLIENT_ID }), makeParams());
  expect(response.status).toBe(409); expect(insertChatEvent).not.toHaveBeenCalled(); expect(dispatch).not.toHaveBeenCalled();
});

describe('POST /api/sessions/[id]/messages — connected app context', () => {
  const VIEW_ID = '01900333-3333-7333-8333-333333333333';
  const asViewer = (body: Record<string, unknown>, headers: Record<string, string> = { 'x-ri-api-key-id': 'viewer-key' }) => new Request('http://localhost/api/sessions/sess-1/messages', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers },
  }) as unknown as NextRequest;
  beforeEach(() => {
    getChatEventById.mockReturnValue(null);
    insertChatEvent.mockImplementation((input: Record<string, unknown>) => ({ ...input, id: CLIENT_ID, senderSessionId: null }));
  });

  it('sends without a global screen\'s context this chat may not use, and says which was left off', async () => {
    const skipped = [{ viewId: VIEW_ID, app: 'Bits & Bolts · Parts library', reason: 'This chat can\'t use that account.' }];
    freezeConnectedContext.mockResolvedValueOnce({ context: [], skipped });
    const res = await POST(asViewer({ content: 'What fits here?', id: CLIENT_ID, connectedAppContext: [{ viewId: VIEW_ID, revision: 1 }] }), makeParams());
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ id: CLIENT_ID, connectedContextSkipped: skipped });
    // Nothing left to carry: the message holds no app context.
    expect(insertChatEvent).toHaveBeenCalledWith(expect.not.objectContaining({ raw: expect.anything() }));
    const kept = [{ sourceRef: 'fixture', title: 'Bits & Bolts', serverId: 'server-1', authority: 'a', context: { content: [] } }];
    freezeConnectedContext.mockResolvedValueOnce({ context: kept, skipped: [] });
    const second = await POST(asViewer({ content: 'And this?', id: CLIENT_ID, connectedAppContext: [{ viewId: VIEW_ID, revision: 2 }] }), makeParams());
    expect(await second.json()).not.toHaveProperty('connectedContextSkipped');
    expect(insertChatEvent).toHaveBeenLastCalledWith(expect.objectContaining({ raw: { connectedAppContext: kept } }));
  });

});

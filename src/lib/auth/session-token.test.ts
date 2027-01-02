/**
 * Session tokens (docs/homes-build.md, P2.7): what a session on a connected
 * device uses to reach the home's servers. Accepted only while the session
 * is placed there at that generation and the device's worker is enrolled,
 * and only for that session's own servers, in its own scope.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { forwarded, passes, statusOf } from '@/test/fixtures/gate';

let home: TestHome;
let deviceId: string;
let workerKeyId: string;
let agentId: string;
let executionChat: string;
let executionId: string;
let token: string;

beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-session-token-' });
  const identity = await import('@/lib/home/identity');
  identity.resetHomeIdentityCache();
  identity.ensureHomeIdentity();
  const q = await import('@/lib/db/queries');
  const grant = q.createDeviceGrant({ kind: 'enroll', deviceId: null, deviceName: 'Laptop', createdByApiKeyId: null });
  const enrolled = q.redeemEnrollGrant({ secret: grant.secret, name: 'Laptop' });
  deviceId = enrolled.device.id;
  workerKeyId = enrolled.key.id;
  const ws = q.createWorkspace({ name: 'Demo', cwd: home.root, isGit: false, filesToCopy: [], collapsed: false, skipLiveConfirm: false, browserEnabled: true });
  agentId = ws.id;
  const created = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'On the laptop' });
  executionChat = created.session.id;
  executionId = created.execution.id;
  q.createPlacement({ executionId, deviceId, startReason: 'created' });
  const { mintSessionToken } = await import('./session-token');
  token = mintSessionToken({ chatSessionId: executionChat, deviceId, generation: 1 })!;
});

afterEach(async () => {
  const identity = await import('@/lib/home/identity');
  identity.resetHomeIdentityCache();
  await home.cleanup();
});

describe('a session token', () => {
  it('names its session while it is placed there, and nothing once it has moved', async () => {
    const { verifySessionToken } = await import('./session-token');
    expect(verifySessionToken(token)).toMatchObject({ chat: { id: executionChat }, deviceId, workerApiKeyId: workerKeyId });
    const [head, signature] = [token.slice(0, token.lastIndexOf('.')), token.slice(token.lastIndexOf('.') + 1)];
    expect(verifySessionToken(`${head}.${signature.slice(1)}x`)).toBeNull();
    expect(verifySessionToken(token.replace(`.${deviceId}.`, '.another-device.'))).toBeNull();

    const q = await import('@/lib/db/queries');
    q.createPlacement({ executionId, deviceId, startReason: 'continued' });
    expect(verifySessionToken(token)).toBeNull();
  });

  it('ends when the device stops running agents for the home', async () => {
    const { verifySessionToken } = await import('./session-token');
    const q = await import('@/lib/db/queries');
    q.revokeApiKey(workerKeyId, 'Stopped local execution');
    expect(verifySessionToken(token)).toBeNull();
  });

  it("reaches only its session's own servers, each in its own scope", async () => {
    const { sessionMayReach } = await import('./session-token');
    const q = await import('@/lib/db/queries');
    const chat = q.getChatSession(executionChat)!;
    const may = (pathname: string, query = '') => sessionMayReach(chat, pathname, new URLSearchParams(query));
    expect(may('/api/integrations/mcp', `ws=${agentId}`)).toBe(true);
    expect(may('/api/integrations/mcp', 'ws=another-agent')).toBe(false);
    expect(may('/api/integrations/mcp')).toBe(false);
    expect(may('/api/home/browser/mcp', `profile=ws-${agentId}`)).toBe(true);
    expect(may('/api/home/browser/mcp')).toBe(false);
    expect(may('/api/home/browser/mcp', 'profile=default')).toBe(false);
    // An execution isn't given Ri's tools, and nothing else is a server.
    expect(may('/api/home/mcp')).toBe(false);
    expect(may('/api/home/results/mcp')).toBe(true);
    expect(may('/api/home/email/mcp')).toBe(true);
    expect(may('/api/email/action')).toBe(true);
    expect(may('/api/trpc/email.send')).toBe(false);
    expect(may('/api/tasks')).toBe(false);
    // Mentioned apps and accounts are always on: an execution reaches the bound source calls.
    expect(may('/api/chat-sources/action')).toBe(true);

    const mainChat = q.createChatSession({ type: 'coordinator', harness: 'claude', status: 'active', permissionMode: 'ask', workspaceId: agentId } as never);
    expect(sessionMayReach(q.getChatSession(mainChat.id)!, '/api/home/mcp', new URLSearchParams())).toBe(true);
    // A session started before Ri's tools moved still has the old address.
    expect(sessionMayReach(q.getChatSession(mainChat.id)!, '/api/orchestrator/mcp', new URLSearchParams())).toBe(true);
    const appChat = q.createChatSession({ type: 'coordinator', harness: 'claude', status: 'active', permissionMode: 'ask' });
    expect(sessionMayReach(q.getChatSession(appChat.id)!, '/api/home/mcp', new URLSearchParams())).toBe(false);
  });

  it('restricts a reviewer token to its assigned results server', async () => {
    const { sessionMayReach } = await import('./session-token');
    const q = await import('@/lib/db/queries');
    const reviewer = { ...q.getChatSession(executionChat)!, surfaceKind: 'result_review' as const };
    expect(sessionMayReach(reviewer, '/api/home/results/mcp', new URLSearchParams())).toBe(true);
    for (const path of ['/api/home/mcp', '/api/integrations/mcp', '/api/home/browser/mcp', '/api/results/reports', '/api/home/email/mcp', '/api/email/action', '/api/chat-sources/action']) {
      expect(sessionMayReach(reviewer, path, new URLSearchParams(`ws=${agentId}&profile=ws-${agentId}`))).toBe(false);
    }
  });
});

describe('the proxy, given a session token', () => {
  const request = (pathname: string, bearer: string, extra: Record<string, string> = {}) =>
    new Request(`http://127.0.0.1${pathname}`, { headers: { authorization: `Bearer ${bearer}`, ...extra } });

  it("lets it through to its session's servers as that session, from elsewhere", async () => {
    const { proxy } = await import('@/proxy');
    const res = proxy(request(`/api/integrations/mcp?ws=${agentId}`, token, { 'x-ri-session-chat-id': 'forged' }));
    expect(passes(res)).toBe(true);
    expect(forwarded(res, 'x-ri-api-key-scope')).toBe('session');
    expect(forwarded(res, 'x-ri-session-chat-id')).toBe(executionChat);
    expect(forwarded(res, 'x-ri-caller-location')).toBe('elsewhere');
    expect(forwarded(res, 'x-ri-worker-device-id')).toBe(deviceId);
    expect(forwarded(res, 'x-ri-api-key-id')).toBe(workerKeyId);
  });

  it('refuses it anywhere else, and once it no longer holds', async () => {
    const { proxy } = await import('@/proxy');
    expect(statusOf(proxy(request('/api/tasks', token)))).toBe(403);
    expect(statusOf(proxy(request('/api/integrations/mcp?ws=another-agent', token)))).toBe(403);
    expect(statusOf(proxy(request('/api/workers/me', token)))).toBe(403);
    const q = await import('@/lib/db/queries');
    q.createPlacement({ executionId, deviceId, startReason: 'continued' });
    expect(statusOf(proxy(request(`/api/integrations/mcp?ws=${agentId}`, token)))).toBe(401);
  });
});

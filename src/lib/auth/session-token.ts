/**
 * Session tokens: how a harness session on a connected device reaches the
 * home's Ri, integrations and browser servers (docs/homes-build.md,
 * P2.7).
 *
 * A session at home uses the home's own key. A session elsewhere must not:
 * the key is the home's whole authority, and the worker's key would let the
 * session act as the worker. So the home mints a token for the session,
 * `<app>_session_<chat>.<device>.<generation>.<signature>`, signed with its
 * key like the session credential. The signature also covers the worker
 * key it was issued to, which the token doesn't carry. The token grants
 * nothing by itself. It's accepted only while its chat is active and placed on
 * that device at that generation, and while the worker key it was issued to
 * is that device's current one. So archiving the chat, a move, a new
 * generation, or turning off the device's local execution ends it, and
 * enrolling the device again doesn't bring it back, with nothing stored to
 * revoke (P2.7 review fixes). It reaches only the servers the session was
 * given, each in the session's own scope (`sessionMayReach`).
 *
 * The token is a function of what it names, so a chat that is archived and
 * then restored at the same placement is issued the same token again. That is
 * the chat's own token, not a revival: only its session held it.
 */

import { currentHomeApiPath } from '@/lib/coordinator/legacy-names';
import crypto from 'node:crypto';
import { APP_SHORT_ID } from '@/constants/app';
import type { ChatSessionRecord } from '@/db/types';
import { readAuthConfig } from '@/lib/auth/config-file';
import { agentBrowserProfile } from '@/lib/browser/agent-profile';
import { chatPlacement, getChatSession, getWorkerKeyId } from '@/lib/db/queries';

export const SESSION_TOKEN_PREFIX = `${APP_SHORT_ID}_session_`;

function sign(chatSessionId: string, deviceId: string, generation: string, workerApiKeyId: string, key: string): string {
  return crypto
    .createHmac('sha256', key)
    .update(`${APP_SHORT_ID}-session-token:${chatSessionId}:${deviceId}:${generation}:${workerApiKeyId}`)
    .digest('base64url');
}

/**
 * The token for a session on a device at a placement generation, issued to
 * that device's current worker key. Null before the home has a key, or when
 * the device has no worker to run the session.
 */
export function mintSessionToken(
  session: { chatSessionId: string; deviceId: string; generation: number | null },
  key: string | null | undefined = readAuthConfig()?.localToken,
): string | null {
  if (!key) return null;
  const workerKeyId = getWorkerKeyId(session.deviceId);
  if (!workerKeyId) return null;
  const generation = session.generation === null ? 'n' : String(session.generation);
  const signature = sign(session.chatSessionId, session.deviceId, generation, workerKeyId, key);
  return `${SESSION_TOKEN_PREFIX}${session.chatSessionId}.${session.deviceId}.${generation}.${signature}`;
}

export function isSessionToken(token: string): boolean {
  return token.startsWith(SESSION_TOKEN_PREFIX);
}

export interface VerifiedSession {
  chat: ChatSessionRecord;
  deviceId: string;
  /** The key of that device's worker, for attribution. */
  workerApiKeyId: string;
}

/**
 * The session a token names, when its signature is good for the device's
 * current worker key and it still holds: the chat is active and placed
 * on that device at that generation. Null otherwise.
 */
export function verifySessionToken(
  token: string,
  key: string | null | undefined = readAuthConfig()?.localToken,
): VerifiedSession | null {
  if (!key || !isSessionToken(token)) return null;
  const parts = token.slice(SESSION_TOKEN_PREFIX.length).split('.');
  if (parts.length !== 4) return null;
  const [chatSessionId, deviceId, generation, signature] = parts as [string, string, string, string];
  // Signed for the worker key it was issued to: a token from a worker since
  // turned off fails here once the device enrolls again.
  const workerKeyId = getWorkerKeyId(deviceId);
  if (!workerKeyId) return null;
  const expected = Buffer.from(sign(chatSessionId, deviceId, generation, workerKeyId, key));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;

  const chat = getChatSession(chatSessionId);
  if (!chat || chat.status !== 'active') return null;
  const placement = chatPlacement(chatSessionId);
  if (!placement || placement.isHome || placement.deviceId !== deviceId) return null;
  if ((placement.generation === null ? 'n' : String(placement.generation)) !== generation) return null;
  return { chat, deviceId, workerApiKeyId: workerKeyId };
}

/** The servers a session is given, by path, and the scope each is locked to. */
const HOME_MCP = '/api/home/mcp';
const INTEGRATIONS_MCP = '/api/integrations/mcp';
const BROWSER_MCP = '/api/home/browser/mcp';

/**
 * Whether a session may make this request: one of the servers it's given,
 * in its own scope, and nothing else. An execution gets its agent's
 * integrations and its agent's browser profile. An agent's main chat gets
 * Ri's tools too. Other chats never run elsewhere and get nothing.
 */
export function sessionMayReach(chat: ChatSessionRecord, requested: string, params: URLSearchParams): boolean {
  // A session started before Ri's tools moved still has their old addresses.
  const pathname = currentHomeApiPath(requested);
  const agent = chat.workspaceId ?? null;
  const isExecution = chat.type === 'execution';
  const isAgentMainChat = chat.type === 'coordinator' && agent !== null;
  if (!isExecution && !isAgentMainChat) return false;
  if (chat.surfaceKind === 'result_review') return pathname === '/api/home/results/mcp';
  switch (pathname) {
    case '/api/home/results/mcp':
    case '/api/home/email/mcp':
    case '/api/email/action':
      return isExecution || isAgentMainChat;
    case HOME_MCP:
      return isAgentMainChat;
    case '/api/chat-sources/action':
      return isExecution || isAgentMainChat;
    case INTEGRATIONS_MCP:
      return agent !== null && params.get('ws') === agent;
    case BROWSER_MCP:
      return params.get('profile') === agentBrowserProfile(agent);
    default:
      return false;
  }
}

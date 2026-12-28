/**
 * Who a validated key is in a team space (docs/homes-spec.md §9.1, P6.1).
 *
 * A team has three kinds of caller and nothing else:
 *
 * - a **member**: an active sign-in key of an active member. It acts as
 *   that member, on the team's shared work only.
 * - a member's **AI client**: an active `ai_client` key of an active member
 *   (§9.8). It reaches only the team's MCP and reads the team's files, and
 *   acts as that member's agent. It is never a sign-in, so nothing that
 *   admits a member admits it.
 * - the **host**: the host's own key (`localToken` in the team root's
 *   config). It administers the installation: creating the first owner from
 *   the trusted local flow, making a setup link, the service. It is never a
 *   member and reads no shared work.
 *
 * Any other key is refused. A personal key can't exist here: a team root
 * never had a personal owner, and its keys come only from its own grants.
 */

import { APP_SHORT_ID } from '@/constants/app';
import { isHostKeyHash } from '@/lib/auth/host-key';
import { getDbPath } from '@/lib/config/paths';
import { aiClientForApiKey, getHome, memberForApiKey } from '@/lib/db/queries';
import type { ApiKeyRecord, MemberRecord } from '@/db/types';

export type TeamCaller =
  | { scope: 'member'; member: MemberRecord }
  | { scope: 'ai_client'; member: MemberRecord }
  | { scope: 'host' };
export type TeamExecutionCaller = TeamCaller;

export function teamCallerFor(key: Pick<ApiKeyRecord, 'id'>, tokenHash: string): TeamExecutionCaller | null {
  if (isHostKeyHash(tokenHash)) return { scope: 'host' };
  const member = memberForApiKey(key.id);
  if (member) return { scope: 'member', member };
  const client = aiClientForApiKey(key.id);
  return client ? { scope: 'ai_client', member: client.member } : null;
}

let cookieCache: { dbPath: string; name: string } | null = null;

/**
 * The team's own session cookie name. Browsers don't keep cookies apart by
 * port, so a team and a personal Ri on one computer would otherwise sign each
 * other out. Named by the team's id, which never changes.
 */
export function teamSessionCookieName(): string {
  const dbPath = getDbPath();
  if (cookieCache?.dbPath === dbPath) return cookieCache.name;
  const id = getHome()?.id;
  if (!id) return `${APP_SHORT_ID}_team_session`;
  const name = `${APP_SHORT_ID}_team_${id.replace(/[^a-zA-Z0-9]/g, '').slice(-12)}`;
  cookieCache = { dbPath, name };
  return name;
}

/** Where a member's key may go: the team's shared work and its own routes. */
const MEMBER_PREFIXES = ['/api/trpc', '/api/attachments', '/api/team'];
const MEMBER_PATHS = new Set(['/api/version', '/api/home', '/api/workspaces', '/api/sessions/rail', '/api/sessions/history', '/api/sessions/needs-review', '/api/sessions/search', '/api/user-state', '/api/transcribe']);

export function memberMayReach(pathname: string): boolean {
  if (/^\/api\/(?:sessions|workspaces)\/[^/]+\/file\/upload$/.test(pathname)) return true;
  if (/^\/api\/(?:fs\/(?:browse|mkdir)|gh\/status|preview\/settings(?:\/test)?|reference-folders(?:\/[^/]+(?:\/(?:tree|archive))?)?|workspaces\/(?:detect-stack|preview-files))$/.test(pathname)) return true;
  if (/^\/api\/workspaces\/[^/]+\/(?:folders(?:\/[^/]+(?:\/linked\/[^/]+)?)?|referenced-by)$/.test(pathname)) return true;
  if (/^\/api\/sessions\/[^/]+\/reference-folders$/.test(pathname)) return true;
  if (pathname.startsWith('/api/team/host')) return false;
  if (/^\/api\/tasks\/[^/]+\/continue-targets$/.test(pathname)) return true;
  if (/^\/api\/skills(?:\/[^/]+(?:\/(?:move|commit))?)?$/.test(pathname)) return true;
  if (/^\/api\/results(?:\/[^/]+(?:\/(?:decisions|complete|reviews|previews)(?:\/[^/]+(?:\/(?:retry|cancel))?)?)?|\/prepare(?:\/[^/]+\/cancel)?|\/reviews\/[^/]+(?:\/cancel)?)?$/.test(pathname)) return true;
  if (MEMBER_PATHS.has(pathname) || /^\/api\/workspaces\/[^/]+(?:\/(?:archive|sessions|tasks|run-on))?$/.test(pathname)) return true;
  if (/^\/api\/sessions\/[^/]+(?:\/(?:events|messages|runtime-status|interrupt))?$/.test(pathname)) return true;
  if (/^\/api\/(sessions|workspaces)\/[^/]+\/terminals(?:\/[^/]+(?:\/(?:input|resize))?)?$/.test(pathname)) return true;
  if (/^\/api\/sessions\/[^/]+\/(?:tree|file|status|diff|diff-stats|wip)$/.test(pathname) || /^\/api\/workspaces\/[^/]+\/(?:tree|file)$/.test(pathname)) return true;
  if (/^\/api\/workspaces\/[^/]+\/chat(?:\/(?:new|history|resume))?$/.test(pathname)) return true;
  if (/^\/api\/harness\/(?:auth|harnesses|models(?:\/(?:custom|enabled))?|default|verify|cursor\/key|opencode\/(?:oauth|operations\/[^/]+\/retry|providers(?:\/[^/]+)?))$/.test(pathname)) return true;
  if (/^\/api\/sessions\/[^/]+\/pending-input(?:\/[^/]+)?$/.test(pathname)) return true;
  if (/^\/api\/sessions\/[^/]+\/(?:entities|picker|references|history|new-chat|close-chat|shared-scratchpad)$/.test(pathname)) return true;
  if (/^\/api\/sessions\/[^/]+\/(?:read|unread|view|pin|unpin|reconcile|archive|continue|retry-setup|retry-setup-script|commit|pr|help-with-error|resolve-conflicts|push|pull-base|pull-upstream|background-tasks|slash-commands|pr-link|restart|merge|auto-merge|prs)$/.test(pathname)) return true;
  if (/^\/api\/sessions\/[^/]+\/tasks\/[^/]+\/stop$/.test(pathname)) return true;
  if (/^\/api\/workspaces\/[^/]+\/(?:base-status|branches|pull-base|github\/prs(?:\/[^/]+)?)$/.test(pathname)) return true;
  if (/^\/api\/executions\/[^/]+\/retry-setup-script$/.test(pathname)) return true;
  if (/^\/api\/workspaces\/[^/]+\/(?:previews|preview\/restore-set)$/.test(pathname)) return true;
  if (/^\/api\/executions\/[^/]+\/(?:preview-urls|scratchpad|preview\/(?:status|start|stop|logs|pin))$/.test(pathname)) return true;
  return MEMBER_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** The team's MCP, for a member's AI client (§9.8). */
export const TEAM_MCP_PATH = '/api/team/mcp';

/**
 * Where a member's AI client may go: the team's MCP, and reading the team's
 * files that its records link to. Never uploads, the app's API, sign-ins or
 * anything else a member's browser reaches.
 */
export function aiClientMayReach(pathname: string, method: string): boolean {
  // GET and DELETE reach the MCP to be told it keeps no stream or session.
  if (pathname === TEAM_MCP_PATH) return method === 'POST' || method === 'GET' || method === 'DELETE';
  return (method === 'GET' || method === 'HEAD') && /^\/api\/attachments\/[^/]+$/.test(pathname);
}

/** Where the host's key may go: installation administration only. */
const HOST_PREFIXES = ['/api/team/host', '/api/service'];
const HOST_PATHS = new Set(['/api/version', '/api/home']);

export function hostMayReach(pathname: string): boolean {
  if (HOST_PATHS.has(pathname)) return true;
  return HOST_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/**
 * Routes anyone may call on a team: the grant itself is the credential.
 * Previewing an invitation, joining with one, signing in with a sign-in link,
 * and finishing setup with an operator's setup link.
 */
export const TEAM_PUBLIC_PREFIX = '/api/team/public';

export function isTeamPublicPath(pathname: string): boolean {
  return pathname === TEAM_PUBLIC_PREFIX || pathname.startsWith(`${TEAM_PUBLIC_PREFIX}/`);
}

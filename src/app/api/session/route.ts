/**
 * Browser session endpoint.
 *
 *   POST   — set the session cookie from the already-authenticated request.
 *            Callers prove they have a valid token by getting past middleware;
 *            we just mirror that token into an httpOnly cookie so subsequent
 *            browser-native loads (`<img>`, `<audio>`, `EventSource`) can
 *            authenticate without the client attaching headers.
 *   DELETE — clear the session cookie. Bearer transport keeps working.
 *
 * Not a new trust boundary. The middleware still validates on every request.
 */
import { setCookie } from '@/lib/auth/cookies';
import { buildExpiredSessionCookie, buildSessionCookie } from '@/lib/auth/session';
import { hashToken } from '@/lib/auth/tokens';
import { findApiKeyByHash } from '@/lib/db/queries';
import { isTeamAuthority } from '@/lib/home/authority';
import { teamCallerFor, teamSessionCookieName } from '@/lib/team/credential';

function isSecureRequest(request: Request): boolean {
  if (new URL(request.url).protocol === 'https:') return true;
  // Trust the edge proxy's hint when present — `x-forwarded-proto` is the
  // canonical signal. Lets us ship `secure` cookies behind an https tunnel
  // even though the node process itself is plain http.
  const fwd = request.headers.get('x-forwarded-proto');
  return fwd?.split(',')[0].trim().toLowerCase() === 'https';
}

export async function POST(request: Request) {
  // Public route (see PUBLIC_PATHS in middleware), so we validate the token
  // here ourselves rather than relying on the edge guard. Same hash lookup
  // the middleware uses — just without the touch-on-use side effect.
  const header = request.headers.get('authorization');
  if (!header?.startsWith('Bearer ')) {
    return Response.json({ error: 'bearer required' }, { status: 401 });
  }
  const token = header.slice(7).trim();
  if (!token) {
    return Response.json({ error: 'empty token' }, { status: 401 });
  }
  const key = findApiKeyByHash(hashToken(token));
  if (!key || key.revokedAt) {
    return Response.json({ error: 'invalid token' }, { status: 401 });
  }
  if (key.expiresAt && new Date(key.expiresAt) < new Date()) {
    return Response.json({ error: 'expired token' }, { status: 401 });
  }
  // An AI client's or an app client's key is never a browser's sign-in.
  if (key.role === 'ai_client' || key.role === 'app_client') {
    return Response.json({ error: 'invalid token' }, { status: 401 });
  }

  // A team's cookie is its own, and only a member's sign-in gets one: the
  // host's key administers the installation from its own computer.
  const team = isTeamAuthority();
  if (team && teamCallerFor(key, hashToken(token))?.scope !== 'member') {
    return Response.json({ error: 'invalid token' }, { status: 401 });
  }
  const cookie = buildSessionCookie(token, isSecureRequest(request));
  if (team) cookie.name = teamSessionCookieName();
  return Response.json({ ok: true }, { headers: { 'Set-Cookie': setCookie(cookie) } });
}

export async function DELETE(request: Request) {
  const cookie = buildExpiredSessionCookie(isSecureRequest(request));
  if (isTeamAuthority()) cookie.name = teamSessionCookieName();
  return Response.json({ ok: true }, { headers: { 'Set-Cookie': setCookie(cookie) } });
}

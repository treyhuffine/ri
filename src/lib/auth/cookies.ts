import type { SessionCookieAttributes } from './session';

/** A request's cookie by name, or null. One that can't be decoded counts as none. */
export function readCookie(headers: Pick<Headers, 'get'>, name: string): string | null {
  const cookie = headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`));
  try { return cookie ? decodeURIComponent(cookie.slice(name.length + 1)) : null; } catch { return null; }
}

/** The `Set-Cookie` value for a sign-in. `Expires` is for old browsers that don't know `Max-Age`. */
export function setCookie({ name, value, path, maxAge, secure, httpOnly, sameSite }: SessionCookieAttributes): string {
  return [
    `${name}=${encodeURIComponent(value)}`, `Path=${path}`, `Expires=${new Date(maxAge ? Date.now() + maxAge * 1000 : 0).toUTCString()}`, `Max-Age=${maxAge}`,
    ...(secure ? ['Secure'] : []), ...(httpOnly ? ['HttpOnly'] : []), `SameSite=${sameSite}`,
  ].join('; ');
}

/**
 * What a sign-in is made of, as plain keys and values two browsers can
 * compare (docs/shared-home-browser.md, "Sign-ins in the desktop app"). The desktop
 * app bundles this too, so nothing here may reach the server or the database.
 *
 * A key names one cookie, one `localStorage` item or one Firebase sign-in.
 * Its value is everything else about it.
 */
import { createHash } from 'node:crypto';
import { APP_SHORT_ID } from '@/constants/app';
import { isNearby } from '../confine';

export interface JarCookie {
  name: string;
  value: string;
  /** With a leading dot when the site's subdomains get it too. */
  domain: string;
  path: string;
  /** Seconds since 1970, or null for one that ends with the browser. */
  expires: number | null;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict' | 'Lax' | 'None' | null;
  /** The site it's embedded in, for a cookie a browser keeps apart per site. */
  partition: { topLevelSite: string; hasCrossSiteAncestor: boolean } | null;
}

export type SignInKey = string;

/** The value it had, shortened to a hash, and when it ends. What a browser remembers of what it already told the Home. */
export type SignInMark = [hash: string, expires: number | null];

const SEPARATOR = '\n';
/** A browser refuses a longer cookie. */
const MAX_COOKIE_CHARS = 8 * 1024;
const MAX_ITEM_CHARS = 32 * 1024;
const MAX_SITE_CHARS = 256 * 1024;
const MAX_NAME_CHARS = 1024;

export function cookieKey(cookie: JarCookie): SignInKey {
  return ['c', cookie.domain, cookie.path, cookie.name, cookie.partition?.topLevelSite ?? '', cookie.partition?.hasCrossSiteAncestor ? '1' : ''].join(SEPARATOR);
}

export const isCookieKey = (key: SignInKey) => key.startsWith(`c${SEPARATOR}`);

export function cookieValue(cookie: JarCookie): string {
  return JSON.stringify([cookie.value, cookie.expires, cookie.httpOnly, cookie.secure, cookie.sameSite]);
}

export function readCookie(key: SignInKey, value: string): JarCookie | null {
  const [kind, domain, path, name, topLevelSite, ancestor] = key.split(SEPARATOR);
  if (kind !== 'c' || !domain || !path || name === undefined || topLevelSite === undefined) return null;
  try {
    const [content, expires, httpOnly, secure, sameSite] = JSON.parse(value) as unknown[];
    if (typeof content !== 'string' || !(expires === null || typeof expires === 'number')) return null;
    return {
      name, value: content, domain, path, expires, httpOnly: httpOnly === true, secure: secure === true,
      sameSite: sameSite === 'Strict' || sameSite === 'Lax' || sameSite === 'None' ? sameSite : null,
      partition: topLevelSite ? { topLevelSite, hasCrossSiteAncestor: ancestor === '1' } : null,
    };
  } catch { return null; }
}

/** `item`: one thing a site keeps in `localStorage`. `firebase`: a sign-in Firebase keeps in a database of its own. */
export function siteKey(kind: 'item' | 'firebase', origin: string, name: string): SignInKey {
  return [kind === 'item' ? 's' : 'f', origin, name].join(SEPARATOR);
}

export function readSiteKey(key: SignInKey): { kind: 'item' | 'firebase'; origin: string; name: string } | null {
  const [kind, origin, ...name] = key.split(SEPARATOR);
  if ((kind !== 's' && kind !== 'f') || !origin || !name.length) return null;
  return { kind: kind === 's' ? 'item' : 'firebase', origin, name: name.join(SEPARATOR) };
}

/** The host a key belongs to, without the leading dot. */
export function hostOfKey(key: SignInKey): string {
  const [kind, place = ''] = key.split(SEPARATOR);
  if (kind === 'c') return place.replace(/^\./, '');
  try { return new URL(place).hostname; } catch { return ''; }
}

export function markOf(key: SignInKey, value: string): SignInMark {
  const hash = (text: string) => createHash('sha256').update(text).digest('base64url').slice(0, 22);
  if (!isCookieKey(key)) return [hash(value), null];
  const cookie = readCookie(key, value);
  return cookie ? [hash(cookieValue({ ...cookie, expires: null })), cookie.expires] : [hash(value), null];
}

/** Whether a cookie changed in a way worth telling. Many sites move its end a little on every page. */
export function differs(a: SignInMark | undefined, b: SignInMark | undefined, now: number): boolean {
  if (!a || !b) return a !== b;
  if (a[0] !== b[0] || (a[1] === null) !== (b[1] === null)) return true;
  if (a[1] === null || b[1] === null) return false;
  return Math.abs(a[1] - b[1]) > Math.max(60, 0.1 * (Math.max(a[1], b[1]) - now / 1000));
}

export const isOver = (expires: number | null, now: number) => expires !== null && expires * 1000 <= now;

// ── What's shared ───────────────────────────────────────────────────────────

/**
 * Proof that one particular browser passed a bot check, and nothing about who
 * is signed in. In another browser it fails, and can get both sent back to
 * the check. The rest only counts visits.
 */
const NOT_A_SIGN_IN = /^(cf_clearance|__cf_bm|_cfuvid|__cflb|datadome|_abck|bm_sz|bm_sv|bm_mi|ak_bmsc|aws-waf-token|_px\w*|pxcts|reese84|incap_ses_.*|visid_incap_.*|nlbi_.*|_ga.*|_gid|_gat.*|_gcl_.*|__utm.*|_fbp|_fbc|_hj.*|_clck|_clsk|_uet.*|OptanonConsent|amp_.*|mp_.*_mixpanel|ajs_.*|_dd_s|ph_.*_posthog|_sp_(id|ses)\..*)$/i;
/** This Ri's own sign-in, and any other's. An agent must never find itself signed in as the person here. */
const RI_COOKIE = new RegExp(`^${APP_SHORT_ID}_(session$|team_)`);
const RI_ITEM = `${APP_SHORT_ID}.token`;

/** A name on this computer or this network means something else on another one. */
export function sharedHost(domain: string): boolean {
  const host = domain.replace(/^\./, '');
  return !!host && !isNearby(host);
}

/** One that says who is signed in, as far as anyone can tell from outside. */
export function isSignInCookie(cookie: JarCookie): boolean {
  return !NOT_A_SIGN_IN.test(cookie.name) && !RI_COOKIE.test(cookie.name)
    && cookie.name.length + cookie.value.length <= MAX_COOKIE_CHARS && !/[\r\n]/.test(cookie.name + cookie.path + cookie.domain);
}

export const sharedCookie = (cookie: JarCookie): boolean => sharedHost(cookie.domain) && isSignInCookie(cookie);

export const inSite = (host: string, site: string): boolean => host === site || host.endsWith(`.${site}`);

/**
 * The whole of a site, from one address of it and the domains there are
 * cookies for. A browser never keeps a cookie for all of `.com` or `.co.uk`,
 * so the widest one there is marks where the site begins.
 */
export const siteOf = (domains: Iterable<string>, host: string): string => sitesOf(domains)(host);

/** The same for many addresses. */
export function sitesOf(domains: Iterable<string>): (host: string) => string {
  const wide = new Set([...domains].flatMap(domain => (domain.startsWith('.') ? [domain.slice(1)] : [])));
  return host => {
    const parts = host.toLowerCase().replace(/^www\./, '').replace(/:\d+$/, '').split('.');
    for (let from = parts.length - 2; from > 0; from--) {
      const parent = parts.slice(from).join('.');
      if (wide.has(parent)) return parent;
    }
    return parts.join('.');
  };
}

export function sharedOrigin(url: string): string | null {
  try {
    const { protocol, origin, hostname } = new URL(url);
    return (protocol === 'http:' || protocol === 'https:') && sharedHost(hostname) ? origin : null;
  } catch { return null; }
}

/** Sites keep drafts, layouts and caches here too, which each browser should have to itself. */
const SIGN_IN_NAME = /auth|token|session|\bsess|\bsid\b|login|logged|signed|user|account|identity|credential|jwt|oidc|msal|okta|cognito|amplify|supabase|^sb-|clerk|persist:/i;
const TOKEN = /(?<![\w-])eyJ[\w-]{10,}\.[\w-]{10,}\./;

/** One a site's scripts can't read, or that says what it is. The rest is mostly choices, such as a theme. */
export const isLikelySignIn = ({ name, httpOnly }: JarCookie): boolean => httpOnly || SIGN_IN_NAME.test(name);

/** What a page hands everyone who opens it, such as each step of a sign-in form, is over within a day. */
const VISIT_SECONDS = 24 * 60 * 60;

/** The names of a site's likely sign-ins: those that last, and those that are gone once the browser closes or that can't be seen until it's open. */
export interface SignInNames { lasting: Set<string>; rest: Set<string> }

export function signInNames(cookies: Iterable<JarCookie>, items: Iterable<string> = []): SignInNames {
  const names: SignInNames = { lasting: new Set(), rest: new Set(items) };
  for (const cookie of cookies) {
    if (!isLikelySignIn(cookie) || (cookie.expires !== null && cookie.expires < Date.now() / 1000 + VISIT_SECONDS)) continue;
    names[cookie.expires === null ? 'rest' : 'lasting'].add(cookie.name);
  }
  return names;
}

/**
 * Whether one browser only looked around where the other is signed in. A site
 * gives everyone some names, and more to someone who signs in. The ones that
 * last say most. The rest a restart takes from someone who's still signed in,
 * so they only count when there's as much of the first on both sides.
 */
export const isLess = (one: SignInNames, other: SignInNames): boolean => (one.lasting.size - other.lasting.size || one.rest.size - other.rest.size) < 0;

export interface SiteData { items: Record<string, string>; firebase: Record<string, string> }

/** The part of what a site keeps that says who is signed in. */
export function signInsOf(origin: string, data: SiteData): Map<SignInKey, string> {
  const kept = new Map<SignInKey, string>();
  if (RI_ITEM in data.items) return kept;
  let room = MAX_SITE_CHARS;
  const keep = (key: SignInKey, value: string) => {
    if (value.length > MAX_ITEM_CHARS || key.length > MAX_NAME_CHARS || (room -= value.length) < 0) return;
    kept.set(key, value);
  };
  for (const [name, value] of Object.entries(data.firebase)) keep(siteKey('firebase', origin, name), value);
  for (const [name, value] of Object.entries(data.items)) if (SIGN_IN_NAME.test(name) || TOKEN.test(value)) keep(siteKey('item', origin, name), value);
  return kept;
}

/** Whether another browser may hand this over at all. Checked where it arrives, whoever sent it. */
export function acceptable(key: SignInKey, value: string | null): boolean {
  const site = readSiteKey(key);
  if (site) return sharedOrigin(site.origin) === site.origin && site.name !== RI_ITEM && (value === null || value.length <= MAX_ITEM_CHARS);
  const cookie = readCookie(key, value ?? '["",null]');
  return !!cookie && sharedCookie(cookie);
}

/** Fetching a page like this again would sign them out of what they just signed in to. */
export const SIGNS_OUT = /(log|sign)(out|off)|(?<![a-z])(log|sign)[-_](out|off)(?![a-z])/i;

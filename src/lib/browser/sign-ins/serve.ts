/**
 * How the desktop app reaches the Home's record of sign-ins. The app's main
 * process calls this with the person's own key. No page does, Ri's included:
 * these are the cookies pages aren't allowed to read.
 */
import { z } from 'zod';
import { SESSION_CREDENTIAL_HEADER } from '@/lib/actions/session-credential';
import { readLimitedJson, RequestBodyTooLargeError } from '@/lib/api/limited-body';
import { getRequestKey } from '@/lib/auth/request-key';
import { isTeamAuthority } from '@/lib/home/authority';
import { getDefaultProfile, isBrowserEnabled } from '../config';
import { recordBrowserVisit } from '../history';
import { defaultDeviceName } from '@/lib/home/device-name';
import { isInApp } from '../profiles';
import { listenToSignIns } from './home';
import { homeKeys } from './home-keys';
import { openLocked, type LockedAnswer } from './lock';
import { ensureRecord } from './record';
import { exchangeSignIns, signInStore } from './store';

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const PING_MS = 25_000;
/** What was sent was locked with a key that isn't this Home's any more. */
export const WRONG_KEY = 412;

const requestSchema = z.object({
  store: z.string().max(100).nullable(),
  seen: z.number().int().min(0),
  from: z.number().int().min(0).nullable(),
  changes: z.array(z.object({ key: z.string().min(1).max(16 * 1024), value: z.string().max(64 * 1024).nullable(), age: z.number().min(0).nullable(), fresh: z.boolean().optional() })).max(500),
  /** Pages they went to, so Recent is one list wherever they browse. */
  visits: z.array(z.object({ url: z.string().max(8 * 1024), title: z.string().max(2 * 1024) })).max(200).optional(),
});

/** The same, from an app on another computer. Whatever carries it between them can't read it. */
const lockedSchema = z.object({ key: z.string().length(43), locked: z.string().min(1).max(MAX_BODY_BYTES) }).strict();

const PRIVATE = { 'Cache-Control': 'no-store' };
const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: PRIVATE });

/** A personal Ri, the person's own key sent on purpose, and never an agent's chat. */
function refusal(request: Request): Response | null {
  const key = getRequestKey(request.headers);
  if (isTeamAuthority() || key?.scope !== 'viewer' || !request.headers.get('authorization')?.startsWith('Bearer ') || request.headers.has(SESSION_CREDENTIAL_HEADER)) {
    return refuse(403, 'Only your own Ri app can share sign-ins.');
  }
  return isBrowserEnabled() ? null : refuse(409, 'The browser is turned off on this Ri.');
}

/** The app forgets a profile it hears this about (`GONE` in desktop/browser-sign-ins.ts). */
const deleted = () => refuse(410, 'That profile was deleted.');

/** The person's own browser, or the profile the app names. Null once that was deleted. */
function profileOf(request: Request): string | null {
  const profile = new URL(request.url).searchParams.get('profile') ?? getDefaultProfile();
  return isInApp(profile) ? profile : null;
}

export async function answerSignIns(request: Request): Promise<Response> {
  const refused = refusal(request);
  if (refused) return refused;
  const profile = profileOf(request);
  if (!profile) return deleted();
  let body: unknown;
  try { body = await readLimitedJson(request, MAX_BODY_BYTES); }
  catch (error) { return refuse(error instanceof RequestBodyTooLargeError ? 413 : 400, 'That could not be read.'); }
  const locked = lockedSchema.safeParse(body);
  let seal: ((value: unknown) => LockedAnswer) | null = null;
  if (locked.success) {
    // Kept apart from every other refusal: the app asks for this Home's key again.
    try { ({ question: body, answer: seal } = openLocked(homeKeys(), new URL(request.url).searchParams.get('profile'), locked.data)); }
    catch { return refuse(WRONG_KEY, 'That was locked for another Ri.'); }
  }
  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) return refuse(400, 'That is not a set of sign-ins.');
  const { visits = [], ...exchange } = parsed.data;
  // An app on another computer that doesn't share only says where they've been.
  const wants = exchange.changes.length > 0 || exchange.from !== null;
  if (wants && !seal && getRequestKey(request.headers)?.location !== 'home') return refuse(403, 'Between two computers, sign-ins have to be locked.');
  for (const { url, title } of visits) recordBrowserVisit(profile, url, title);
  const store = signInStore(profile);
  // Two browsers that meet are compared site by site, so the one here has to be in the record by then.
  if (wants && exchange.store !== store.id) await ensureRecord(profile);
  const answer = exchangeSignIns(store, exchange);
  // That browser forgets a change once it's told, so it has to be on disk by then.
  if (exchange.changes.length) await store.flush();
  return Response.json(seal ? seal(answer) : answer, { headers: PRIVATE });
}

/** The public half of this Home's key, for the app to lock sign-ins with, and what to call this computer when it asks whether to share them. */
export function answerSignInKey(request: Request): Response {
  return refusal(request) ?? Response.json({ key: homeKeys().publicKey, computer: defaultDeviceName() }, { headers: PRIVATE });
}

/** Says when there's something new. What it is has to be asked for. */
export function followSignIns(request: Request): Response {
  const refused = refusal(request);
  if (refused) return refused;
  const profile = profileOf(request);
  if (!profile) return deleted();
  void ensureRecord(profile);
  const encoder = new TextEncoder();
  let stop = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => { try { controller.enqueue(encoder.encode(text)); } catch { stop(); } };
      const end = () => { stop(); try { controller.close(); } catch { /* already closed */ } };
      const unlisten = listenToSignIns(profile, state => send(`data: ${JSON.stringify(state)}\n\n`), end);
      const ping = setInterval(() => send(': ping\n\n'), PING_MS);
      ping.unref();
      stop = () => { unlisten(); clearInterval(ping); };
      request.signal.addEventListener('abort', end, { once: true });
      if (request.signal.aborted) stop();
    },
    cancel: () => stop(),
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' } });
}

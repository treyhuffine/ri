import https from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';

/** Cold packaged processes get the same bounded startup budget as the service.
 * Individual control requests and rejection assertions keep their own limits. */
export const PACKAGED_STARTUP_MS = 3 * 60_000;

interface HttpsReadinessOptions {
  origin: string;
  ca: string | Buffer;
  token?: string;
  timeoutMs?: number;
  requestMs?: number;
  pollMs?: number;
}

/** Controller readiness precedes the first HTTPS round trip. Wait for a
 * well-formed health response before timing subsequent endpoint behavior. */
export async function waitForHttpsReady(options: HttpsReadinessOptions) {
  const started = Date.now();
  const timeoutMs = options.timeoutMs ?? PACKAGED_STARTUP_MS;
  const requestMs = options.requestMs ?? 5_000;
  const deadline = started + timeoutMs;
  let attempts = 0;
  let last = 'No HTTPS response';
  while (Date.now() < deadline) {
    attempts++;
    try {
      const status = await new Promise<number>((resolve, reject) => {
        const request = https.request(new URL('/api/health', options.origin), {
          ca: options.ca, agent: false,
          headers: options.token ? { authorization: `Bearer ${options.token}` } : {},
        }, response => {
          response.resume();
          response.once('end', () => { clearTimeout(timer); resolve(response.statusCode ?? 0); });
          response.once('error', error => { clearTimeout(timer); reject(error); });
        });
        const timer = setTimeout(() => {
          request.destroy(Object.assign(new Error('HTTPS readiness request timed out'), { code: 'ETIMEDOUT' }));
        }, Math.max(1, Math.min(requestMs, deadline - Date.now())));
        request.once('error', error => { clearTimeout(timer); reject(error); });
        request.once('close', () => clearTimeout(timer));
        request.end();
      });
      if (status === 200) return { attempts, elapsedMs: Date.now() - started };
      if (status !== 503) throw Object.assign(new Error(`HTTPS health returned ${status}`), { statusCode: status });
      last = 'HTTPS health returned 503 while starting';
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT'].includes(code ?? '')) throw error;
      last = (error as Error).message;
    }
    const remaining = deadline - Date.now();
    if (remaining > 0) await delay(Math.min(options.pollMs ?? 250, remaining));
  }
  throw Object.assign(new Error(`HTTPS did not become ready within ${timeoutMs} ms: ${last}`), { code: 'ETIMEDOUT' });
}

interface AcceptanceWaitOptions {
  timeoutMs?: number;
  pollMs?: number;
  diagnostics?: string;
}

/** Poll read-only state within its operation's existing budget. The controller
 * may miss one short request while verifying a large runtime. Never use this
 * to retry an action that might already have been admitted. */
export async function waitForAcceptance<T>(read: () => Promise<T>, ready: (value: T) => boolean, label: string, options: AcceptanceWaitOptions = {}): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 240_000;
  const deadline = Date.now() + timeoutMs;
  let last: T | undefined;
  let transient: string | undefined;
  while (Date.now() < deadline) {
    try {
      const value = last = await read();
      if (ready(value)) return value;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!['ENOENT', 'ECONNREFUSED', 'ETIMEDOUT'].includes(code ?? '')) throw error;
      transient = code;
    }
    const remaining = deadline - Date.now();
    if (remaining > 0) await delay(Math.min(options.pollMs ?? 300, remaining));
  }
  const phase = last && typeof last === 'object' && 'phase' in last ? ` (still ${String(last.phase)})` : '';
  const reason = transient ? ` (last observation: ${transient})` : '';
  const diagnostics = options.diagnostics ? `. See ${options.diagnostics}` : '';
  throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)} s: ${label}${phase}${reason}${diagnostics}`);
}

/**
 * Start the server as a child process and wait for it to be ready.
 *
 * It runs the built server (`dist/service/http-server.cjs`). With `dev: true`
 * it runs the checkout's source instead, live (`scripts/serve.ts dev`).
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { runtimeRepository } from '@/lib/releases/runtime-identity';

export interface StartServerOptions {
  port: number;
  dev?: boolean;
  /** When set, wrap the spawn in `portless <name> ...` so the dev server is
   *  reachable at `<name>.localhost`. Caller is responsible for verifying
   *  portless is installed (see `isPortlessInstalled`). */
  portlessName?: string;
  /** The address the server listens on. The HTTP/2 gateway keeps the server
   *  behind it on loopback and a private port. */
  hostname?: string;
  supervised?: boolean;
  node?: string;
  repo?: string;
  env?: NodeJS.ProcessEnv;
}

export function startServer(opts: StartServerOptions): ChildProcess {
  const repo = opts.repo ?? runtimeRepository();
  // tsx is loaded into the process, not run as one, so this child is the one
  // that gets our signals and messages.
  const server = opts.dev
    ? ['--import', 'tsx', path.join(repo, 'scripts/serve.ts'), 'dev']
    : [path.join(repo, 'dist/service/http-server.cjs')];
  const env: NodeJS.ProcessEnv = { ...process.env, ...opts.env, RI_DESKTOP_MODE: opts.dev ? 'development' : 'production', NODE_ENV: opts.dev ? 'development' : 'production' };

  // Under portless: portless picks a random port (4000-4999) and injects it
  // via $PORT to the child. We must NOT override PORT here, or the server will
  // bind to a port portless isn't proxying to → 502 at the static hostname.
  // Without portless: we own the port (allocated by start.ts) and pass it.
  if (opts.portlessName) {
    return spawn(
      'portless',
      [opts.portlessName, opts.node ?? process.execPath, ...server],
      { cwd: repo, stdio: ['ignore', 'inherit', 'inherit'], env: { ...env, RI_HTTP_HOST: opts.hostname ?? '0.0.0.0' } },
    );
  }

  if (opts.supervised) {
    return spawn(opts.node ?? process.execPath, server, {
      cwd: repo, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...env, PORT: String(opts.port), RI_HTTP_HOST: opts.hostname ?? '127.0.0.1' },
    });
  }
  return spawn(opts.node ?? process.execPath, server, {
    cwd: repo,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...env, PORT: String(opts.port), RI_HTTP_HOST: opts.hostname ?? '0.0.0.0' },
  });
}

export function isPortlessInstalled(): boolean {
  return spawnSync('command', ['-v', 'portless'], {
    stdio: 'ignore',
    shell: true,
  }).status === 0;
}

export async function waitForServer(baseUrl: string, timeoutMs = 30_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const probe = await probeHealth(baseUrl);
    if (probe.status === 'ok') return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Server did not respond at ${baseUrl} within ${timeoutMs}ms`);
}

/**
 * Confirms that *our* app is the thing listening at this base URL.
 * Relies on `/api/health` returning 200 with the expected app name —
 * any other process at that URL will either refuse connection, return
 * a non-200, or respond with a body that doesn't match.
 */
export async function isOurServerRunning(baseUrl: string): Promise<boolean> {
  return (await probeHealth(baseUrl)).status === 'ok';
}

export interface HealthInfo {
  ok: boolean;
  app: string;
  port: number;
}

export type HealthProbe =
  | { status: 'ok'; info: HealthInfo }
  | { status: 'offline' }
  | { status: 'unreachable'; detail: string }
  | { status: 'unknown-app'; detail: string };

/**
 * Probe `/api/health` at a given base URL.
 *
 * Accepts either `http://localhost:4224` or `https://ri.localhost` — the
 * latter is used when the dev server is fronted by a static-hostname proxy
 * (portless.sh, caddy, etc.) and the underlying port is allocated by the
 * proxy rather than known to us.
 *
 * Timeout is generous (10s) because a computer busy with a build can take
 * several seconds to answer.
 * `/api/health` is unauthenticated, so no token is required.
 */
export async function probeHealth(baseUrl: string): Promise<HealthProbe> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/health`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      // 502/503/504 from a reverse proxy means the proxy is up but our
      // backend hasn't bound yet — treat as offline so callers retry.
      if (res.status >= 502 && res.status <= 504) return { status: 'offline' };
      return { status: 'unknown-app', detail: `HTTP ${res.status}` };
    }
    const body = (await res.json()) as Partial<HealthInfo>;
    if (typeof body.port !== 'number' || typeof body.app !== 'string') {
      return { status: 'unknown-app', detail: 'health response missing fields' };
    }
    return { status: 'ok', info: { ok: body.ok ?? true, app: body.app, port: body.port } };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    // Connection-refused / DNS / TLS errors all mean "nothing answering" —
    // surface as offline so polling loops know to retry rather than abort.
    if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed/i.test(detail)) {
      return { status: 'offline' };
    }
    return { status: 'unreachable', detail };
  }
}

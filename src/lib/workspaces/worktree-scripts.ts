import { spawn } from 'node:child_process';
import { processState } from '@/lib/process-state';
import { sanitizeChildEnv } from '@/lib/utils/sanitize-child-env';

export interface WorktreeScriptResult {
  ok: boolean;
  exitCode: number | null;
  output: string;
  /** Ended by `stopWorktreeScripts`, not by itself. */
  stopped?: boolean;
}

/** Scripts running now, by worktree, so archiving one can stop them. */
const running = processState('worktreeScripts', () => new Map<string, Set<() => Promise<void>>>());

/** The end of each stream is all anyone reads, and an install can print without limit. */
const KEPT_OUTPUT = 256 * 1024;
const STOP_GRACE_MS = 3_000;

/**
 * Run a worktree lifecycle script (setup / teardown) as `sh -lc` in the
 * worktree. Ri stays strategy-agnostic — the project's command decides what
 * happens (install deps, clone caches, migrate, codegen, …). The source
 * checkout path is exported as `$RI_SOURCE_CHECKOUT_PATH` (plus the worktree
 * path and branch) so a setup can clone a warm `node_modules` from the main
 * repo (e.g. `cp -c "$RI_SOURCE_CHECKOUT_PATH/node_modules" node_modules`).
 *
 * It runs in its own process group, so stopping it or running out of time
 * ends everything it started and not just the shell.
 *
 * Returns the result rather than throwing — callers decide whether a failure
 * is fatal (setup) or best-effort (teardown).
 */
export function runWorktreeScript(opts: {
  command: string;
  worktreePath: string;
  sourceCheckoutPath: string;
  branch?: string;
  /** Generous default — installs can be slow. */
  timeoutMs?: number;
}): Promise<WorktreeScriptResult> {
  // Sanitize like supervised dev servers do — drop Ri's Next worker plumbing
  // (TURBOPACK, PORT, …) and NODE_ENV so the setup command (e.g. `yarn install`)
  // runs in a clean, dev-appropriate env instead of inheriting Ri's server
  // env. The RI_* context vars are re-added explicitly (sanitize strips the
  // RI_ prefix, then applies these).
  const env = sanitizeChildEnv({
    RI_SOURCE_CHECKOUT_PATH: opts.sourceCheckoutPath,
    RI_WORKTREE_PATH: opts.worktreePath,
    ...(opts.branch ? { RI_BRANCH_NAME: opts.branch } : {}),
  });
  return new Promise((resolve) => {
    const child = spawn('sh', ['-lc', opts.command], {
      cwd: opts.worktreePath,
      env,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout = (stdout + chunk).slice(-KEPT_OUTPUT); });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-KEPT_OUTPUT); });

    let stopped = false;
    const stop = async () => {
      stopped = true;
      await endGroup(child);
    };
    const timer = setTimeout(() => void endGroup(child), opts.timeoutMs ?? 15 * 60_000);
    const scripts = running.get(opts.worktreePath) ?? new Set();
    running.set(opts.worktreePath, scripts.add(stop));

    const finish = (exitCode: number | null, failure = 'script failed') => {
      clearTimeout(timer);
      scripts.delete(stop);
      if (scripts.size === 0 && running.get(opts.worktreePath) === scripts) running.delete(opts.worktreePath);
      const output = `${stdout}${stderr}`;
      const ok = exitCode === 0 && !stopped;
      resolve({ ok, exitCode, output: ok ? output : output.trim() || failure, ...(stopped ? { stopped } : {}) });
    };
    child.once('error', (err) => finish(null, err.message));
    child.once('close', (code) => finish(code));
  });
}

/** Stop every script running in a worktree, and wait until nothing they started is left. */
export async function stopWorktreeScripts(worktreePath: string): Promise<void> {
  await Promise.all([...(running.get(worktreePath) ?? [])].map((stop) => stop()));
}

/** SIGTERM to the script's whole group, then SIGKILL if any of it is still there after a grace period. */
async function endGroup(child: ReturnType<typeof spawn>): Promise<void> {
  const signal = (name: NodeJS.Signals | 0): boolean => {
    try {
      return process.kill(-child.pid!, name);
    } catch {
      return false;
    }
  };
  // No groups on Windows, and none when it never started.
  if (!signal('SIGTERM')) {
    child.kill('SIGTERM');
    return;
  }
  const deadline = Date.now() + STOP_GRACE_MS;
  while (signal(0)) {
    if (Date.now() > deadline) {
      signal('SIGKILL');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

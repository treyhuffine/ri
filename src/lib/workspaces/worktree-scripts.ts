import { spawn } from 'node:child_process';
import { processState } from '@/lib/process-state';
import { sanitizeChildEnv } from '@/lib/utils/sanitize-child-env';
import { terminateWindowsTree } from '@/lib/utils/windows-processes';

export interface WorktreeScriptResult {
  ok: boolean;
  exitCode: number | null;
  output: string;
  /** Ended by `stopWorktreeSetup`, not by itself. */
  stopped?: boolean;
}

/** How to stop the setup under way in each worktree, so archiving one can. */
const running = processState('worktreeSetup', () => new Map<string, Set<() => Promise<void>>>());

/** Register work that writes in a worktree. Returns what to call once it's done. */
export function onStopWorktreeSetup(worktreePath: string, stop: () => Promise<void>): () => void {
  const stops = running.get(worktreePath) ?? new Set();
  running.set(worktreePath, stops.add(stop));
  return () => {
    stops.delete(stop);
    if (stops.size === 0 && running.get(worktreePath) === stops) running.delete(worktreePath);
  };
}

/** Stop the setup under way in a worktree, and wait for it to end. */
export async function stopWorktreeSetup(worktreePath: string): Promise<void> {
  await Promise.all([...(running.get(worktreePath) ?? [])].map((stop) => stop()));
}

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
 * ends what it started and not just the shell. Only a process that leaves the
 * group (a daemon) or outlives Ri itself is out of reach.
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
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout = (stdout + chunk).slice(-KEPT_OUTPUT); });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-KEPT_OUTPUT); });

    let ended: 'stopped' | 'timed out' | null = null;
    const end = async (why: NonNullable<typeof ended>) => {
      ended ??= why;
      await endGroup(child);
      // A daemon that left the group can hold these open, and `close` waits for them.
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const timeoutMs = opts.timeoutMs ?? 15 * 60_000;
    const timer = setTimeout(() => void end('timed out'), timeoutMs);
    const done = onStopWorktreeSetup(opts.worktreePath, () => end('stopped'));

    const finish = (exitCode: number | null, failure = `The script failed${exitCode === null ? '' : ` with exit code ${exitCode}`}.`) => {
      clearTimeout(timer);
      done();
      const output = `${stdout}${stderr}`;
      // Whatever its exit code: a script can catch the signal and exit 0 with its work half done.
      if (exitCode === 0 && !ended) return resolve({ ok: true, exitCode, output });
      const why = ended === 'timed out' ? `The script was stopped after ${Math.round(timeoutMs / 60_000)} minutes.` : null;
      resolve({ ok: false, exitCode, output: why ? `${output}\n${why}`.trim() : output.trim() || failure, ...(ended === 'stopped' ? { stopped: true } : {}) });
    };
    child.once('error', (err) => finish(null, err.message));
    child.once('close', (code) => finish(code));
  });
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
  if (process.platform === 'win32') {
    if (child.pid) await terminateWindowsTree(child.pid).catch(() => child.kill());
    return;
  }
  if (!signal('SIGTERM')) return;
  const deadline = Date.now() + STOP_GRACE_MS;
  while (signal(0)) {
    if (Date.now() > deadline) {
      signal('SIGKILL');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

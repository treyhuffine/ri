/**
 * Running Git for turn snapshots. Two kinds of call, kept apart on purpose:
 *
 * - `readUserGit` asks the person's own repository a question. It takes no
 *   optional locks, starts no file monitor and never runs a hook, so asking
 *   changes nothing there.
 * - `storeGit` works on Ri's private store: its own Git directory and index,
 *   with none of the person's Git configuration.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { sanitizeChildEnv } from '@/lib/utils/sanitize-child-env';
import { SnapshotError } from './errors';

export interface GitOutput {
  code: number;
  stdout: Buffer;
  stderr: string;
}

interface RunOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  input?: Buffer | string;
  signal?: AbortSignal;
  /** Output past this stops the command and fails it. */
  maxBytes?: number;
}

const MAX_OUTPUT = 256 * 1024 * 1024;

/** The environment without anything that would point Git at another repository. */
export function plainEnv(): NodeJS.ProcessEnv {
  const env = sanitizeChildEnv();
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) env[key] = undefined;
  return {
    ...env,
    LC_ALL: 'C',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    // Paths are paths: a file named `*.ts` or `:x` is that file, never a pattern.
    GIT_LITERAL_PATHSPECS: '1',
    // Reading must never download: a partial clone's missing objects stay missing.
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
  };
}

export function runGit(args: string[], options: RunOptions): Promise<GitOutput> {
  const { cwd, env, input, signal, maxBytes = MAX_OUTPUT } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new SnapshotError('timed_out'));
    const child = spawn('git', args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let size = 0;
    let stderr = '';
    let failure: Error | null = null;
    const stop = (error: Error) => {
      failure ??= error;
      child.kill('SIGKILL');
    };
    const onAbort = () => stop(new SnapshotError('timed_out'));
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) stop(new SnapshotError('too_large', 'Git returned more than Ri reads at once.'));
      else out.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 16_384) stderr += chunk.toString('utf8');
    });
    // A command that ends before reading all its input is judged by its exit code.
    child.stdin.on('error', () => {});
    child.on('error', (error: NodeJS.ErrnoException) => {
      signal?.removeEventListener('abort', onAbort);
      // The same error says there's no Git and that there's no folder to run it in.
      const noGit = error.code === 'ENOENT' && fs.existsSync(/* turbopackIgnore: true */ cwd);
      reject(new SnapshotError(noGit ? 'no_git' : 'git_failed', error.message));
    });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (failure) reject(failure);
      else resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr: stderr.trim() });
    });
    child.stdin.end(input);
  });
}

/** Ask the person's repository something. Returns null when Git says no. */
export async function readUserGit(cwd: string, args: string[], signal?: AbortSignal): Promise<Buffer | null> {
  const result = await runGit(['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, env: plainEnv(), signal });
  return result.code === 0 ? result.stdout : null;
}

export async function readUserGitText(cwd: string, args: string[], signal?: AbortSignal): Promise<string | null> {
  const out = await readUserGit(cwd, args, signal);
  return out === null ? null : out.toString('utf8').replace(/\n$/, '');
}

export interface StoreCall {
  gitDir: string;
  /** Set for calls that read or write a folder's files. */
  work?: { top: string; indexFile: string; config: string[] };
  /** Reach the disk before returning, for the picture a restore can fall back on. */
  durable?: boolean;
  input?: Buffer | string;
  signal?: AbortSignal;
  maxBytes?: number;
}

/** Run Git on the private store and return whatever it said. */
export function storeGit(args: string[], call: StoreCall): Promise<GitOutput> {
  const env: NodeJS.ProcessEnv = {
    ...plainEnv(),
    GIT_DIR: call.gitDir,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const config = [
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'core.fsmonitor=false',
    '-c', 'core.autocrlf=false',
    '-c', 'core.looseCompression=1',
    '-c', 'core.preloadIndex=true',
    '-c', 'gc.auto=0',
    ...(call.durable ? ['-c', 'core.fsync=all', '-c', 'core.fsyncMethod=batch'] : ['-c', 'core.fsync=none']),
  ];
  if (call.work) {
    env.GIT_WORK_TREE = call.work.top;
    env.GIT_INDEX_FILE = call.work.indexFile;
    config.push('-c', 'core.bare=false', ...call.work.config);
  }
  return runGit([...config, ...args], {
    cwd: call.work?.top ?? call.gitDir,
    env,
    input: call.input,
    signal: call.signal,
    maxBytes: call.maxBytes,
  });
}

/** The same, failing on anything but success. */
export async function storeGitOutput(args: string[], call: StoreCall): Promise<GitOutput> {
  const result = await storeGit(args, call);
  if (result.code !== 0) throw new SnapshotError('git_failed', `git ${args[0]}: ${result.stderr.slice(0, 500)}`);
  return result;
}
export const storeGitOk = async (args: string[], call: StoreCall): Promise<Buffer> => (await storeGitOutput(args, call)).stdout;

/** Entries of a `-z` listing. */
export function zeroList(out: Buffer): string[] {
  return out.length === 0 ? [] : out.toString('utf8').split('\0').filter(Boolean);
}

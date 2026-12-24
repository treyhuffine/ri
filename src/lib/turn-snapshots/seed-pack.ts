/**
 * Copy one tree's files from the person's repository into a store, as one
 * pack piped from one Git to the other. Their repository is only read, and a
 * pack cut off on the way is refused whole by the receiving side.
 */

import { spawn } from 'node:child_process';
import { plainEnv } from './git';

export interface SeedOptions {
  /** The repository to read. */
  top: string;
  tree: string;
  gitDir: string;
  /** Larger files aren't captured, so they aren't copied. */
  maxBlobBytes: number;
  /** Stop once the pack is larger than this. */
  maxBytes: number;
  signal?: AbortSignal;
}

export function seedPack({ top, tree, gitDir, maxBlobBytes, maxBytes, signal }: SeedOptions): Promise<'done' | 'too_large' | 'failed'> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve('failed');
    let bytes = 0;
    const from = spawn('git', ['-c', 'core.fsmonitor=false', 'pack-objects', '--revs', '--stdout', '-q', '--window=0', '--threads=4', `--filter=blob:limit=${maxBlobBytes}`],
      { cwd: top, env: plainEnv(), stdio: ['pipe', 'pipe', 'ignore'] });
    const into = spawn('git', ['index-pack', '--stdin', '--threads=4'],
      { cwd: gitDir, env: { ...plainEnv(), GIT_DIR: gitDir, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }, stdio: ['pipe', 'ignore', 'ignore'] });
    const codes: Array<number | null> = [];
    const stop = () => {
      from.kill('SIGKILL');
      into.kill('SIGKILL');
    };
    const done = (code: number | null) => {
      codes.push(code);
      if (code !== 0) stop();
      if (codes.length < 2) return;
      signal?.removeEventListener('abort', stop);
      resolve(codes.every((each) => each === 0) ? 'done' : bytes > maxBytes ? 'too_large' : 'failed');
    };
    signal?.addEventListener('abort', stop, { once: true });
    for (const child of [from, into]) {
      let ended = false;
      const once = (code: number | null) => { if (!ended) { ended = true; done(code); } };
      child.on('error', () => once(-1));
      child.on('close', once);
      child.stdin.on('error', () => {});
    }
    from.stdout.on('data', (chunk: Buffer) => { if ((bytes += chunk.length) > maxBytes) stop(); });
    from.stdout.pipe(into.stdin);
    from.stdin.end(`${tree}\n`);
  });
}

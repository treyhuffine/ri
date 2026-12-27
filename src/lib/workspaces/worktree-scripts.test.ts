import { afterAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runWorktreeScript, stopWorktreeSetup } from './worktree-scripts';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-worktree-scripts-')));
afterAll(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const run = (command: string, timeoutMs?: number) => runWorktreeScript({ command, worktreePath: ROOT, sourceCheckoutPath: '/source', branch: 'agent/x', timeoutMs });
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
// Linux still answers for a process that has just died, until init collects it.
const gone = (pid: number) => vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000 });

describe('runWorktreeScript', () => {
  it('runs in the worktree with its context, and returns what it printed', async () => {
    expect(await run('echo "$PWD $RI_SOURCE_CHECKOUT_PATH $RI_BRANCH_NAME"; echo warned >&2')).toEqual({ ok: true, exitCode: 0, output: `${ROOT} /source agent/x\nwarned\n` });
  });

  it('returns a failure with its exit code and output, and never throws', async () => {
    expect(await run('echo no lockfile >&2; exit 3')).toEqual({ ok: false, exitCode: 3, output: 'no lockfile' });
    expect(await run('exit 4')).toMatchObject({ output: 'The script failed with exit code 4.' });
    expect(await runWorktreeScript({ command: 'true', worktreePath: path.join(ROOT, 'missing'), sourceCheckoutPath: ROOT })).toMatchObject({ ok: false, exitCode: null });
  });

  const background = (name: string) => `sleep 20 & echo $! > ${name}.tmp; mv ${name}.tmp ${name}; wait`;
  const started = (name: string) => vi.waitFor(() => Number(fs.readFileSync(path.join(ROOT, name), 'utf8')), { timeout: 10_000 });

  it('ends what the script started when it is stopped', async () => {
    const script = run(background('stopped'));
    const pid = await started('stopped');
    await stopWorktreeSetup(ROOT);
    expect(await script).toMatchObject({ ok: false, stopped: true });
    await gone(pid);
  });

  it('ends it when it runs out of time, and calls that a failure even if it exits 0', async () => {
    const script = run(`trap 'exit 0' TERM; ${background('timed-out')}`, 3_000);
    const pid = await started('timed-out');
    expect(await script).toMatchObject({ ok: false, output: expect.stringMatching(/^The script was stopped after/) });
    await gone(pid);
  });

  it('returns after running out of time even when a daemon it left holds its output open', async () => {
    const daemon = `perl -e 'use POSIX; if (fork() == 0) { POSIX::setsid(); sleep 12; exit }'`;
    const since = Date.now();
    expect(await run(`${daemon}; sleep 12`, 1_000)).toMatchObject({ ok: false });
    expect(Date.now() - since).toBeLessThan(8_000);
  });
});

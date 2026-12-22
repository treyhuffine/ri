import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runWorktreeScript, stopWorktreeScripts } from './worktree-scripts';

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

describe('runWorktreeScript', () => {
  it('runs in the worktree with its context, and returns what it printed', async () => {
    expect(await run('echo "$PWD $RI_SOURCE_CHECKOUT_PATH $RI_BRANCH_NAME"; echo warned >&2')).toEqual({ ok: true, exitCode: 0, output: `${ROOT} /source agent/x\nwarned\n` });
  });

  it('returns a failure with its exit code and output, and never throws', async () => {
    expect(await run('echo no lockfile >&2; exit 3')).toEqual({ ok: false, exitCode: 3, output: 'no lockfile' });
    expect(await runWorktreeScript({ command: 'true', worktreePath: path.join(ROOT, 'missing'), sourceCheckoutPath: ROOT })).toMatchObject({ ok: false, exitCode: null });
  });

  it('ends everything the script started when it runs out of time or is stopped', async () => {
    const background = (name: string) => `sleep 30 & echo $! > ${name}; wait`;
    const pid = (name: string) => Number(fs.readFileSync(path.join(ROOT, name), 'utf8'));

    expect(await run(background('timed-out'), 400)).toMatchObject({ ok: false, exitCode: null });
    expect(alive(pid('timed-out'))).toBe(false);

    const script = run(background('stopped'));
    await new Promise((r) => setTimeout(r, 400));
    await stopWorktreeScripts(ROOT);
    expect(await script).toMatchObject({ ok: false, stopped: true });
    expect(alive(pid('stopped'))).toBe(false);
  });
});

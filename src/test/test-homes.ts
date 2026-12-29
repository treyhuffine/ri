/**
 * Every test file gets a throwaway Home, and a run removes the ones it made
 * when it ends. Nothing did until December 2026, and one busy week of runs left
 * 33,000 of them, 25 GB, on a computer that then ran out of space.
 *
 * Each Home is written down in a folder that belongs to the run, so what's
 * removed is exactly what was made, never what a name happens to match. A run
 * that was stopped halfway is cleaned up by the next one.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RUN_ENV = 'RI_VITEST_RUN';
const HOME = 'ri-vitest-root-';
const RUN = 'ri-vitest-run-';

/** For the test file that's about to start (`setup-env.ts`). */
export function makeTestHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), HOME));
  const run = process.env[RUN_ENV];
  if (run) fs.writeFileSync(path.join(run, path.basename(home)), '');
  return home;
}

export function beginRun(pid = process.pid): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `${RUN}${pid}-`));
}

export function endRun(run: string): void {
  const remove = (at: string) => { try { fs.rmSync(at, { recursive: true, force: true, maxRetries: 3 }); } catch { /* a program a test started still writes there */ } };
  for (const name of fs.readdirSync(run)) if (name.startsWith(HOME)) remove(path.join(path.dirname(run), name));
  remove(run);
}

const isRunning = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };

/** What runs that were stopped before they could clean up left behind. */
export function endStoppedRuns(): void {
  for (const name of fs.readdirSync(os.tmpdir())) {
    const pid = new RegExp(`^${RUN}(\\d+)-`).exec(name)?.[1];
    if (pid && !isRunning(Number(pid))) try { endRun(path.join(os.tmpdir(), name)); } catch { /* another run got to it first */ }
  }
}

/** Vitest calls this once before a run, and what it returns once after. */
export default function setup(): () => void {
  endStoppedRuns();
  const run = beginRun();
  process.env[RUN_ENV] = run;
  return () => endRun(run);
}

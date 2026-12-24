/** Real folders, and the pictures a turn takes of them, for the restore tests. */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, vi } from 'vitest';
import { runnerState } from '@/lib/runner/live-state';
import { _resetReservations } from '@/lib/turn-snapshots/reservations';
import { _forgetRunning, applyRestore, planRestore } from '@/lib/turn-snapshots/restore';
import type { RestorePlan, RestoreRequest, RestoreResult, RestoreStep } from '@/lib/turn-snapshots/restore-types';
import { resolveUnits } from '@/lib/turn-snapshots/roots';
import { captureUnit } from '@/lib/turn-snapshots/store';

/** The person's folder, and the throwaway one around it. New for every test. */
export let base: string;
export let folder: string;
const saved = { root: process.env.RI_ROOT, work: process.env.RI_WORK_DIR };
export const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
export const sh = (script: string, cwd = folder) => execFileSync('sh', ['-ec', script], { cwd, encoding: 'utf8' });
export const at = (name: string) => path.join(folder, name);
export const text = (name: string) => fs.readFileSync(at(name), 'utf8');
export const put = (name: string, content: string | Buffer) => {
  fs.mkdirSync(path.dirname(at(name)), { recursive: true });
  fs.writeFileSync(at(name), content);
};

export function inTemporaryFolder(): void {
  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-restore-')));
    folder = path.join(base, 'project');
    fs.mkdirSync(folder);
    process.env.RI_ROOT = path.join(base, 'home');
    process.env.RI_WORK_DIR = path.join(base, 'work');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    _resetReservations();
    _forgetRunning();
    runnerState.sessionInfo.clear();
    for (const [key, value] of [['RI_ROOT', saved.root], ['RI_WORK_DIR', saved.work]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    sh('chmod -R u+rwx .', base);
    fs.rmSync(base, { recursive: true, force: true });
  });
}

export function repo(): void {
  git(folder, 'init', '-q', '-b', 'main');
  put('kept.txt', 'kept\n');
  put('src/a.ts', 'one\ntwo\n');
  put('src/b.ts', 'b\n');
  put('.gitignore', 'ignored/\n.env\n');
  git(folder, 'add', '-A');
  git(folder, 'commit', '-qm', 'first');
}

/** Every file and folder under one, exactly: content, permissions, links. */
export function everything(dir = folder): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of (fs.readdirSync(dir, { recursive: true }) as string[]).sort()) {
    if (name === '.git' || name.startsWith('.git/')) continue;
    const stat = fs.lstatSync(path.join(dir, name));
    out[name] = stat.isSymbolicLink() ? `link ${fs.readlinkSync(path.join(dir, name))}`
      : stat.isDirectory() ? 'folder' : `${(stat.mode & 0o777).toString(8)} ${fs.readFileSync(path.join(dir, name)).toString('base64')}`;
  }
  return out;
}
/** What a restore must never touch in the person's repository. */
export const gitState = () => [git(folder, 'rev-parse', 'HEAD'), git(folder, 'for-each-ref'), git(folder, 'symbolic-ref', '-q', 'HEAD'), git(folder, 'ls-files', '-s'), git(folder, 'stash', 'list')].join('\n');

/** Take the pictures a turn would, around some work. */
export async function turn(work: string | (() => void | Promise<unknown>), where: string[] = [folder]): Promise<RestoreStep> {
  const { units } = await resolveUnits(where.map((each, i) => ({ path: each, label: i ? path.basename(each) : null })));
  const id = uuidv7();
  const take = (name: 'before' | 'after') => Promise.all(units.map((unit) => captureUnit(unit, { ref: `refs/ri/turns/${id}/${unit.unit}/${name}`, when: name === 'before' ? 'before_turn' : 'after_turn' })));
  const before = await take('before');
  if (typeof work === 'string') sh(work);
  else await work();
  const after = await take('after');
  return {
    id, kind: 'turn',
    roots: units.map((unit, i) => ({
      unit: unit.unit, store: unit.store, path: unit.path, label: unit.label, kind: unit.kind,
      before: before[i]!.id, after: after[i]!.id, gitBefore: before[i]!.git, gitAfter: after[i]!.git,
    })),
  };
}
export const ask = (...steps: RestoreStep[]): RestoreRequest => ({ id: uuidv7(), chatSessionId: 'chat', steps, linked: steps.flatMap((step) => step.roots.flatMap((root) => (root.label === null ? [] : [root.path]))) });
export const files = (plan: RestorePlan) => Object.fromEntries(plan.roots.flatMap((root) => root.files.map((file) => [file.path, file.action])));
export const conflicts = (plan: RestorePlan) => Object.fromEntries(plan.roots.flatMap((root) => root.conflicts.map((file) => [file.path, file.reason])));

export async function restore(request: RestoreRequest, acceptPartial = false): Promise<RestoreResult> {
  const plan = await planRestore(request);
  const answer = await applyRestore(request, plan.hash, acceptPartial);
  if (!answer.ok) throw new Error(`refused: ${answer.refused} ${JSON.stringify(answer.plan)}`);
  return answer.result;
}

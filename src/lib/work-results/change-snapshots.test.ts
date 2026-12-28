import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const saveAttachment = vi.hoisted(() => vi.fn(async ({ originalName }: { originalName: string }) => ({ fileName: originalName })));
const folder = vi.hoisted(() => ({ cwd: '' }));
vi.mock('@/lib/home/authority', () => ({ assertPersonalCapability: vi.fn() }));
vi.mock('@/lib/attachments/save', () => ({ saveAttachment }));
vi.mock('@/lib/db/queries', () => ({
  getChatSession: () => ({ userId: 'local', executionId: 'run', surfaceKind: null }),
  listReferenceFoldersForWorkspace: () => [],
}));
vi.mock('./reviewer-preferences', () => ({
  getWorkResultSourceWorkspace: () => ({ id: 'agent', isGit: true, cwd: folder.cwd }),
}));

import { captureChanges } from './change-snapshots';

let repo: string;
let base: string;
let head: string;
let small: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: folder.cwd, encoding: 'utf8' }).trim();

beforeAll(() => {
  folder.cwd = mkdtempSync(path.join(tmpdir(), 'ri-snapshot-'));
  repo = path.basename(folder.cwd);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(path.join(folder.cwd, 'readme.md'), 'start\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  base = git('rev-parse', 'HEAD');
  git('checkout', '-qb', 'feature');
  // About 6 MiB of diff: over the git helper's 4 MiB default, under the 16 MiB limit.
  writeFileSync(path.join(folder.cwd, 'data.txt'), 'a line of generated data\n'.repeat(250_000));
  git('add', '.');
  git('commit', '-qm', 'head');
  head = git('rev-parse', 'HEAD');
  git('checkout', '-qb', 'small', base);
  writeFileSync(path.join(folder.cwd, 'readme.md'), 'start\nmore\n');
  git('commit', '-qam', 'small');
  small = git('rev-parse', 'HEAD');
});
afterAll(() => { rmSync(folder.cwd, { recursive: true, force: true }); });
beforeEach(() => { saveAttachment.mockClear(); });

it('saves a local diff larger than 4 MiB', async () => {
  const [saved] = await captureChanges('chat', 'local', 'big', [{ repo, branch: 'feature', head_sha: head, base_sha: base }]);
  expect(saveAttachment).toHaveBeenCalledTimes(1);
  expect(saved.change).toMatchObject({ repo, branch: 'feature', headSha: head, baseSha: base });
});

it('saves nothing when any change is refused', async () => {
  const stale = 'f'.repeat(40);
  await expect(captureChanges('chat', 'local', 'mixed', [
    { repo, branch: 'small', head_sha: small, base_sha: base },
    { repo, branch: 'main', head_sha: stale, base_sha: base },
  ])).rejects.toMatchObject({ code: 'conflict' });
  expect(saveAttachment).not.toHaveBeenCalled();
});

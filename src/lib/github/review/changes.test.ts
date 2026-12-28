import { execFileSync } from 'node:child_process';
import { writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createTestHome } from '@/test/fixtures/home';
import { changedFiles, fileContents } from './changes';
import type { Pull } from './types';

it('reads exact committed blobs across renames, additions, removals and binaries without touching local edits', async () => {
  const home = await createTestHome();
  try {
    const { createWorkspace, setAgentFolder } = await import('@/lib/db/queries');
    const { ensureHomeIdentity } = await import('@/lib/home/identity');
    const identity = ensureHomeIdentity();
    const cwd = home.root;
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Reviewer', '-c', 'user.email=review@example.com',
      '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('remote', 'add', 'origin', 'git@github.com:acme/test.git');
    const workspace = createWorkspace({ name: 'Test', cwd, isGit: true });
    setAgentFolder(workspace.id, identity.home.hostDeviceId, cwd);
    const write = (path: string, content: string) => writeFileSync(join(cwd, path), content);
    write('old name', 'same\n');
    write('remove', 'old\n');
    write('modify', 'before\n');
    git('add', 'old name', 'remove', 'modify');
    git('commit', '-qm', 'base');
    const baseSha = git('rev-parse', 'HEAD');
    renameSync(join(cwd, 'old name'), join(cwd, 'new name'));
    unlinkSync(join(cwd, 'remove'));
    write('add', 'new\n');
    write('modify', 'after\n');
    write('binary', 'a\0b');
    git('add', '-u');
    git('add', 'add', 'binary', 'new name');
    git('commit', '-qm', 'head');
    const headSha = git('rev-parse', 'HEAD');
    write('modify', 'unsaved\n');
    const pr = { repo: 'Acme/Test', number: 3, headSha, baseSha } as Pull;
    const { files, local } = await changedFiles('sam', pr);
    expect(local).toBe(true);
    expect(files.map(f => f.path)).toEqual(['add', 'binary', 'modify', 'new name', 'remove']);
    expect(files[3]).toMatchObject({ oldPath: 'old name', status: 'renamed' });
    expect(await fileContents('sam', pr, 'add')).toMatchObject({ kind: 'split', base: '', current: 'new\n', patch: expect.stringContaining('+new') });
    expect(await fileContents('sam', pr, 'binary')).toEqual({ kind: 'binary' });
    expect(await fileContents('sam', pr, 'modify')).toMatchObject({ kind: 'split', base: 'before\n', current: 'after\n', patch: expect.stringContaining('-before\n+after') });
    expect(await fileContents('sam', pr, 'new name')).toMatchObject({ kind: 'split', base: 'same\n', current: 'same\n', patch: '' });
    expect(await fileContents('sam', pr, 'remove')).toMatchObject({ kind: 'split', base: 'old\n', current: '', patch: expect.stringContaining('-old') });
    await expect(fileContents('sam', pr, 'missing')).rejects.toThrow('Refresh');
    await expect(fileContents('sam', pr, 'old name')).rejects.toThrow('Refresh');
    expect(git('diff', '--name-only')).toBe('modify');
    expect(git('rev-parse', 'HEAD')).toBe(headSha);
  } finally { await home.cleanup(); }
});

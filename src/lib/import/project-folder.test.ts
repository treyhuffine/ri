/** Which project a chat's folder belongs to, on real git repositories. */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isProjectFolder, mainCheckoutFolder } from './project-folder';

let root: string;
let repo: string;

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'protocol.file.allow=always', ...args], { cwd, stdio: 'ignore' });
}

function makeRepo(folder: string): string {
  fs.mkdirSync(folder, { recursive: true });
  git(folder, 'init', '-q', '-b', 'main');
  git(folder, 'commit', '-q', '--allow-empty', '-m', 'start');
  return folder;
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-project-folder-')));
  repo = makeRepo(path.join(root, 'shop'));
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('mainCheckoutFolder', () => {
  it('finds the repository a worktree is a copy of, wherever the worktree is', async () => {
    const away = path.join(root, 'worktrees', 'fix-login');
    const inside = path.join(repo, '.claude', 'worktrees', 'try-this');
    git(repo, 'worktree', 'add', '-q', away);
    git(repo, 'worktree', 'add', '-q', inside);
    expect(await mainCheckoutFolder(away)).toBe(repo);
    expect(await mainCheckoutFolder(inside)).toBe(repo);
    expect(await mainCheckoutFolder(repo)).toBe(repo);
  });

  it('keeps a package of a worktree with the same package of the repository', async () => {
    const away = path.join(root, 'worktrees', 'fix-login');
    git(repo, 'worktree', 'add', '-q', away);
    for (const top of [repo, away]) fs.mkdirSync(path.join(top, 'packages', 'api'), { recursive: true });
    fs.mkdirSync(path.join(away, 'packages', 'new'), { recursive: true });
    expect(await mainCheckoutFolder(path.join(away, 'packages', 'api'))).toBe(path.join(repo, 'packages', 'api'));
    // Only in the worktree so far.
    expect(await mainCheckoutFolder(path.join(away, 'packages', 'new'))).toBe(repo);
    expect(await mainCheckoutFolder(path.join(repo, 'packages', 'api'))).toBe(path.join(repo, 'packages', 'api'));
  });

  it('leaves everything else as it is: plain folders, submodules, bare repositories, folders that are gone', async () => {
    const plain = path.join(root, 'notes');
    fs.mkdirSync(plain);
    expect(await mainCheckoutFolder(plain)).toBe(plain);

    const parent = makeRepo(path.join(root, 'parent'));
    git(parent, 'submodule', 'add', '-q', repo, 'shop');
    expect(await mainCheckoutFolder(path.join(parent, 'shop'))).toBe(path.join(parent, 'shop'));

    const bare = path.join(root, 'bare.git');
    git(root, 'clone', '-q', '--bare', repo, bare);
    const fromBare = path.join(root, 'from-bare');
    git(bare, 'worktree', 'add', '-q', fromBare, '-b', 'other');
    expect(await mainCheckoutFolder(fromBare)).toBe(fromBare);

    const gone = path.join(root, 'worktrees', 'gone');
    git(repo, 'worktree', 'add', '-q', gone);
    fs.rmSync(gone, { recursive: true });
    expect(await mainCheckoutFolder(gone)).toBe(gone);
  });
});

describe('isProjectFolder', () => {
  it('turns down places a chat only happened to run', async () => {
    const home = path.join(root, 'me');
    const computer = { home, temporary: [path.join(root, 'tmp')] };
    const riHome = path.join(home, 'ri');
    fs.mkdirSync(path.join(riHome, '.config'), { recursive: true });
    fs.writeFileSync(path.join(riHome, 'data.db'), '');
    // An app that keeps its own database is still a project.
    const app = path.join(home, 'code', 'shop');
    fs.mkdirSync(app, { recursive: true });
    fs.writeFileSync(path.join(app, 'data.db'), '');

    for (const folder of [home, root, '/', path.join(home, 'Downloads'), path.join(root, 'tmp', 'try'), riHome, path.join(riHome, 'apps', 'thing')]) {
      expect([folder, await isProjectFolder(folder, computer)]).toEqual([folder, false]);
    }
    for (const folder of [app, path.join(home, 'code'), path.join(home, 'Downloads', 'shop-main'), path.join(root, 'tmpfiles')]) {
      expect([folder, await isProjectFolder(folder, computer)]).toEqual([folder, true]);
    }
  });
});

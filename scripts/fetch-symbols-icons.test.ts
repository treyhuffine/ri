/** The icon set goes in whole or not at all, and GitHub turning a request away is asked again. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as tar from 'tar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMIT, fetchSymbolsIcons } from './fetch-symbols-icons.mjs';

let root: string;
let dest: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'symbols-test-'));
  dest = path.join(root, 'public/symbols-icons');
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

/** An archive as GitHub sends it: everything under one folder. */
async function archive(icons = ['files/ts', 'folders/folder']) {
  const src = path.join(root, 'archive', `vscode-symbols-${COMMIT}`, 'src');
  for (const icon of icons) {
    fs.mkdirSync(path.dirname(path.join(src, 'icons', icon)), { recursive: true });
    fs.writeFileSync(path.join(src, 'icons', `${icon}.svg`), `<svg id="${icon}"/>`);
  }
  fs.writeFileSync(path.join(src, '..', 'README.md'), 'not wanted');
  fs.writeFileSync(path.join(src, 'symbol-icon-theme.json'), JSON.stringify({
    file: 'ts', folder: 'folder', fileExtensions: { ts: 'ts' },
    iconDefinitions: { ts: { iconPath: './icons/files/ts.svg' }, folder: { iconPath: './icons/folders/folder.svg' } },
  }));
  const file = path.join(root, 'archive.tgz');
  await tar.c({ gzip: true, file, cwd: path.join(root, 'archive') }, [`vscode-symbols-${COMMIT}`]);
  return new Uint8Array(fs.readFileSync(file));
}

const refused = () => new Response('', { status: 503 });
const run = (fetch: () => Promise<Response>) => {
  const sleep = vi.fn(async () => {});
  const asked = vi.fn(fetch);
  return { sleep, asked, done: fetchSymbolsIcons({ dest, fetch: asked, sleep, log: () => {} }) as Promise<void> };
};
const files = () => (fs.readdirSync(dest, { recursive: true }) as string[]).filter((name) => /\.\w+$/.test(name)).map((name) => name.replaceAll('\\', '/')).sort();

describe('the file icons', () => {
  it('come from one archive, and only once', async () => {
    const body = await archive();
    const first = run(async () => new Response(body));
    await first.done;
    expect(first.asked).toHaveBeenCalledTimes(1);
    expect(files()).toEqual(['files/ts.svg', 'folders/folder.svg', 'manifest.json']);
    expect(JSON.parse(fs.readFileSync(path.join(dest, 'manifest.json'), 'utf8')).iconDefinitions.ts).toEqual({ iconPath: 'files/ts.svg' });

    const again = run(async () => new Response(body));
    await again.done;
    expect(again.asked).not.toHaveBeenCalled();
  });

  it('are asked for again when GitHub turns the request away', async () => {
    const body = await archive();
    let tries = 0;
    const { asked, sleep, done } = run(async () => (++tries < 4 ? refused() : new Response(body)));
    await done;
    expect(asked).toHaveBeenCalledTimes(4);
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(files()).toHaveLength(3);
  });

  it('stop the install with the reason when none ever came', async () => {
    const { asked, done } = run(async () => refused());
    await expect(done).rejects.toThrow(/didn't send the icons after 5 tries \(503\)/);
    expect(asked).toHaveBeenCalledTimes(5);
    expect(fs.existsSync(dest)).toBe(false);
  });

  it('fill in a set an earlier install left incomplete, and keep it when they cannot', async () => {
    const body = await archive();
    await run(async () => new Response(body)).done;
    fs.rmSync(path.join(dest, 'files/ts.svg'));

    await run(async () => refused()).done;
    expect(files()).toEqual(['folders/folder.svg', 'manifest.json']);

    await run(async () => new Response(body)).done;
    expect(files()).toHaveLength(3);
  });

  it('are never put in from an archive that lacks some', async () => {
    const body = await archive(['files/ts']);
    await expect(run(async () => new Response(body)).done).rejects.toThrow(/lacks 1 icons, such as folders\/folder\.svg/);
    expect(fs.existsSync(dest)).toBe(false);
  });
});

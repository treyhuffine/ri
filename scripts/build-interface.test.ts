import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readInterfaceBuild, readOutline } from '../src/service/interface-build';
import { buildInterface } from './build-interface.mjs';

/** A small checkout with an interface of one page, built the way the real one is. */
let root: string;
const write = (name: string, text: string) => {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const builds = () => fs.readdirSync(path.join(root, 'dist/interface')).filter(name => name !== 'current').sort();

beforeEach(() => {
  // Beside the real one, so it finds the same packages.
  root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'ri-interface-build-'));
  fs.symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules'));
  write('src/interface/main.tsx', `import './base.css';import {here} from '@/lib/navigation';document.title=here;void import('./pages/runs');`);
  write('src/interface/base.css', 'body{color:red}');
  write('src/interface/contract.ts', 'export const INTERFACE_CONTRACT = 7;');
  write('src/interface/pages/runs.tsx', `import '@/components/runs.css';export default function Runs(){return null;}`);
  write('src/components/runs.css', 'main{color:blue}');
  write('src/lib/navigation/browser.tsx', `export const here='the browser’s own';`);
  write('src/lib/navigation/index.ts', `export {useRouter as here} from 'next/navigation';`);
  write('src/interface/draw-outlines.tsx', `import {here} from '@/lib/navigation';export {INTERFACE_CONTRACT as contract} from './contract';export const drawOutlines=async()=>({drawn:{home:'<p>'+here+'</p>'},failed:['runs: no window']});`);
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

it('leaves a build the Home can serve, with what each page loads', async () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { id } = await buildInterface(root);
  const build = readInterfaceBuild(root)!;
  expect(build.id).toBe(id);
  expect(build.js[0]).toBe(build.entry);
  expect(build.css).toHaveLength(1);
  expect(build.pages.runs).toMatchObject({ js: [expect.stringMatching(/\.js$/)], css: [expect.stringMatching(/\.css$/)] });
  expect(readOutline(root, id, 'home')).toBe('<p>the browser’s own</p>');
  // One it couldn't draw is left out, and the page starts empty.
  expect(warned).toHaveBeenCalledWith(expect.stringContaining('runs: no window'));
  expect(readOutline(root, id, 'runs')).toBe('');
  // What a Home checks before it shows a build from another checkout.
  expect(build.contract).toBe(7);
  for (const file of [...build.js, ...build.css, ...build.pages.runs!.js, ...build.pages.runs!.css]) {
    expect(fs.existsSync(path.join(root, 'dist/interface', id, file)), file).toBe(true);
  }
  // Vite's side of the navigation, not Next's.
  expect(fs.readFileSync(path.join(root, 'dist/interface', id, build.entry), 'utf8')).toContain('the browser’s own');
}, 60_000);

it('gives the same source the same address, and keeps two earlier builds for the tabs on them', async () => {
  const first = await buildInterface(root);
  expect(await buildInterface(root)).toEqual(first);
  expect(builds()).toEqual([first.id]);
  const ids = [first.id];
  for (const color of ['green', 'black', 'white']) {
    write('src/interface/base.css', `body{color:${color}}`);
    ids.push((await buildInterface(root)).id);
  }
  expect(new Set(ids).size).toBe(4);
  expect(builds()).toEqual(ids.slice(1).sort());
  expect(readInterfaceBuild(root)!.id).toBe(ids[3]);
}, 60_000);

it.each([
  ['node:fs', `import fs from 'node:fs';export const read=()=>fs.readFileSync('a');`],
  ['next/headers', `import {headers} from 'next/headers';export const read=headers;`],
  ['better-sqlite3', `import Database from 'better-sqlite3';export const read=()=>new Database('a');`],
])('stops when a page reaches %s, and leaves the last build in place', async (name, source) => {
  const { id } = await buildInterface(root);
  write('src/lib/server-only.ts', source);
  write('src/interface/pages/runs.tsx', `import {read} from '@/lib/server-only';export default function Runs(){read();return null;}`);
  await expect(buildInterface(root)).rejects.toThrow(`src/lib/server-only.ts imports ${name}`);
  expect(readInterfaceBuild(root)!.id).toBe(id);
  expect(builds()).toEqual([id]);
}, 60_000);

it('stops when a stylesheet names a font or picture nothing finds', async () => {
  write('src/interface/base.css', '@font-face{font-family:Lost;src:url(fonts/lost.woff2)}');
  await expect(buildInterface(root)).rejects.toThrow('fonts/lost.woff2');
}, 60_000);

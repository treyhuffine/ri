import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { livePath, livePort, ownId } from '../src/service/own-interface';
import { serveInterface } from './dev-interface.mjs';

/** A small checkout with an interface of one page. */
let root: string;
let live: Awaited<ReturnType<typeof serveInterface>> | null = null;
const write = (name: string, text: string) => {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = async (name: string) => (await fetch(`http://127.0.0.1:${live!.port}${livePath(live!.id)}${name}`)).text();

beforeEach(() => {
  root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'ri-interface-live-'));
  fs.symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules'));
  write('src/interface/contract.ts', 'export const INTERFACE_CONTRACT = 7;');
  write('src/interface/main.tsx', `import {here} from '@/lib/navigation';import {Card} from './card';document.title=here;export const start=()=><Card/>;`);
  write('src/interface/card.tsx', `export function Card(){return <p>Before</p>;}`);
  write('src/interface/pages/dashboard.tsx', 'export default function Dashboard(){return null;}');
  write('src/lib/navigation/browser.tsx', `export const here='the browser’s own';`);
  write('src/lib/navigation/index.ts', `export {useRouter as here} from 'next/navigation';`);
});
afterEach(async () => {
  await live?.close();
  live = null;
  fs.rmSync(root, { recursive: true, force: true });
});

it('tells the Home where it runs, whose it is, and what to put in the page', async () => {
  live = await serveInterface(root);
  // Both sides work out the id from the folder. If they ever differ, the Home finds nothing to show.
  expect(live.id).toBe(ownId(root));
  expect(livePort(root)).toBe(live.port);
  const answer = JSON.parse(await read('__ri'));
  expect(answer).toMatchObject({ id: live.id, contract: 7 });
  expect(answer.head).toContain(`src="${livePath(live.id)}@vite/client"`);
  expect(answer.head).toContain(`src="${livePath(live.id)}src/interface/main.tsx"`);

  await live.close();
  live = null;
  expect(livePort(root)).toBeNull();
}, 60_000);

it('serves the source as it is now, with the browser’s side of the navigation', async () => {
  live = await serveInterface(root);
  expect(await read('src/interface/main.tsx')).toContain(`${livePath(live.id)}src/lib/navigation/browser.tsx`);
  expect(await read('src/interface/card.tsx')).toContain('Before');
  write('src/interface/card.tsx', `export function Card(){return <p>After</p>;}`);
  await expect.poll(() => read('src/interface/card.tsx'), { timeout: 10_000 }).toContain('After');
}, 60_000);

it('leaves the record of another one started in the folder since', async () => {
  live = await serveInterface(root);
  write('dist/interface/live.json', JSON.stringify({ port: 4321 }));
  await live.close();
  live = null;
  expect(livePort(root)).toBe(4321);
}, 60_000);

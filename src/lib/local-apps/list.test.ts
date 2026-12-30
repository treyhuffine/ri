/** The list against real programs on this computer, each serving something else. */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createExecution, createWorkspace } from '@/lib/db/queries';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { isSigningIn, listLocalApps, runsFor, type LocalApp } from './list';
import { titleOf } from './page';
import { argumentsOf, isListening } from './ports';

const system = vi.hoisted(() => ({ silent: false }));
vi.mock('./ports', async original => {
  const real = await original<typeof import('./ports')>();
  return { ...real, argumentsOf: async (pids: number[]) => (system.silent ? new Map() : real.argumentsOf(pids)) };
});

let home: TestHome;
let folder: string;
const programs = new Map<number, ChildProcess>();
beforeAll(async () => {
  home = await createTestHome();
  // As the system tells it, which on a Mac isn't where a temporary folder says it is.
  folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-local-apps-')));
});
afterAll(async () => {
  for (const program of programs.values()) program.kill('SIGKILL');
  fs.rmSync(folder, { recursive: true, force: true });
  await home?.cleanup();
});

/** One a program would choose: free, and under those the system hands out anywhere. */
async function freePort(): Promise<number> {
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 10_000);
    const free = await new Promise<boolean>(resolve => { const server = net.createServer().once('error', () => resolve(false)).listen(port, '127.0.0.1', () => server.close(() => resolve(true))); });
    if (free) return port;
  }
}

async function run(where: string, answer: string, port?: number, args: string[] = []): Promise<number> {
  const cwd = path.join(folder, where);
  fs.mkdirSync(cwd, { recursive: true });
  const at = port ?? await freePort();
  const program = spawn(process.execPath, ['-e', `const s=require('http').createServer((q,r)=>{${answer}}).listen(${at},'127.0.0.1',()=>console.log(s.address().port))`, ...args], { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
  const said = await new Promise<number>(resolve => program.stdout!.once('data', port => resolve(Number(port))));
  programs.set(said, program);
  return said;
}
const html = (title: string) => `r.setHeader('content-type','text/html; charset=utf-8');r.end('<!doctype html><title>${title}</title>')`;

it('lists what serves a page, by its title and whose it is, and nothing else', async () => {
  const agent = createWorkspace({ name: 'Shop', cwd: path.join(folder, 'shop'), isGit: false });
  createExecution({ workspaceId: agent.id, label: 'Fix the checkout', worktreePath: path.join(folder, 'shop-worktrees', 'checkout') });
  createExecution({ workspaceId: agent.id, label: 'Long gone', status: 'archived', worktreePath: path.join(folder, 'shop-worktrees', 'old') });
  const [chat, own, untitled, old, moved, away, broken, api, missing, random] = await Promise.all([
    run('shop-worktrees/checkout/apps/web', html('Checkout &amp; pay')),
    run('shop', html('Shop')),
    run('garden', `r.setHeader('content-type','text/html');r.end('<p>Hello')`),
    run('shop-worktrees/old', html('Old')),
    run('moved', `if(q.url==='/'){r.writeHead(307,{location:'/home'});r.end()}else{${html('Moved')}}`),
    run('sign-in', `r.writeHead(302,{location:'https://accounts.example/login'});r.end()`),
    run('broken', `r.statusCode=500;${html('Build failed')}`),
    run('api', `r.setHeader('content-type','application/json');r.end('{}')`),
    run('missing', `r.statusCode=404;${html('Error')}`),
    run('random', html('A test run'), 0),
  ]);
  const ours = new Set([chat, own, untitled, old, moved, away, broken, api, missing, random]);
  let apps: LocalApp[] = [];
  // Whatever is slow to answer is there the next time.
  await expect.poll(async () => { apps = (await listLocalApps()).apps.filter(({ port }) => ours.has(port)); return apps.length; }, { timeout: 20_000, interval: 500 }).toBe(7);
  const row = (port: number, name: string, runBy: string | null = null) => ({ url: `http://localhost:${port}/`, port, name, runBy });
  expect([...apps].sort((a, b) => a.name.localeCompare(b.name))).toEqual([
    row(broken, 'Build failed'), row(chat, 'Checkout & pay', 'Fix the checkout'), row(untitled, 'garden'), row(moved, 'Moved'), row(old, 'Old'), row(own, 'Shop', 'Shop'), row(away, 'sign-in'),
  ]);
  // One that stopped goes.
  programs.get(own)!.kill('SIGKILL');
  await expect.poll(async () => (await listLocalApps()).apps.some(({ port }) => port === own), { timeout: 20_000, interval: 500 }).toBe(false);
}, 60_000);

it('leaves a tool that waits for a sign-in alone, since the first thing it hears is its answer', async () => {
  // Like `gcloud auth login`: one answer, and it's gone.
  const [tool, app] = await Promise.all([run('tool', `${html('Signed in')};s.close()`, undefined, ['auth', 'login']), run('beside', html('Beside'))]);
  // While the computer doesn't say what either is, neither hears anything.
  system.silent = true;
  try {
    await new Promise(resolve => setTimeout(resolve, 2_100));
    expect((await listLocalApps()).apps.some(({ port }) => port === app)).toBe(false);
  } finally { system.silent = false; }
  expect(await isListening(tool)).toBe(true);
  await expect.poll(async () => (await listLocalApps()).apps.some(({ port }) => port === app), { timeout: 20_000, interval: 500 }).toBe(true);
  expect((await argumentsOf([programs.get(tool)!.pid!])).get(programs.get(tool)!.pid!)?.slice(-2)).toEqual(['auth', 'login']);
  expect([await isListening(tool), (await listLocalApps()).apps.some(({ port }) => port === tool)]).toEqual([true, false]);
  expect(await (await fetch(`http://127.0.0.1:${tool}/?code=1`)).text()).toContain('Signed in');
  expect([['node', '/usr/local/bin/firebase', 'login'], ['firebase', 'login:ci'], ['node', '/code/login/node_modules/.bin/next', 'dev'], ['python3', '-m', 'http.server']].map(isSigningIn)).toEqual([true, true, false, false]);
}, 60_000);

it('finds what a link names, whatever it has at its front page and whatever port it was given', async () => {
  const [missing, random] = await Promise.all([run('nothing-at-root', `r.statusCode=404;r.end()`), run('handed-out', html('A report'), 0)]);
  expect(await Promise.all([missing, random].map(isListening))).toEqual([true, true]);
  programs.get(missing)!.kill('SIGKILL');
  await expect.poll(() => isListening(missing), { timeout: 10_000 }).toBe(false);
}, 60_000);

it('gives an app to the nearest folder', () => {
  const places = [{ folder: '/code/shop', name: 'Shop' }, { folder: '/code/shop/worktrees/pay', name: 'Fix the checkout' }, { folder: '/', name: 'Everything' }];
  expect(['/code/shop/worktrees/pay/web', '/code/shop', '/code/shopping', null].map(folder => runsFor(folder, places))).toEqual(['Fix the checkout', 'Shop', 'Everything', null]);
});

it('reads a title as a person sees it', () => {
  expect(titleOf('<head><title data-x="1">\n  Tom &amp; Jerry&#39;s &#x2014; shop\n</title>')).toBe("Tom & Jerry's — shop");
  expect([titleOf('<title></title>'), titleOf('<p>Hi'), titleOf('<title>&#99999999;&nope;</title>')]).toEqual([null, null, '&nope;']);
});

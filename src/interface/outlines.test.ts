import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import { OUTLINES, outlineFor } from './outlines';
import { routeFor } from './routes';

/** What the build draws for each, as the words someone sees. */
let words: Record<string, string>;
let failed: string[];

beforeAll(async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-outlines-'));
  // In Node by itself, as the build runs it. The test runner would load the drawn code its own way.
  const draw = `const { drawOutlines } = await import('./scripts/build-interface.mjs');
    const { drawn, failed } = await drawOutlines(process.cwd(), ${JSON.stringify(path.join(folder, 'code'))});
    process.stdout.write(JSON.stringify({ drawn, failed }), () => process.exit());`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', draw], { env: { ...process.env, NODE_ENV: 'production' }, maxBuffer: 64 * 1024 * 1024 });
  fs.rmSync(folder, { recursive: true, force: true });
  const outlines = JSON.parse(stdout) as { drawn: Record<string, string>; failed: string[] };
  failed = outlines.failed;
  words = Object.fromEntries(Object.entries(outlines.drawn).map(([name, html]) => [name, html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')]));
}, 120_000);

describe('the outlines a build draws', () => {
  it('are all of them, as today’s components draw them', () => {
    expect(failed).toEqual([]);
    expect(Object.keys(words)).toEqual(Object.keys(OUTLINES));
  });

  it.each([
    ['home', ['New chat', 'Search chats', 'Notes &amp; tasks', 'Deck', 'Opening chat']],
    ['documents', ['Close notes', 'New chat', 'New note']],
    ['note', ['New chat', 'Loading']],
    ['agent', ['Close agent', 'New chat', 'Opening agent']],
    ['execution', ['Close chat', 'Agents']],
    ['apps', ['Your library', 'Discover']],
    ['results', ['Results', 'Loading results']],
    ['triggers', ['Schedules and Triggers']],
    ['pair', ['Device pairing']],
  ])('%s has the page’s own labels', (name, labels) => {
    for (const label of labels) expect(words[name], label).toContain(label);
  });

  it('say nothing from the day of the build', () => {
    for (const [name, text] of Object.entries(words)) expect(text, name).not.toMatch(/\b20\d\d\b|\b\d{1,2}:\d\d\b/);
  });
});

describe('outlineFor', () => {
  const at = (address: string, known = true) => {
    const url = new URL(address, 'http://ri');
    const route = routeFor(url.pathname, false);
    return route && 'page' in route ? outlineFor(route.page, url, known) : null;
  };

  it('is the outline drawn from an address, at that address', () => {
    for (const [name, address] of Object.entries(OUTLINES)) expect(at(address, name !== 'loading'), address).toBe(name);
  });

  it.each([
    ['/?settings=general', 'home'],
    ['/?agent=a-1&tab=files&chat=c-1', 'agent'],
    ['/task/t-1', 'task'],
    ['/apps/new', 'apps'],
    ['/apps/~connected/mail/inbox', 'app'],
  ])('%s opens as %s', (address, name) => { expect(at(address)).toBe(name); });

  it('waits to hear who is looking, where the page does', () => {
    for (const address of ['/?agent=a-1', '/apps', '/results', '/results/r-1']) expect(at(address, false), address).toBe('loading');
    expect(at('/pair', false)).toBe('pair');
    expect(at('/runs', false)).toBe('runs');
  });
});

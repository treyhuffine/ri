/**
 * `ri pair` and `ri connect` with a link that works once: what gets printed,
 * and that connecting never uses a link up on something it then refuses.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { pairingLink } from '@/lib/devices/pairing-link';

const answer = vi.hoisted(() => ({ value: false }));
vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clack/prompts')>()),
  confirm: vi.fn(async () => answer.value),
}));

let home: TestHome;
beforeEach(async () => {
  process.env.RI_MIRROR_DISABLED = '1';
  home = await createTestHome({ prefix: 'ri-cli-pairing-' });
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
});
afterEach(async () => {
  vi.restoreAllMocks();
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
  await home.cleanup();
  delete process.env.RI_MIRROR_DISABLED;
});

async function pair(opts: { name: string; type?: string }): Promise<string> {
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')); });
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
  try {
    await (await import('./pair')).pairCommand({ local: true, ...opts });
  } finally { vi.unstubAllGlobals(); }
  return lines.join('\n');
}

describe('ri pair', () => {
  it('prints a link that works once, and adds the device only when it is used', async () => {
    const q = await import('@/lib/db/queries');
    const printed = await pair({ name: 'Test phone', type: 'phone' });
    expect(printed).toContain('It works once, until');
    expect(printed).not.toMatch(/#token=|ri_live_/);
    const code = printed.match(/\/pair#pair=(rg_[\w-]+)/)![1]!;
    expect(q.listDevices().some((d) => d.name === 'Test phone')).toBe(false);
    expect(q.redeemPairGrant(code).device).toMatchObject({ name: 'Test phone', kind: 'phone' });
    expect(() => q.redeemPairGrant(code)).toThrow('already used');
  });

  it("prints a script's key, with no link", async () => {
    const q = await import('@/lib/db/queries');
    const printed = await pair({ name: 'Test Shortcut', type: 'service' });
    expect(printed).toContain('Key for "Test Shortcut"');
    expect(printed).not.toContain('#pair=');
    const printedKey = printed.match(/\bri_[a-z]+_\w+/)![0];
    const script = q.listDevices().find((d) => d.name === 'Test Shortcut')!;
    expect(script.kind).toBe('service');
    const keys = q.listApiKeys().filter((k) => k.deviceId === script.id);
    expect(keys).toHaveLength(1);
    expect(printedKey.endsWith(keys[0]!.suffix)).toBe(true);
  });
});

describe('ri connect', () => {
  let server: http.Server;
  let url: string;
  let asked: string[];
  let tty: PropertyDescriptor | undefined;
  beforeEach(async () => {
    asked = [];
    server = http.createServer((req, res) => {
      asked.push(req.url!);
      const preview = req.url === '/api/devices/pair/preview';
      const body = preview
        ? { home: { id: 'home-elsewhere', kind: 'personal', name: 'Other Ri', host: { id: 'c', name: 'Mac Mini', platform: 'darwin' } }, device: { id: null, name: 'Laptop', kind: 'computer' }, activeDeviceIds: ['c'] }
        : { token: 'ri_live_own', device: { id: 'laptop', name: 'Laptop', kind: 'computer' }, ok: true, result: { device: { id: 'laptop' } } };
      res.writeHead(req.url === '/api/devices/pair' ? 201 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    (await import('@/lib/db')).resetDb();
  });
  afterEach(async () => {
    if (tty) Object.defineProperty(process.stdin, 'isTTY', tty);
    else Reflect.deleteProperty(process.stdin, 'isTTY');
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('leaves the link unused when the answer is No, and uses it once when it is Yes', async () => {
    const { runConnect } = await import('./connect');
    const link = pairingLink(url, 'rg_once');
    answer.value = false;
    expect(await runConnect(link, { open: false })).toBe(false);
    expect(asked).toEqual(['/api/devices/pair/preview']);
    expect(fs.existsSync(home.dbPath)).toBe(true);

    answer.value = true;
    expect(await runConnect(link, { open: false })).toBe(true);
    expect(asked.filter((route) => route === '/api/devices/pair')).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(home.configDir, 'connection.json'), 'utf8'))).toMatchObject({ homeId: 'home-elsewhere', credential: 'ri_live_own' });
  });
});

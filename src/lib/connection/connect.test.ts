import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readConnection } from './config';
import { assertSecureAddress, changeHomeAddress, ConnectError, connectToHome, parsePairingLink } from './connect';

describe('parsePairingLink', () => {
  it('reads the address and key from the link a pairing QR opens', () => {
    expect(parsePairingLink('https://ri-trey.beamd.run/#token=ri_live_abc')).toEqual({
      homeUrl: 'https://ri-trey.beamd.run',
      token: 'ri_live_abc',
    });
    expect(parsePairingLink('  http://127.0.0.1:42251/#token=k  ')).toEqual({ homeUrl: 'http://127.0.0.1:42251', token: 'k' });
  });

  it('reads the one-time code from a pairing link', () => {
    expect(parsePairingLink('https://ri.example/pair#pair=rg_once')).toEqual({ homeUrl: 'https://ri.example', code: 'rg_once' });
  });

  it('explains a link without a code, or text that is not a link', () => {
    expect(() => parsePairingLink('https://ri.example/')).toThrow(/no pairing code/);
    expect(() => parsePairingLink('ri_live_abc')).toThrow(/isn't a link/);
  });
});

describe('assertSecureAddress', () => {
  it('accepts HTTPS anywhere and HTTP only on this device', () => {
    expect(() => assertSecureAddress('https://ri.example.com')).not.toThrow();
    expect(() => assertSecureAddress('http://127.0.0.1:4224')).not.toThrow();
    expect(() => assertSecureAddress('http://localhost:4224')).not.toThrow();
    expect(() => assertSecureAddress('http://192.168.1.20:4224')).toThrow(ConnectError);
    expect(() => assertSecureAddress('http://192.168.1.20:4224', { allowInsecureHttp: true })).not.toThrow();
  });
});

describe('connectToHome', () => {
  let handler: (req: http.IncomingMessage, res: http.ServerResponse) => void;
  let server: http.Server;
  let url: string;
  let configDir: string;
  const saved = process.env.RI_CONFIG_DIR;

  beforeAll(async () => {
    server = http.createServer((req, res) => handler(req, res));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });
  beforeEach(() => {
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-connect-'));
    process.env.RI_CONFIG_DIR = configDir;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.RI_CONFIG_DIR;
    else process.env.RI_CONFIG_DIR = saved;
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  const reply = (status: number, body: unknown) => (_req: http.IncomingMessage, res: http.ServerResponse) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  it("saves the home's id, name and device once the home accepts the key", async () => {
    let auth: string | undefined;
    handler = (req, res) => {
      auth = req.headers.authorization;
      reply(200, { id: 'home-1', kind: 'personal', name: 'My Ri', host: { id: 'c', name: 'Mac Mini', platform: 'darwin' } })(req, res);
    };
    const { home } = await connectToHome({ homeUrl: url, token: 'ri_live_k' });
    expect(auth).toBe('Bearer ri_live_k');
    expect(home.name).toBe('My Ri');
    expect(readConnection()).toMatchObject({ homeId: 'home-1', homeName: 'My Ri', homeHostName: 'Mac Mini', homeUrl: url, credential: 'ri_live_k' });
  });

  it('saves nothing when the key is refused, the home is too old, or it is not a home', async () => {
    handler = reply(401, { error: 'unauthorized' });
    await expect(connectToHome({ homeUrl: url, token: 'bad' })).rejects.toThrow(/didn't accept that pairing key/);
    handler = reply(404, {});
    await expect(connectToHome({ homeUrl: url, token: 'k' })).rejects.toThrow(/older version of Ri/);
    handler = reply(200, { hello: 'world' });
    await expect(connectToHome({ homeUrl: url, token: 'k' })).rejects.toThrow(/didn't answer like a Ri\./);
    expect(readConnection()).toBeNull();
  });

  it('checks a one-time link before using it, then keeps the key it was exchanged for', async () => {
    const calls: Array<{ url?: string; auth?: string; body: unknown }> = [];
    const home = { id: 'home-1', kind: 'personal', name: 'My Ri', host: { id: 'c', name: 'Mac Mini', platform: 'darwin' } };
    handler = (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk)).on('end', () => {
        calls.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString()) });
        if (req.url === '/api/devices/pair/preview') return reply(200, { home, device: { id: null, name: 'Laptop', kind: 'computer' }, activeDeviceIds: ['c'] })(req, res);
        return reply(201, { token: 'ri_live_own', device: { id: 'laptop', name: 'Laptop', kind: 'computer' } })(req, res);
      });
    };
    await connectToHome({ homeUrl: url, code: 'rg_once' });
    // Before this device has a key it sends none, and the code goes only where it's taken.
    expect(calls).toEqual([
      { url: '/api/devices/pair/preview', auth: undefined, body: { code: 'rg_once' } },
      { url: '/api/devices/pair', auth: undefined, body: { code: 'rg_once' } },
    ]);
    expect(readConnection()).toMatchObject({ homeId: 'home-1', credential: 'ri_live_own', fingerprint: null });
    // Which key the Home's sign-ins are locked with stays here.
    await connectToHome({ homeUrl: url, code: 'rg_once', fingerprint: 'AbCdEfGhIjKlMnOpQrStU_' });
    expect(calls.slice(2)).toEqual(calls.slice(0, 2));
    expect(readConnection()).toMatchObject({ fingerprint: 'AbCdEfGhIjKlMnOpQrStU_' });
  });

  it('says why a one-time link was refused, in its own words, and saves nothing', async () => {
    const refused: Array<[number, unknown, RegExp]> = [
      [410, { error: 'used', message: 'rg_once' }, /already used. Each link works once/],
      [410, { error: 'expired' }, /has expired/],
      [400, { error: 'invalid' }, /isn't valid/],
      [401, { error: 'unauthorized' }, /didn't accept that pairing link/],
      [500, { error: 'rg_once' }, /answered with HTTP 500/],
      [200, { hello: 'world' }, /didn't answer like a Ri\./],
    ];
    for (const [status, body, message] of refused) {
      handler = reply(status, body);
      const error = await connectToHome({ homeUrl: url, code: 'rg_once' }).catch((err: Error) => err);
      expect(error).toBeInstanceOf(ConnectError);
      expect((error as Error).message).toMatch(message);
      expect((error as Error).message).not.toContain('rg_once');
    }
    expect(readConnection()).toBeNull();
  });

  it('follows the home to a new address, keeping its key and identity, only when it is the same home', async () => {
    const current = { version: 1, homeId: 'home-1', homeName: 'My Ri', homeUrl: 'https://old.example', homeHostName: 'MacBook', credential: 'ri_live_k', connectedAt: 'then', deviceId: 'me' };
    let auth: string | undefined;
    handler = (req, res) => {
      auth = req.headers.authorization;
      reply(200, { id: 'home-1', kind: 'personal', name: 'My Ri', host: { id: 'c', name: 'Mac Mini', platform: 'darwin' } })(req, res);
    };
    const moved = await changeHomeAddress(current, `${url}/some/page`);
    expect(auth).toBe('Bearer ri_live_k');
    expect(moved).toMatchObject({ homeUrl: url, homeId: 'home-1', credential: 'ri_live_k', deviceId: 'me', homeHostName: 'Mac Mini', connectedAt: 'then' });
    expect(readConnection()).toMatchObject({ homeUrl: url, deviceId: 'me' });

    handler = reply(200, { id: 'home-2', kind: 'personal', name: 'Other Ri', host: { id: 'd', name: 'Else', platform: 'darwin' } });
    await expect(changeHomeAddress(moved, url)).rejects.toThrow(
      'is a different Ri (Other Ri), not My Ri. Nothing was changed.',
    );
    handler = reply(401, { error: 'unauthorized' });
    await expect(changeHomeAddress(moved, url)).rejects.toThrow(/didn't accept this device's key/);
    await expect(changeHomeAddress(moved, 'not a url')).rejects.toThrow(/isn't an address/);
    expect(readConnection()).toMatchObject({ homeUrl: url, homeId: 'home-1' });
  });

  it('refuses a plain HTTP address that is not this device before sending the key', async () => {
    let called = false;
    handler = (req, res) => {
      called = true;
      reply(200, {})(req, res);
    };
    await expect(connectToHome({ homeUrl: 'http://10.0.0.5:4224', token: 'k' })).rejects.toThrow(/isn't HTTPS/);
    await expect(connectToHome({ homeUrl: 'http://10.0.0.5:4224', code: 'rg_once' })).rejects.toThrow(/isn't HTTPS/);
    expect(called).toBe(false);
  });
});

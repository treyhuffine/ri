import { beforeAll, expect, it } from 'vitest';
import https from 'node:https';
import type { RequestListener } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { generateCaPair, generateLeafPair } from '../src/lib/config/tls-x509';
import { waitForAcceptance, waitForHttpsReady } from './acceptance-readiness';

let ca: Awaited<ReturnType<typeof generateCaPair>>;
let otherCa: Awaited<ReturnType<typeof generateCaPair>>;
let leaf: Awaited<ReturnType<typeof generateLeafPair>>;
beforeAll(async () => {
  ca = await generateCaPair({ years: 1, clockSkewMs: 60_000 });
  otherCa = await generateCaPair({ years: 1, clockSkewMs: 60_000 });
  leaf = await generateLeafPair({ caCertPem: ca.certPem, caKeyPem: ca.keyPem,
    sans: [{ type: 'ip', value: '127.0.0.1' }], days: 1, clockSkewMs: 60_000 });
}, 30_000);

async function withServer(handler: RequestListener, run: (origin: string) => Promise<void>) {
  const server = https.createServer({ key: leaf.keyPem, cert: leaf.certPem }, handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try { await run(origin); }
  finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}

it('waits for a cold HTTPS response before timing later requests', async () => {
  let requests = 0;
  await withServer((_request, response) => {
    requests++;
    if (requests === 1) {
      const timer = setTimeout(() => response.end('{}'), 3_000);
      response.once('close', () => clearTimeout(timer));
    } else response.end('{}');
  }, async origin => {
    const ready = await waitForHttpsReady({ origin, ca: ca.certPem, requestMs: 1_500, timeoutMs: 10_000, pollMs: 10 });
    expect(ready.attempts).toBeGreaterThanOrEqual(2);
    expect(ready.elapsedMs).toBeGreaterThanOrEqual(1_500);
    const warm = await waitForHttpsReady({ origin, ca: ca.certPem });
    expect(warm.attempts).toBe(1);
  });
}, 15_000);

it('accepts startup 503 only until a verified health response is available', async () => {
  let requests = 0;
  const tokens: (string | undefined)[] = [];
  await withServer((request, response) => {
    tokens.push(request.headers.authorization);
    response.writeHead(++requests === 1 ? 503 : 200).end('{}');
  }, async origin => {
    const ready = await waitForHttpsReady({ origin, ca: ca.certPem, token: 'fixture-owner', pollMs: 10 });
    expect(ready.attempts).toBe(2);
    expect(tokens).toEqual(['Bearer fixture-owner', 'Bearer fixture-owner']);
  });
});

it('fails an authentication error instead of treating it as startup', async () => {
  await withServer((_request, response) => response.writeHead(401).end('{}'), async origin => {
    await expect(waitForHttpsReady({ origin, ca: ca.certPem })).rejects.toMatchObject({ statusCode: 401 });
  });
});

it('keeps certificate validation strict', async () => {
  await withServer((_request, response) => response.end('{}'), async origin => {
    await expect(waitForHttpsReady({ origin, ca: otherCa.certPem })).rejects.toMatchObject({ code: expect.stringMatching(/CERT|VERIFY/) });
  });
});

it('bounds startup when a local endpoint never responds', async () => {
  await withServer(() => { /* Deliberately leave the fixture request unanswered. */ }, async origin => {
    await expect(waitForHttpsReady({ origin, ca: ca.certPem, requestMs: 100, timeoutMs: 350, pollMs: 10 })).rejects.toMatchObject({ code: 'ETIMEDOUT' });
  });
});

it('continues read-only status polling after a short controller timeout', async () => {
  let observations = 0;
  const result = await waitForAcceptance(async () => {
    if (++observations === 1) throw Object.assign(new Error('Service control request timed out'), { code: 'ETIMEDOUT' });
    return { phase: 'ready' };
  }, value => value.phase === 'ready', 'verified download', { timeoutMs: 1_000, pollMs: 1 });
  expect(result).toEqual({ phase: 'ready' });
  expect(observations).toBe(2);
});

it('fails permanent observation errors without retrying them', async () => {
  let observations = 0;
  await expect(waitForAcceptance(async () => {
    observations++;
    throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
  }, () => false, 'verified download', { timeoutMs: 1_000, pollMs: 1 })).rejects.toMatchObject({ code: 'EACCES' });
  expect(observations).toBe(1);
});

it('keeps the overall operation budget when every status poll times out', async () => {
  await expect(waitForAcceptance(async () => {
    throw Object.assign(new Error('Service control request timed out'), { code: 'ETIMEDOUT' });
  }, () => false, 'verified download', { timeoutMs: 40, pollMs: 5 })).rejects.toThrow(/Timed out.*verified download.*ETIMEDOUT/);
});

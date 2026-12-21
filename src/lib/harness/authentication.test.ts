import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getProvider, clearBinaryCache } from '@agentex/agent';
import { readHarnessAuthentication, clearHarnessAuthenticationCache } from './authentication';
import { HARNESS_REGISTRY, type HarnessId } from './registry';
import { resolveHarnessAuth } from './runtime';
import { POST } from '@/lib/server/operations/harness/auth';

const fixture = vi.hoisted(() => ({ relevant: new Set<string>(), cursorKey: null as string | null }));
vi.mock('@/lib/db/harness-auth', () => ({ harnessHasDependentWork: (h: string) => fixture.relevant.has(h) }));
vi.mock('./credentials', () => ({
  openCursorApiKey: async () => fixture.cursorKey,
  setCursorApiKey: async (key: string) => { fixture.cursorKey = key; return { configured: true }; },
  clearCursorApiKey: () => { fixture.cursorKey = null; return { configured: false }; },
  cursorCredentialStatus: () => ({ configured: Boolean(fixture.cursorKey) }),
}));
vi.mock('./model-discovery', () => ({ clearHarnessModelCache: vi.fn() }));
vi.mock('@/lib/executor/adapter', () => ({ recycleHarnessSessions: vi.fn(async () => {}) }));
vi.mock('@/lib/home/settings-authority', () => ({ homeSettingsAdmission: () => null }));
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-auth-evidence-'));
  vi.stubEnv('RI_ROOT', root);
  vi.stubEnv('CODEX_HOME', path.join(root, 'codex-home'));
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BEDROCK_BASE_URL', 'AWS_ACCESS_KEY_ID', 'AWS_REGION', 'CURSOR_API_KEY', 'GEMINI_API_KEY', 'OPENAI_API_KEY']) vi.stubEnv(key, undefined);
  fixture.relevant.clear(); fixture.cursorKey = null;
  clearHarnessAuthenticationCache(); clearBinaryCache();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); fs.rmSync(root, { recursive: true, force: true }); });

function cli(harness: HarnessId, output: string, exit = 0) {
  const control = path.join(root, `${harness}.json`), calls = path.join(root, `${harness}.calls`), binary = path.join(root, harness);
  const set = (output: string, exit = 0, gate?: string) => fs.writeFileSync(control, JSON.stringify({ output, exit, gate }));
  set(output, exit);
  fs.writeFileSync(binary, `#!${process.execPath}\nconst fs=require('node:fs');const c=JSON.parse(fs.readFileSync(${JSON.stringify(control)},'utf8'));fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(process.argv.slice(2))+'\\n');async function main(){while(c.gate&&!fs.existsSync(c.gate))await new Promise(r=>setTimeout(r,10));if(process.argv.includes('--version'))console.log('1.0.0');else console.log(c.output);process.exitCode=c.exit;}main();`);
  fs.chmodSync(binary, 0o755); vi.stubEnv(HARNESS_REGISTRY[harness].commandEnv, binary);
  return { set, count: () => fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').length : 0,
    args: () => fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map(s => JSON.parse(s)) : [] };
}
const claude = (loggedIn: boolean, authMethod = 'claude.ai') => JSON.stringify({ loggedIn, authMethod, subscriptionType: loggedIn ? 'max' : undefined });

describe('native evidence before response flags are computed', () => {
  it.each(['invalid json', '{}', JSON.stringify({ authMethod: 'api_key' })])('keeps unreadable or incomplete Claude status unknown (%s)', async output => {
    const fake = cli('claude', output);
    expect(await readHarnessAuthentication('claude')).toMatchObject({ authState: 'unknown', needsSignIn: false });
    fake.set(claude(true));
    const connected = await readHarnessAuthentication('claude', { fresh: true });
    expect(connected).toMatchObject({ authState: 'connected' });
    fake.set(output);
    expect(await readHarnessAuthentication('claude', { fresh: true })).toMatchObject({ authState: 'unknown', needsSignIn: false,
      lastKnown: { state: 'connected', checkedAt: connected.checkedAt } });
  });
  it.each(['cursor', 'antigravity'] as const)('does not turn an offline %s exit into a logout, cold or after success', async harness => {
    const fake = cli(harness, 'Network is offline', 1);
    expect(await readHarnessAuthentication(harness)).toMatchObject({ authState: 'unknown', needsSignIn: false });
    fake.set(harness === 'cursor' ? 'Logged in as test@example.invalid' : 'gemini-test    Gemini Test');
    expect(await readHarnessAuthentication(harness, { fresh: true })).toMatchObject({ authState: 'connected' });
    fake.set('Network is offline', 1);
    expect(await readHarnessAuthentication(harness, { fresh: true })).toMatchObject({ authState: 'unknown', needsSignIn: false, lastKnown: { state: 'connected' } });
  });
  it.each(['claude', 'codex', 'cursor', 'antigravity'] as const)('requires an explicit signed-out response for %s', async harness => {
    fixture.relevant.add(harness);
    cli(harness, harness === 'claude' ? claude(false) : harness === 'codex' ? 'Not logged in' : harness === 'cursor' ? 'Not logged in' : 'Please sign in', 1);
    expect(await readHarnessAuthentication(harness)).toMatchObject({ authState: 'disconnected', needsSignIn: true, binary: { installed: true } });
  });
  it.each([['claude.ai', 'hasSubscription'], ['api_key', 'hasApiKey'], ['bedrock', 'hasBedrock']] as const)('honors Claude active %s without environment hints', async (method, flag) => {
    cli('claude', claude(true, method));
    expect(await readHarnessAuthentication('claude')).toMatchObject({ authState: 'connected', needsSignIn: false, [flag]: true });
  });
  it('honors a CLI-managed Codex key without mistaking its auth file for a subscription', async () => {
    fs.mkdirSync(path.join(root, 'codex-home'));
    fs.writeFileSync(path.join(root, 'codex-home/auth.json'), JSON.stringify({ OPENAI_API_KEY: 'fake-key' }));
    const fake = cli('codex', 'status unavailable', 1);
    expect(await readHarnessAuthentication('codex')).toMatchObject({ authState: 'unknown', hasApiKey: false, hasSubscription: false });
    // Keep the key file in place while the CLI hangs. Advance only the process timeout.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fake.set('Logged in using ChatGPT', 0, path.join(root, 'never-ready'));
    const pending = readHarnessAuthentication('codex', { fresh: true });
    await vi.waitFor(() => expect(fake.count()).toBe(2), { timeout: 5000 });
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(pending).resolves.toMatchObject({ authState: 'unknown', hasApiKey: false, hasSubscription: false });
    vi.useRealTimers();
    fake.set('new status wording');
    expect(await readHarnessAuthentication('codex', { fresh: true })).toMatchObject({ authState: 'unknown', hasSubscription: false });
    fake.set('Logged in using an API key');
    expect(await readHarnessAuthentication('codex', { fresh: true })).toMatchObject({ authState: 'connected', hasApiKey: true, hasSubscription: false });
    fake.set('Logged in using ChatGPT');
    expect(await readHarnessAuthentication('codex', { fresh: true })).toMatchObject({ authState: 'connected', hasApiKey: false, hasSubscription: true });
  });
  it.each([
    ['cursor', 'Not authenticated'], ['antigravity', 'Not logged in'], ['codex', 'Not logged in using ChatGPT'],
    ['codex', 'Not signed in with ChatGPT'],
  ] as const)('recognizes a negative %s status (%s) before positive wording at either exit code', async (harness, message) => {
    fixture.relevant.add(harness);
    const fake = cli(harness, message);
    for (const code of [0, 1]) {
      fake.set(message, code);
      expect(await readHarnessAuthentication(harness, { fresh: true })).toMatchObject({
        authState: 'disconnected', needsSignIn: true, hasSubscription: false,
      });
    }
  });
  it.each(['', 'Unable to load available models'])('does not treat an inconclusive model listing as a subscription (%s)', async output => {
    cli('antigravity', output);
    expect(await readHarnessAuthentication('antigravity')).toMatchObject({ authState: 'unknown', hasSubscription: false });
  });
  it('honors a stored Cursor key even when its network check is unavailable', async () => {
    fixture.cursorKey = 'fake-cursor-key'; cli('cursor', 'Network is offline', 1);
    expect(await readHarnessAuthentication('cursor')).toMatchObject({ authState: 'connected', hasApiKey: true, apiKeyVar: 'CURSOR_API_KEY' });
  });
  it('keeps failed OpenCode startup unknown and cached, then accepts a connected upstream', async () => {
    cli('opencode', '');
    const list = vi.spyOn(getProvider('opencode').upstreamProviders!, 'list').mockRejectedValue(new Error('server failed'));
    expect(await readHarnessAuthentication('opencode')).toMatchObject({ authState: 'unknown', needsSignIn: false });
    await readHarnessAuthentication('opencode');
    expect(list).toHaveBeenCalledTimes(1);
    list.mockResolvedValue([{ connected: true }] as never);
    expect(await readHarnessAuthentication('opencode', { fresh: true })).toMatchObject({ authState: 'connected', hasConfiguredUpstream: true });
    list.mockRejectedValue(new Error('server failed'));
    expect(await readHarnessAuthentication('opencode', { fresh: true })).toMatchObject({ authState: 'unknown', lastKnown: { state: 'connected' }, needsSignIn: false });
  });
});

describe('sharing, ordering and relevant warnings', () => {
  it('makes saved and removed Cursor keys visible without waiting for the old auth cache', async () => {
    cli('cursor', 'Not logged in', 1);
    expect(await readHarnessAuthentication('cursor')).toMatchObject({ authState: 'disconnected' });
    const { PUT, DELETE } = await import('@/lib/server/operations/harness/cursor/key');
    const request = { headers: new Headers() } as never;
    await PUT({ body: { apiKey: 'fake-cursor-key' } }, request);
    expect(await readHarnessAuthentication('cursor')).toMatchObject({ authState: 'connected', hasApiKey: true });
    await DELETE({ body: {} }, request);
    expect(await readHarnessAuthentication('cursor')).toMatchObject({ authState: 'disconnected', hasApiKey: false });
  });
  it.each(['key', 'oauth'])('refreshes cached OpenCode sign-out after %s recovery', async method => {
    cli('opencode', '');
    const manager = getProvider('opencode').upstreamProviders!;
    const list = vi.spyOn(manager, 'list').mockResolvedValue([]);
    expect(await readHarnessAuthentication('opencode')).toMatchObject({ authState: 'disconnected' });
    list.mockResolvedValue([{ connected: true }] as never);
    const request = { headers: new Headers() } as never;
    if (method === 'key') {
      vi.spyOn(manager, 'setApiKey').mockResolvedValue(undefined);
      const { PUT } = await import('@/lib/server/operations/harness/opencode/providers/[providerId]');
      await PUT({ params: { providerId: 'test-provider' }, body: { apiKey: 'fake-key' } }, request);
    } else {
      vi.spyOn(manager, 'completeOAuth').mockResolvedValue(undefined);
      const { POST } = await import('@/lib/server/operations/harness/opencode/oauth');
      await POST({ body: { action: 'complete', flowId: 'fake-flow' } }, request);
    }
    expect(await readHarnessAuthentication('opencode')).toMatchObject({ authState: 'connected', hasConfiguredUpstream: true });
    expect(list).toHaveBeenCalledTimes(2);
  });
  it('does not resurrect an invalidated negative response after a credential change', async () => {
    const fake = cli('claude', claude(false), 1);
    const gate = path.join(root, 'release-invalidated');
    fake.set(claude(false), 1, gate);
    const old = readHarnessAuthentication('claude');
    await vi.waitFor(() => expect(fake.count()).toBe(1), { timeout: 5000 });
    clearHarnessAuthenticationCache('claude');
    fake.set(claude(true));
    const connected = await readHarnessAuthentication('claude');
    fs.writeFileSync(gate, '');
    expect(await old).toMatchObject({ authState: 'connected', revision: connected.revision });
    expect(await readHarnessAuthentication('claude')).toMatchObject({ revision: connected.revision });
  });
  it.each(['history', 'usage'])('recognizes prior working connections from persisted %s on a cold start', async source => {
    const config = path.join(root, '.config');
    fs.mkdirSync(config);
    const file = source === 'history' ? 'harness-auth-history.json' : 'harness-rate-limits.json';
    const saved = source === 'history' ? ['claude'] : { claude: { observedAt: new Date().toISOString(), buckets: [{ id: 'seven_day', usedPercent: 97 }] } };
    fs.writeFileSync(path.join(config, file), JSON.stringify(saved));
    cli('claude', claude(false), 1);
    expect(await readHarnessAuthentication('claude')).toMatchObject({ authState: 'disconnected', needsSignIn: true });
  });
  it('runs one status command for concurrent cold checks and no commands for warm checks', async () => {
    const fake = cli('claude', claude(true));
    const capability = vi.spyOn(getProvider('claude'), 'probeCapabilities');
    await Promise.all([readHarnessAuthentication('claude'), readHarnessAuthentication('claude')]);
    await readHarnessAuthentication('claude');
    expect(fake.args()).toEqual([['auth', 'status', '--json']]);
    expect(capability).not.toHaveBeenCalled();
    const request = { headers: new Headers() } as never;
    await POST({ body: { harness: 'claude' } }, request);
    expect(fake.count()).toBe(1);
  });
  it.each([false, true])('supersedes a delayed signed-out check with a newer recovery (old fresh: %s)', async fresh => {
    fixture.relevant.add('claude');
    const fake = cli('claude', claude(false), 1);
    const gate = path.join(root, 'release'); fake.set(claude(false), 1, gate);
    const old = readHarnessAuthentication('claude', { fresh });
    await vi.waitFor(() => expect(fake.count()).toBe(1), { timeout: 5000 });
    fake.set(claude(true));
    const connected = await readHarnessAuthentication('claude', { fresh: true });
    fs.writeFileSync(gate, '');
    expect(await old).toMatchObject({ authState: 'connected', revision: connected.revision });
    expect(await readHarnessAuthentication('claude')).toMatchObject({ authState: 'connected', revision: connected.revision });
    expect(fake.count()).toBe(2);
  });
  it('bounds automatic negative-cache bypass but allows explicit recovery immediately', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fake = cli('claude', claude(false), 1);
    await readHarnessAuthentication('claude');
    await readHarnessAuthentication('claude', { recheckDisconnected: true });
    expect(fake.count()).toBe(1);
    vi.setSystemTime(Date.now() + 1500); fake.set(claude(true));
    await Promise.all(Array.from({ length: 8 }, () => readHarnessAuthentication('claude', { recheckDisconnected: true })));
    expect(fake.count()).toBe(2);
    expect(await readHarnessAuthentication('claude')).toMatchObject({ authState: 'connected' });
  });
  it('allows a bounded return check to supersede a probe started before external sign-in', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fake = cli('claude', claude(false), 1);
    await readHarnessAuthentication('claude');
    vi.setSystemTime(Date.now() + 1500);
    const gate = path.join(root, 'external-login');
    fake.set(claude(false), 1, gate);
    const old = readHarnessAuthentication('claude', { recheckDisconnected: true });
    await vi.waitFor(() => expect(fake.count()).toBe(2), { timeout: 5000 });
    vi.setSystemTime(Date.now() + 1500);
    fake.set(claude(true));
    const connected = await readHarnessAuthentication('claude', { recheckDisconnected: true });
    fs.writeFileSync(gate, '');
    expect(await old).toMatchObject({ authState: 'connected', revision: connected.revision });
    expect(fake.count()).toBe(3);
  });
  it('shares device evidence while the Home checks current work on every read', async () => {
    const fake = cli('claude', claude(false), 1);
    const report = await resolveHarnessAuth('claude');
    expect(report.authState).toBe('disconnected');
    expect(report).not.toHaveProperty('needsSignIn');
    expect(await readHarnessAuthentication('claude')).toMatchObject({ revision: report.revision, needsSignIn: false });
    fixture.relevant.add('claude');
    expect(await readHarnessAuthentication('claude')).toMatchObject({ revision: report.revision, needsSignIn: true });
    fixture.relevant.delete('claude');
    expect(await readHarnessAuthentication('claude')).toMatchObject({ revision: report.revision, needsSignIn: false });
    expect(fake.count()).toBe(1);
  });
  it('leaves a never-used installation in Models, but remembers a confirmed connection loss', async () => {
    const fake = cli('claude', claude(false), 1);
    expect(await readHarnessAuthentication('claude')).toMatchObject({ needsSignIn: false });
    fake.set(claude(true)); await readHarnessAuthentication('claude', { fresh: true });
    fake.set(claude(false), 1);
    expect(await readHarnessAuthentication('claude', { fresh: true })).toMatchObject({ needsSignIn: true });
    expect(JSON.parse(fs.readFileSync(path.join(root, '.config/harness-auth-history.json'), 'utf8'))).toContain('claude');
  });
});

// Exercise the installed adapter. A mock of list() cannot catch a partial
// response being mistaken for an empty, successfully read account.
it('requires complete OpenCode v2 evidence to infer a disconnect', async () => {
  cli('opencode', '');
  fs.writeFileSync(path.join(root, 'opencode'), `#!${process.execPath}
const http = require('node:http');
const fs = require('node:fs');
if (!process.argv.includes('serve')) process.exit(0);
const server = http.createServer((req, res) => {
  const { fail, connected } = JSON.parse(fs.readFileSync('mode.json', 'utf8'));
  const route = req.url.split('?')[0];
  const payload = {
    '/api/info': { version: '2.0.0' },
    '/api/provider': [{ id: 'example', integrationID: 'example' }],
    '/api/integration': [{ id: 'example', methods: [{ type: 'oauth' }], connections: [] }],
    '/api/credential': connected ? [{ integrationID: 'example' }] : [],
  };
  const unavailable = fail.includes(route);
  res.writeHead(unavailable ? 503 : 200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(unavailable ? { error: 'unavailable' } : payload[route]));
});
server.listen(0, '127.0.0.1', () => console.log('listening on http://127.0.0.1:' + server.address().port));
setTimeout(() => process.exit(), 15000);`);
  const read = async (connected: boolean, ...fail: string[]) => {
    fs.writeFileSync(path.join(root, 'mode.json'), JSON.stringify({ fail, connected }));
    return readHarnessAuthentication('opencode', { fresh: true, cwd: root });
  };
  expect(await read(true)).toMatchObject({ authState: 'connected', hasConfiguredUpstream: true });
  expect(await read(true, '/api/integration')).toMatchObject({ authState: 'connected' });
  for (const failures of [['/api/credential'], ['/api/integration'], ['/api/credential', '/api/integration']]) {
    expect(await read(false, ...failures)).toMatchObject({ authState: 'unknown', needsSignIn: false, lastKnown: { state: 'connected' } });
  }
  expect(await read(false)).toMatchObject({ authState: 'disconnected', needsSignIn: true });
});

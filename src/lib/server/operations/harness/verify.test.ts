import { getProvider } from '@agentex/agent';
import { afterEach, expect, it, vi } from 'vitest';
import { readHarnessAuthentication, type HarnessAuthentication } from '@/lib/harness/authentication';
import { unwrapOperation } from '@/lib/server/operation';
import { POST } from './verify';

vi.mock('@/lib/harness/authentication', () => ({ readHarnessAuthentication: vi.fn() }));
vi.mock('@/lib/harness/model-discovery', () => ({ getHarnessModelCatalog: async () => [{ id: 'example' }] }));
vi.mock('@/lib/harness/runtime', () => ({ runtimeContextForHarness: async () => ({}) }));
vi.mock('@/lib/db/queries', () => ({ ensureHarnessSettings: () => ({ enabledModels: ['example'] }) }));
vi.mock('@/lib/home/settings-authority', () => ({ homeSettingsAdmission: () => null }));

const key: HarnessAuthentication = {
  providerType: 'codex', binary: { installed: true }, source: 'cli', options: [],
  authState: 'connected', hasApiKey: true, hasSubscription: false, hasBedrock: false,
  hasConfiguredUpstream: false, apiKeyVar: null, checkedAt: new Date().toISOString(), needsSignIn: false, revision: 1,
};
const request = { headers: new Headers(), url: '', nextUrl: new URL('http://test.invalid'), signal: new AbortController().signal };

afterEach(() => { vi.restoreAllMocks(); });

it('checks current credentials before execution and only tests a metered key after consent', async () => {
  const execute = vi.spyOn(getProvider('codex'), 'execute').mockResolvedValue({ status: 'completed' } as never);
  vi.mocked(readHarnessAuthentication).mockResolvedValue(key);
  const verify = async (acceptsApiKeyBilling?: boolean) => unwrapOperation(await POST({ body: { harness: 'codex', acceptsApiKeyBilling } }, request));
  expect(await verify()).toMatchObject({ ok: false, status: 'skipped', authentication: key });
  expect(execute).not.toHaveBeenCalled();
  expect(await verify(true)).toMatchObject({ ok: true, authentication: key });
  expect(execute).toHaveBeenCalledOnce();
  vi.mocked(readHarnessAuthentication).mockResolvedValue({ ...key, authState: 'unknown' });
  expect(await verify(true)).toMatchObject({ ok: false, status: 'skipped' });
  expect(execute).toHaveBeenCalledOnce();
});

it('requires a known method even if the CLI reports a successful login', async () => {
  const execute = vi.spyOn(getProvider('claude'), 'execute').mockResolvedValue({ status: 'completed' } as never);
  vi.mocked(readHarnessAuthentication).mockResolvedValue({ ...key, providerType: 'claude', hasApiKey: false });
  const result = unwrapOperation(await POST({ body: { harness: 'claude', acceptsApiKeyBilling: true } }, request));
  expect(result).toMatchObject({ ok: false, status: 'skipped' });
  expect(execute).not.toHaveBeenCalled();
});

it('tests Codex where Ri works, which is not a git repository on a new computer', async () => {
  const execute = vi.spyOn(getProvider('codex'), 'execute').mockResolvedValue({ status: 'completed' } as never);
  vi.mocked(readHarnessAuthentication).mockResolvedValue({ ...key, hasApiKey: false, hasSubscription: true });
  expect(unwrapOperation(await POST({ body: { harness: 'codex' } }, request))).toMatchObject({ ok: true });
  expect(execute.mock.calls[0]![0].config?.extraArgs).toEqual(['--skip-git-repo-check']);
});

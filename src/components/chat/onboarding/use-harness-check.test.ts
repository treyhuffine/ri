import { QueryClient } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';
import type { HarnessAuthentication } from '@/lib/harness/authentication';
import { runHarnessCheck } from './use-harness-check';

const api = vi.hoisted(() => ({ auth: vi.fn(), verify: vi.fn() }));
vi.mock('@/lib/trpc/client', () => ({
  trpc: { harness: { authGet: { queryKey: ({ body }: { body: { harness: string } }) => ['auth', body.harness] } } },
  trpcClient: { harness: { authPost: { mutate: api.auth }, verifyPost: { mutate: api.verify } } },
}));

const subscription: HarnessAuthentication = {
  providerType: 'codex', binary: { installed: true }, source: 'cli', options: [],
  authState: 'connected', hasApiKey: false, hasSubscription: true, hasBedrock: false,
  hasConfiguredUpstream: false, apiKeyVar: null, checkedAt: new Date().toISOString(), needsSignIn: false, revision: 1,
};
const key = { ...subscription, hasApiKey: true, hasSubscription: false, revision: 2 };

beforeEach(() => {
  vi.resetAllMocks();
  api.auth.mockImplementation(async ({ body }) => body.harness === 'codex' ? subscription : null);
});

it.each([key, { ...subscription, authState: 'unknown' }])('does not send a test request with an unconfirmed subscription', async report => {
  api.auth.mockImplementation(async ({ body }) => body.harness === 'codex' ? report : null);
  expect(await runHarnessCheck(new QueryClient())).toMatchObject({ status: 'attention' });
  expect(api.verify).not.toHaveBeenCalled();
});

it.each([key, { ...subscription, authState: 'unknown', revision: 2 }, undefined])(
  'keeps the billing choice when the final verification cannot confirm a subscription',
  async authentication => {
    api.verify.mockResolvedValue({ ok: true, authentication });
    expect(await runHarnessCheck(new QueryClient())).toMatchObject({ status: 'attention', suggested: 'codex' });
    expect(api.verify).toHaveBeenCalledOnce();
  },
);

it('uses the verified account for automatic setup', async () => {
  const authentication = { ...subscription, revision: 2 };
  api.verify.mockResolvedValue({ ok: true, authentication });
  expect(await runHarnessCheck(new QueryClient())).toEqual({ status: 'ready', harness: 'codex', report: authentication });
});

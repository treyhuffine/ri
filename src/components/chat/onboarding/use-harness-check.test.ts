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

it('goes on to the next signed-in tool when the first one does not answer', async () => {
  const claude = { ...subscription, providerType: 'claude' };
  api.auth.mockImplementation(async ({ body }) => body.harness === 'codex' ? subscription : body.harness === 'claude' ? claude : null);
  api.verify.mockImplementation(async ({ body }) => body.harness === 'codex'
    ? { ok: false, authentication: { ...subscription, revision: 2 }, errorMessage: 'Codex didn’t answer' }
    : { ok: true, authentication: { ...claude, revision: 2 } });
  expect(await runHarnessCheck(new QueryClient())).toMatchObject({ status: 'ready', harness: 'claude' });

  // Neither answers: the first one's problem is the one to look at.
  api.verify.mockImplementation(async ({ body }) => {
    if (body.harness === 'claude') throw new Error('offline');
    return { ok: false, authentication: { ...subscription, revision: 2 }, errorMessage: 'Codex didn’t answer' };
  });
  expect(await runHarnessCheck(new QueryClient())).toMatchObject({
    status: 'attention', suggested: 'codex', problem: 'Codex didn’t answer', reports: { claude: { providerType: 'claude' } },
  });
});

it('never waits for a tool it would have to ask about', async () => {
  api.auth.mockImplementation(({ body }) => body.harness === 'codex' ? Promise.resolve(subscription) : new Promise(() => {}));
  api.verify.mockResolvedValue({ ok: true, authentication: { ...subscription, revision: 2 } });
  expect(await runHarnessCheck(new QueryClient())).toMatchObject({ status: 'ready', harness: 'codex' });
});

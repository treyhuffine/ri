/** Getting one AI tool ready, step by step, with the test playing the tool and its account. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { HarnessSignIn } from '@/components/chat/onboarding/harness-sign-in';
    window.used = [];
    window.backs = 0;
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <HarnessSignIn harness={new URLSearchParams(location.search).get('harness')} onUse={async (choice) => { window.used.push(choice); }} onBack={() => { window.backs++; }} />
      </QueryClientProvider>
    );
  `);
}, 120_000);
afterAll(async () => { await fixture?.close(); });

type Account = 'missing' | 'signed_out' | 'unknown' | 'unrecognized' | 'plan' | 'api_key' | 'providers';

async function open(harness: string, start: Account) {
  const tool = { account: start, answers: true, tests: [] as unknown[], revision: 0 };
  const report = () => ({
    providerType: harness, options: [], source: 'cli', revision: ++tool.revision, checkedAt: new Date().toISOString(),
    binary: { installed: tool.account !== 'missing' },
    authState: tool.account === 'unknown' ? 'unknown' : ['missing', 'signed_out'].includes(tool.account) ? 'disconnected' : 'connected',
    hasSubscription: tool.account === 'plan', hasApiKey: tool.account === 'api_key', hasBedrock: false, hasConfiguredUpstream: tool.account === 'providers',
    apiKeyVar: tool.account === 'api_key' ? 'OPENAI_API_KEY' : null, needsSignIn: false,
  });
  const page = await fixture.browser.newPage();
  testTimeouts(page, 10_000);
  await page.route('**/api/trpc/**', async (route) => {
    const call = new URL(route.request().url()).pathname.split('/api/trpc/')[1]!;
    const answer = () => {
      if (call === 'transport.capabilities') return { websocket: false };
      if (call === 'harness.authPost' || call === 'harness.authGet') return report();
      if (call === 'harness.verifyPost') {
        tool.tests.push(JSON.parse(route.request().postData()!).body);
        return { ok: tool.answers, errorMessage: tool.answers ? null : 'You’ve used all of this week’s limit.', authentication: report() };
      }
      if (call === 'harness.modelsGet') return { models: [{ id: 'auto', label: 'Auto' }, { id: 'fast', label: 'Fast' }], enabledModelIds: ['auto', 'fast'] };
      return null;
    };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: answer() } }) }).catch(() => {});
  });
  await page.goto(`${fixture.url}/?harness=${harness}`);
  return {
    tool,
    page,
    used: () => page.evaluate('window.used') as Promise<{ harness: string; model: string }[]>,
    again: () => page.getByRole('button', { name: 'Try again', exact: true }).click(),
  };
}

it('follows an install and a sign-in done somewhere else, then uses the tool by itself', async () => {
  const { tool, page, used } = await open('codex', 'missing');
  await page.getByText('Waiting for it to be installed').waitFor();
  tool.account = 'signed_out';
  await page.getByText('codex login', { exact: true }).waitFor();
  await page.getByText('Waiting for you to sign in').waitFor();
  expect(tool.tests).toEqual([]);
  tool.account = 'plan';
  await expect.poll(used, { timeout: 10_000 }).toHaveLength(1);
  expect(await used()).toEqual([{ harness: 'codex', model: expect.stringMatching(/^gpt-/) }]);
  expect(tool.tests).toEqual([{ harness: 'codex', acceptsApiKeyBilling: false }]);
  await page.close();
});

it('sends nothing that’s billed until they agree, and asks again after another look', async () => {
  const { tool, page, used, again } = await open('codex', 'unknown');
  await page.getByText('I couldn’t tell whether Codex is signed in.').waitFor();
  tool.account = 'unrecognized';
  await again();
  await page.getByText(/couldn’t tell how that account is billed/).waitFor();
  tool.account = 'api_key';
  await again();
  const agree = page.getByRole('checkbox', { name: 'Pay per use with this key' });
  await agree.waitFor();
  await page.getByText('OPENAI_API_KEY').waitFor();
  expect(tool.tests).toEqual([]);

  tool.answers = false;
  await agree.click();
  await page.getByRole('alert').getByText('You’ve used all of this week’s limit.').waitFor();
  expect(tool.tests).toEqual([{ harness: 'codex', acceptsApiKeyBilling: true }]);
  expect(await used()).toEqual([]);

  tool.answers = true;
  await again();
  await agree.waitFor();
  expect(await agree.isChecked()).toBe(false);
  expect(tool.tests).toHaveLength(1);
  await agree.click();
  await expect.poll(used).toHaveLength(1);
  await page.close();
});

it('asks before it uses the providers connected in OpenCode, since some bill per use', async () => {
  const { tool, page, used } = await open('opencode', 'signed_out');
  await page.getByText('Connect one of the providers below.').waitFor();
  tool.account = 'providers';
  const agree = page.getByRole('checkbox', { name: 'Use my providers, and pay what they charge' });
  await agree.waitFor();
  await page.getByText(/some providers bill for every request/).waitFor();
  expect(tool.tests).toEqual([]);
  await agree.click();
  await page.getByRole('radio', { name: 'Fast' }).click();
  expect(tool.tests).toEqual([{ harness: 'opencode', acceptsApiKeyBilling: true }]);
  await page.getByRole('button', { name: 'Use OpenCode', exact: true }).click();
  await expect.poll(used).toEqual([{ harness: 'opencode', model: 'fast' }]);
  await page.close();
});

it('waits for a model to be picked in a tool that comes with none', async () => {
  const { page, used } = await open('cursor', 'plan');
  await page.getByRole('radio', { name: 'Fast' }).click();
  expect(await used()).toEqual([]);
  await page.getByRole('button', { name: 'Use Cursor', exact: true }).click();
  await expect.poll(used).toEqual([{ harness: 'cursor', model: 'fast' }]);
  await page.close();
});

it('goes back to the list of tools', async () => {
  const { page } = await open('claude', 'signed_out');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  expect(await page.evaluate('window.backs')).toBe(1);
  await page.close();
});

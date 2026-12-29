import { expect, it } from 'vitest';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

it('waits for consent in the picker and clears the billing choice on recheck', async () => {
  const fixture = await browserFixture(`
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { HarnessSetup, initialHarnessSetup, harnessSetupReady } from '@/components/onboarding/harness-setup';
    function Picker() {
      const [state, setState] = useState(() => initialHarnessSetup('codex'));
      return <>
        <HarnessSetup state={state} update={patch => setState(old => ({
          ...old, ...(typeof patch === 'function' ? patch(old) : patch),
        }))} />
        <button disabled={!harnessSetupReady(state)}>Continue</button>
      </>;
    }
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}><Picker /></QueryClientProvider>
    );
  `, [{ name: 'setup-fixture', setup(build) {
    const stubs: Record<string, string> = {
      '@/lib/trpc/client': `
        window.requests = [];
        window.account = 'unknown';
        let revision = 0;
        const report = () => ({
          authState: window.account === 'unknown' ? 'unknown' : 'connected',
          binary: { installed: true }, hasSubscription: false, hasApiKey: window.account === 'api_key',
          revision: ++revision,
        });
        export const trpc = { harness: { authGet: { queryKey: () => ['auth'] } } };
        export const trpcClient = { harness: {
          authPost: { mutate: async () => report() },
          verifyPost: { mutate: async ({ body }) => {
            window.requests.push(body);
            return { ok: true, authentication: report() };
          } },
        } };
      `,
      '@/hooks/use-harness-models': 'export const useRefreshHarnessModels=()=>({isPending:false,mutate(){}}); export const harnessModelsQueryOptions=(harness,options={})=>({queryKey:["fixture-models",harness,options.catalog],enabled:options.enabled,queryFn:async()=>{const result=useHarnessModels(harness,options);return {...result.data,models:result.models,enabledModelIds:result.data?.enabledModelIds??result.models.map(row=>row.id)}}}); export const useHarnessModels=()=>({models:[{id:"example",label:"Example"}]});',
      '@/components/desktop/harness-tool-setup': 'export const HarnessToolSetup=()=>null;',
      '@/components/settings/cursor-credential-panel': 'export const CursorCredentialPanel=()=>null;',
      '@/components/settings/opencode-provider-panel': 'export const OpenCodeProviderPanel=()=>null;',
      './harness-connection-ui': 'export const HarnessIcon=()=>null;',
    };
    build.onResolve({ filter: /.*/ }, ({ path }) => stubs[path] ? { path, namespace: 'setup' } : undefined);
    build.onLoad({ filter: /.*/, namespace: 'setup' }, ({ path }) => ({ contents: stubs[path] }));
  } }]);
  try {
    const page = await fixture.browser.newPage();
    testTimeouts(page, 5000);
    await page.goto(fixture.url);
    await page.getByText(/could not confirm your sign-in/).waitFor();
    const next = page.getByRole('button', { name: 'Continue', exact: true });
    expect(await next.isDisabled()).toBe(true);
    await page.evaluate("window.account='unrecognized'");
    await page.getByRole('button', { name: 'Recheck' }).click();
    await page.getByText(/could not confirm how this account is billed/).waitFor();
    expect(await next.isDisabled()).toBe(true);
    await page.evaluate("window.account='api_key'");
    await page.getByRole('button', { name: 'Recheck' }).click();
    const consent = page.getByRole('checkbox');
    await consent.waitFor();
    expect(await page.evaluate('window.requests')).toEqual([]);
    await consent.click();
    await page.getByText('Codex verified').waitFor();
    expect(await page.evaluate('window.requests')).toEqual([{ harness: 'codex', acceptsApiKeyBilling: true }]);
    expect(await next.isEnabled()).toBe(true);
    await consent.click();
    expect(await next.isDisabled()).toBe(true);
    await page.getByRole('button', { name: 'Recheck' }).click();
    expect(await consent.isChecked()).toBe(false);
    expect(await page.evaluate('window.requests.length')).toBe(1);
  } finally {
    await fixture.close();
  }
});

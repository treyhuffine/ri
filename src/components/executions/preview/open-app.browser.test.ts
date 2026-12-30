import { afterAll, beforeAll, expect, it } from 'vitest';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

// A handoff's app button asks the chat's Preview for the app (`openApp`).
// That click is the only thing here that may start it.
let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { TipProvider } from './src/components/ui/tip';
    import { SettingsDestinationProvider } from './src/components/settings/settings-destination';
    import { usePreviewController } from './src/components/executions/preview/use-preview-controller';
    import { PreviewView } from './src/components/executions/preview/preview-view';
    function App() {
      const [shown, setShown] = useState(true);
      const [ready, setReady] = useState(!new URLSearchParams(location.search).has('reopening'));
      const c = usePreviewController('execution', 'agent', { ready });
      return <div className="flex h-dvh flex-col">
        <nav className="flex gap-4">
          <button onClick={() => setShown(value => !value)}>Hide or show tools</button>
          <button onClick={() => c.openApp('/tasks?view=day#today')}>Open tasks</button>
          <button onClick={() => c.openApp('/notes')}>Open notes</button>
          <button onClick={() => c.openApp()}>Open app</button>
          <button onClick={c.stop}>Stop</button>
          <button onClick={() => setReady(true)}>Chat reopened</button>
        </nav>
        <main className="min-h-0 flex-1">{shown && <PreviewView controller={c} onOpenRun={() => {}} />}</main>
      </div>;
    }
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TipProvider>
        <SettingsDestinationProvider value={() => null}><App /></SettingsDestinationProvider>
      </TipProvider></QueryClientProvider>
    );
  `, [{
    name: 'app-state',
    setup(build) {
      const stubs: Record<string, string> = {
        '@/components/home/home-context': `export const useOptionalHomeContext = () => null; export const useHomeStorageScope = () => null;`,
        '@/hooks/use-workspaces': `export const useWorkspace = () => ({ data: { id: 'agent', startCommand: 'pnpm dev', setupCommand: null } }); export const useUpdateWorkspace = () => ({ mutateAsync: async () => {}, isPending: false });`,
        '@/lib/trpc/client': `
          window.starts = 0;
          let status = 'idle', setup = new URLSearchParams(location.search).has('setup') ? 'running' : null;
          // The idle stop, and the end of the setup script: neither is anyone's click here.
          window.stopApp = () => { status = 'stopped'; };
          window.finishSetup = () => { setup = null; };
          const snapshot = () => ({ executionId: 'execution', service: null, previewName: 'app', assignedPort: 43111, serverStatus: status, port: status === 'running' ? 43111 : null, message: null,
            localUrl: status === 'running' ? 'http://localhost:43111' : null, pinned: false, activeRemoteProviderId: 'localhost', activeRemoteProviderLabel: 'Local', remoteUrl: null, remoteError: null, manualUrls: [], setupStatus: setup, setupError: null, elsewhere: null });
          export const trpcClient = { executions: {
            previewStatusGet: { query: async () => snapshot() },
            previewStartPost: { mutate: async ({ body }) => { window.starts += 1; status = 'running'; return { ...snapshot(), remoteUrl: body.remote ? 'https://app.example.test' : null }; } },
            previewStopPost: { mutate: async () => { status = 'stopped'; return snapshot(); } },
            previewLogsGet: { query: async () => ({ cursor: 0, lines: [] }) },
          }, preview: { settingsGet: { query: async () => ({ providers: [], activeProvider: 'localhost', beamd: { connected: false } }) } } };
          const factory = path => new Proxy(() => {}, { get: (_t, k) => k === 'queryKey' || k === 'pathKey' ? input => [...path, input] : factory([...path, String(k)]) });
          export const trpc = factory([]);`,
      };
      for (const [spec, contents] of Object.entries(stubs)) {
        build.onResolve({ filter: new RegExp('^' + spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') }, () => ({ path: spec, namespace: 'fixture' }));
        build.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => args.path === spec ? { contents, loader: 'tsx', resolveDir: process.cwd() } : undefined);
      }
    },
  }], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

it('starts the app once, on the click, at the page asked for, and never by coming back to it', async () => {
  const page = testTimeouts(await fixture.browser.newPage({ viewport: { width: 900, height: 700 } }), 8_000);
  await page.route('http://localhost:43111/**', route => route.fulfill({
    contentType: 'text/html', body: '<h1></h1><input aria-label="Note"><script>document.querySelector("h1").textContent=location.pathname+location.search+location.hash</script>',
  }));
  const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const app = page.frameLocator('iframe[title="Preview"]');
  const starts = () => page.evaluate('window.starts');
  try {
    await page.goto(fixture.url);
    // Opening Preview says it isn't running, and leaves it so.
    await page.getByText('pnpm dev').first().waitFor();
    expect(await starts()).toBe(0);

    await press('Open tasks');
    await app.getByRole('heading', { name: '/tasks?view=day#today', exact: true }).waitFor();
    expect(await starts()).toBe(1);
    expect(await page.getByRole('link', { name: 'Open in new tab' }).getAttribute('href')).toBe('http://localhost:43111/tasks?view=day#today');
    // It keeps its own storage and sign-in, which most apps need to draw at all.
    expect(await page.locator('iframe[title="Preview"]').getAttribute('sandbox')).toContain('allow-same-origin');

    // Asked for again, it's still as it was left.
    await app.getByLabel('Note').fill('half a thought');
    await press('Open tasks');
    expect(await app.getByLabel('Note').inputValue()).toBe('half a thought');
    // Another page of it is a move, not a start.
    await press('Open notes');
    await app.getByRole('heading', { name: '/notes', exact: true }).waitFor();
    await press('Open app');
    await app.getByRole('heading', { name: '/', exact: true }).waitFor();
    expect(await starts()).toBe(1);

    // Hidden and shown again, running or stopped, it starts nothing.
    await press('Hide or show tools');
    await press('Hide or show tools');
    await app.getByRole('heading', { name: '/', exact: true }).waitFor();
    await press('Stop');
    await page.locator('iframe[title="Preview"]').waitFor({ state: 'detached' });
    await press('Hide or show tools');
    await press('Hide or show tools');
    await page.getByText('pnpm dev').first().waitFor();
    expect(await starts()).toBe(1);

    await press('Open notes');
    await app.getByRole('heading', { name: '/notes', exact: true }).waitFor();
    expect(await starts()).toBe(2);
  } finally { await page.close(); }
}, 40_000);

it('starts an app that stopped while someone on another device was away', async () => {
  const page = testTimeouts(await fixture.browser.newPage({ viewport: { width: 900, height: 700 } }), 8_000);
  // Ri at an address of its own makes this a viewer elsewhere, who sees the app through its tunnel.
  await page.route('http://ri.example.test/**', async route => {
    const url = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ url: fixture.url + url.pathname + url.search }) });
  });
  await page.route('https://app.example.test/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>Through the tunnel</h1>' }));
  const open = page.getByRole('button', { name: 'Open tasks', exact: true });
  const app = page.frameLocator('iframe[title="Preview"]').getByRole('heading', { name: 'Through the tunnel' });
  try {
    await page.goto('http://ri.example.test/');
    await page.getByText('pnpm dev').first().waitFor();
    await open.click();
    await app.waitFor();
    expect(await page.evaluate('window.starts')).toBe(1);
    // Its tunnel closed with it, so the address it had is no longer worth showing.
    await page.evaluate('window.stopApp()');
    await page.locator('iframe[title="Preview"]').waitFor({ state: 'detached' });
    await open.click();
    await app.waitFor();
    expect(await page.evaluate('window.starts')).toBe(2);
  } finally { await page.close(); }
}, 40_000);

it('keeps the ask while the chat reopens and installs, then starts once', async () => {
  const page = testTimeouts(await fixture.browser.newPage({ viewport: { width: 900, height: 700 } }), 8_000);
  await page.route('http://localhost:43111/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>Ready</h1>' }));
  const starts = () => page.evaluate('window.starts');
  try {
    await page.goto(fixture.url + '/?reopening&setup');
    await page.getByText('Installing dependencies…').waitFor();
    await page.getByRole('button', { name: 'Open tasks', exact: true }).click();
    await page.getByRole('button', { name: 'Chat reopened', exact: true }).click();
    await page.waitForTimeout(500);
    expect(await starts()).toBe(0);
    await page.evaluate('window.finishSetup()');
    await page.frameLocator('iframe[title="Preview"]').getByRole('heading', { name: 'Ready' }).waitFor();
    expect(await starts()).toBe(1);

    await page.goto(fixture.url + '/?reopening');
    await page.getByText('pnpm dev').first().waitFor();
    await page.getByRole('button', { name: 'Open tasks', exact: true }).click();
    await page.waitForTimeout(500);
    expect(await starts()).toBe(0);
    await page.getByRole('button', { name: 'Chat reopened', exact: true }).click();
    await page.frameLocator('iframe[title="Preview"]').getByRole('heading', { name: 'Ready' }).waitFor();
    expect(await starts()).toBe(1);
  } finally { await page.close(); }
}, 40_000);

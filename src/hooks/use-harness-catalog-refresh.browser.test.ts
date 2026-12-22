import http from 'node:http';
import { build } from 'esbuild';
import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';

const enabled = process.env.RI_MODEL_PICKER_BROWSER_TEST === '1';
let browser: Browser;
let server: http.Server;
let url: string;
beforeAll(async () => {
  if (!enabled) return;
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
      import {useHarnessCatalogRefresh} from './src/hooks/use-harness-catalog-refresh';
      import {useHarnessModels} from './src/hooks/use-harness-models';
      function App(){useHarnessCatalogRefresh();const catalog=useHarnessModels('codex',{catalog:true});return <output>{catalog.models[0]?.label}</output>}
      createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><App/></QueryClientProvider>);
    ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env': '{"NODE_ENV":"production"}' },
    plugins: [{ name: 'catalog-test', setup(builder) {
      builder.onResolve({ filter: /use-harness-connection$/ }, () => ({ path: 'connections', namespace: 'fixture' }));
      builder.onResolve({ filter: /trpc\/client$/ }, () => ({ path: 'client', namespace: 'fixture' }));
      builder.onResolve({ filter: /execution-runtime-context$/ }, () => ({ path: 'scope', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ loader: 'js', contents: args.path === 'connections'
        ? `export const useHarnessConnections=()=>[{harness:'codex',connection:{connected:true}},{harness:'cursor',connection:{connected:false}}]`
        : args.path === 'scope' ? `export const useExecutionRuntimeScope=()=>({personalControls:true})`
          : `window.catalogReads=[];export const trpc={harness:{modelsGet:{queryKey:input=>['models',input],pathKey:()=>['models']}}};export const trpcClient={harness:{modelsGet:{query:async input=>{window.catalogReads.push(input);return {source:'provider',models:[{id:'model',label:'Saved model'}]}}}}}`,
      }));
    } }],
  });
  server = http.createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(`<div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch({ headless: true, executablePath: process.env.RI_REVIEW_CHROMIUM });
}, 60_000);
afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(resolve => server.close(() => resolve())); });

it.skipIf(!enabled)('shares the active-page catalog, polls in five minutes, and pauses while hidden', async () => {
  const page = await browser.newPage();
  try {
    await page.clock.install();
    await page.goto(url);
    const calls = () => page.evaluate(() => (window as unknown as { catalogReads: unknown[] }).catalogReads.length);
    await expect.poll(calls).toBe(1);
    await page.clock.runFor(50);
    await page.getByText('Saved model').waitFor();
    await page.clock.runFor(5 * 60_000 + 10);
    expect(await calls()).toBe(2);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    });
    await page.clock.runFor(10 * 60_000);
    expect(await calls()).toBe(2);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    });
    await expect.poll(calls).toBe(3);
    const providers = await page.evaluate(() => (window as unknown as { catalogReads: { query: { provider: string } }[] }).catalogReads.map(read => read.query.provider));
    expect(providers).toEqual(['codex', 'codex', 'codex']);
  } finally { await page.close(); }
});

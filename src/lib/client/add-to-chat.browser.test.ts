/** What someone picks in the Browser, in the real message box beside it. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatInputEditorHandle } from '@/components/chat/editor/chat-input-editor';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import type { AppDraftPart } from './app-chat-intent';

const executablePath = testChromiumPath();
const picked = (name: string): AppDraftPart[] => [
  {
    type: 'snippet', title: `${name} button`, text: `The button "${name}" on the page "Orders".\nSelector: #${name}`,
    files: [{ fileName: `${name}.png`, originalName: `${name} button.png`, mimeType: 'image/png', size: 68, uploadedAt: '2026-12-28T00:00:00.000Z' }],
  },
];
declare global { interface Window { addPartsToChat: (parts: AppDraftPart[], root: () => Element | null) => void; sourceEditor: { current: ChatInputEditorHandle } } }

describe.skipIf(!executablePath)('adding what they picked to a chat', () => {
  let browser: Browser;
  let server: http.Server;
  let page: Page;
  beforeAll(async () => {
    const bundle = await build({ entryPoints: ['src/test/fixtures/source-editor.tsx'], bundle: true, platform: 'browser', format: 'iife', write: false, define: { 'process.env.NODE_ENV': '"development"', 'process.env': '{}' }, jsx: 'automatic', logLevel: 'silent' });
    server = http.createServer((req, res) => {
      const [type, body] = req.url === '/fixture.js' ? ['text/javascript', bundle.outputFiles[0].text] : req.url!.startsWith('/api/') ? ['application/json', '{"result":{"data":{}}}'] : ['text/html', '<body><div id="root"></div><script src="/fixture.js"></script></body>'];
      res.writeHead(200, { 'content-type': type }).end(body);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ headless: true, executablePath: executablePath! });
    page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    await page.locator('.tiptap').waitFor();
  }, 60_000);
  afterAll(async () => { await browser?.close(); await new Promise(resolve => server ? server.close(resolve) : resolve(null)); });

  const add = (parts: AppDraftPart[]) => page.evaluate(parts => window.addPartsToChat(parts, () => document.body), parts);
  const message = () => page.evaluate(() => window.sourceEditor.current.getMarkerOutput());

  it('goes on its own line, ready for them to type under it, and keeps what they had', async () => {
    await add(picked('Export'));
    await page.getByText('Export button', { exact: true }).waitFor();
    await page.keyboard.type('Make this bigger');
    expect(await message()).toMatchObject({ text: '[[file:Export.png]] The button "Export" on the page "Orders".\nSelector: #Export\nMake this bigger', attachments: [{ fileName: 'Export.png' }] });

    // Another, with the box left somewhere else in the meantime.
    await page.keyboard.press('Home');
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await add(picked('Import'));
    await add(picked('Print'));
    await page.keyboard.type('and drop these two');
    expect((await message()).text).toBe([
      '[[file:Export.png]] The button "Export" on the page "Orders".', 'Selector: #Export', 'Make this bigger',
      '[[file:Import.png]] The button "Import" on the page "Orders".', 'Selector: #Import',
      '[[file:Print.png]] The button "Print" on the page "Orders".', 'Selector: #Print', 'and drop these two',
    ].join('\n'));

    // One thing they picked is one chip, and it's still whole after they move it.
    expect(await page.locator('.tiptap').getByRole('button', { name: /^Preview / }).allTextContents()).toEqual(['Export button', 'Import button', 'Print button']);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+x');
    expect((await message()).text).toBe('');
    await page.keyboard.press('ControlOrMeta+v');
    await page.getByText('Print button', { exact: true }).waitFor();
    expect(await message()).toMatchObject({ text: expect.stringContaining('[[file:Print.png]] The button "Print" on the page "Orders".'), attachments: [{ fileName: 'Export.png' }, { fileName: 'Import.png' }, { fileName: 'Print.png' }] });
  });
});

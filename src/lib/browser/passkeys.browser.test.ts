/** What a page is told about passkeys. What the browser itself would do is stood in for, so nothing asks anyone here for one. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium as playwright, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { NO_PASSKEYS, WITHOUT_PASSKEYS } from './passkeys';

const chromium = testChromiumPath();
/** A browser that waits for good, as a real one here does, unless the page gives up. */
const WAITS = `for (const name of ['get', 'create']) CredentialsContainer.prototype[name] = function (options) {
  (window.reached ??= []).push(name);
  return new Promise((resolve, reject) => { window.answer = resolve; options?.signal?.addEventListener('abort', () => reject(options.signal.reason)); });
};
PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = async () => true;`;

describe.skipIf(!chromium)('a page that wants a passkey', () => {
  let browser: Browser;
  let server: http.Server;
  let page: Page;
  const said: string[] = [];
  beforeAll(async () => {
    server = http.createServer((_request, response) => { response.setHeader('content-type', 'text/html').end('<title>Sign in</title>'); }).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    browser = await playwright.launch({ headless: true, executablePath: chromium! });
    page = await browser.newPage();
    page.on('console', message => said.push(message.text()));
    await page.clock.install();
    await page.addInitScript(WAITS);
    await page.addInitScript(WITHOUT_PASSKEYS);
    await page.goto(`http://localhost:${(server.address() as AddressInfo).port}/`);
  }, 60_000);
  afterAll(async () => { await browser.close(); server.close(); });

  /** What the page gets for asking, or that it's still waiting. */
  const ask = async (code: string) => {
    said.length = 0;
    return page.evaluate(code => {
      const id = new Uint8Array(8).buffer;
      return Promise.race([
        (new Function('id', `return ${code}`)(id) as Promise<unknown>).then(() => 'answered', (error: Error) => error.name),
        new Promise(resolve => { const { port1, port2 } = new MessageChannel(); let turns = 0; port1.onmessage = () => (turns++ < 50 ? port2.postMessage(0) : resolve('waiting')); port2.postMessage(0); }),
      ]);
    }, code);
  };

  it('is told there are none, so it offers something else first', async () => {
    expect(await page.evaluate(async () => [
      await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(), await PublicKeyCredential.isConditionalMediationAvailable(),
      Object.entries(await PublicKeyCredential.getClientCapabilities()).filter(([name]) => /passkey|hybrid|conditional|userVerifying/i.test(name)).some(([, can]) => can),
    ])).toEqual([false, false, false]);
  });

  it('is refused at once when only a passkey could answer', async () => {
    for (const code of [
      'navigator.credentials.get({ publicKey: { challenge: id } })',
      'navigator.credentials.get({ publicKey: { challenge: id, allowCredentials: [] } })',
      'navigator.credentials.get({ publicKey: { challenge: id, allowCredentials: [{ type: "public-key", id, transports: ["internal", "hybrid"] }] } })',
      'navigator.credentials.create({ publicKey: { challenge: id, authenticatorSelection: { authenticatorAttachment: "platform" } } })',
      'navigator.credentials.create({ publicKey: { challenge: id, authenticatorSelection: { residentKey: "required" } } })',
    ]) {
      expect(await ask(code), code).toBe('NotAllowedError');
      expect(said).toEqual([NO_PASSKEYS]);
    }
    expect(await page.evaluate(() => (window as unknown as { reached?: string[] }).reached)).toBeUndefined();
  });

  it('waits for a security key, which can answer, and gives up on one that doesn\'t', async () => {
    const key = 'navigator.credentials.get({ publicKey: { challenge: id, allowCredentials: [{ type: "public-key", id, transports: ["usb"] }] } })';
    const unsaid = 'navigator.credentials.get({ publicKey: { challenge: id, allowCredentials: [{ type: "public-key", id }] } })';
    const either = 'navigator.credentials.get({ publicKey: { challenge: id, allowCredentials: [{ type: "public-key", id, transports: ["internal"] }, { type: "public-key", id, transports: ["usb", "nfc"] }] } })';
    for (const code of [key, 'navigator.credentials.create({ publicKey: { challenge: id, authenticatorSelection: { authenticatorAttachment: "cross-platform" } } })']) {
      expect(await ask(code), code).toBe('waiting');
      expect(said).toEqual([]);
    }
    // It may as well be a passkey they mean, so they hear about those while it waits.
    for (const code of [unsaid, either, 'navigator.credentials.create({ publicKey: { challenge: id } })']) {
      expect(await ask(code), code).toBe('waiting');
      expect(said).toEqual([NO_PASSKEYS]);
    }
    const answered = page.evaluate(code => { const asked = new Function('id', `return ${code}`)(new Uint8Array(8).buffer) as Promise<unknown>; (window as unknown as { answer: (value: unknown) => void }).answer({ id: 'key' }); return asked; }, key);
    expect(await answered).toEqual({ id: 'key' });
    said.length = 0;
    const late = page.evaluate(code => (new Function('id', `return ${code}`)(new Uint8Array(8).buffer) as Promise<unknown>).catch((error: Error) => error.name), key);
    await page.clock.fastForward(31_000);
    expect(await late).toBe('NotAllowedError');
    expect(said).toContain(NO_PASSKEYS);
  });

  it('can still give up by itself, and wait quietly for one in a field', async () => {
    expect(await page.evaluate(() => {
      const stop = new AbortController();
      const asked = navigator.credentials.get({ signal: stop.signal, publicKey: { challenge: new Uint8Array(8), allowCredentials: [{ type: 'public-key', id: new Uint8Array(8), transports: ['usb'] }] } }).catch((error: Error) => error.message);
      stop.abort(new Error('The page changed its mind'));
      return asked;
    })).toBe('The page changed its mind');
    expect(await ask('navigator.credentials.get({ mediation: "conditional", publicKey: { challenge: id } })')).toBe('waiting');
    expect(await ask('navigator.credentials.get({ password: true })')).toBe('waiting');
    expect(said).toEqual([]);
  });
});

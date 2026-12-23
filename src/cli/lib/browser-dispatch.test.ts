import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const settings = vi.hoisted(() => ({ token: 'test-host-key' as string | null, running: false }));
vi.mock('@/lib/auth/config-file', () => ({ readAuthConfig: () => ({ localToken: settings.token }) }));
vi.mock('@/lib/auth/bootstrap', () => ({ getLoopbackBaseUrl: () => 'http://127.0.0.1:42241' }));
vi.mock('@/lib/server-runtime/record', () => ({ readLiveServerRuntime: () => settings.running ? { launcherPid: 1 } : null }));
import { dispatchBrowserAtHome } from './browser-dispatch';
const request = vi.fn<typeof fetch>();
beforeEach(() => { settings.token = 'test-host-key'; settings.running = false; request.mockReset(); vi.stubGlobal('fetch', request); });
afterEach(() => vi.unstubAllGlobals());
const health = () => new Response(JSON.stringify({ app: 'ri', ok: true }));

it('joins the Home active tab and preserves the calling chat identity', async () => {
  request.mockResolvedValueOnce(health()).mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, action: 'browser_read', result: { title: 'Selected tab' } })));
  expect(await dispatchBrowserAtHome('browser_read', {}, 'test-session-proof')).toMatchObject({ ok: true, result: { title: 'Selected tab' } });
  const [url, options] = request.mock.calls[1];
  expect(String(url)).toBe('http://127.0.0.1:42241/api/home/actions/browser_read');
  expect(options?.headers).toMatchObject({ Authorization: 'Bearer test-host-key', 'x-ri-session': 'test-session-proof' });
});

it('never falls back locally after a write may have reached the Home', async () => {
  request.mockResolvedValueOnce(health()).mockRejectedValueOnce(new Error('connection closed'));
  expect(await dispatchBrowserAtHome('browser_act', { kind: 'click' })).toMatchObject({ ok: false, error: { code: 'unreachable', message: expect.stringContaining('Check the page before retrying') } });
});

it('allows an offline local browser but refuses to split a known running Home', async () => {
  request.mockRejectedValue(new Error('offline'));
  expect(await dispatchBrowserAtHome('browser_tabs', {})).toBeNull();
  settings.running = true;
  expect(await dispatchBrowserAtHome('browser_tabs', {})).toMatchObject({ ok: false, error: { code: 'unreachable' } });
});

it('does not send a Home credential to a foreign service on the configured port', async () => {
  request.mockResolvedValueOnce(new Response(JSON.stringify({ app: 'different-app', ok: true })));
  expect(await dispatchBrowserAtHome('browser_act', { kind: 'click' })).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][1]).not.toHaveProperty('headers');
});

it('keeps trusted local cookie import and non-browser commands on their existing path', async () => {
  expect(await dispatchBrowserAtHome('browser_import_cookies', { domain: 'example.com' })).toBeNull();
  expect(await dispatchBrowserAtHome('list_tasks', {})).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it('passes the Home refusal through without retrying the browser action', async () => {
  request.mockResolvedValueOnce(health()).mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, action: 'browser_act', error: { code: 'conflict', message: 'A person controls this browser.' } })));
  expect(await dispatchBrowserAtHome('browser_act', { kind: 'click' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(request).toHaveBeenCalledTimes(2);
});

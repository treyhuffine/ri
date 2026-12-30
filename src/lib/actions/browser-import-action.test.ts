/** Who can have sign-ins copied from the other browsers on the computer Ri runs on. */
import { expect, it, vi } from 'vitest';
const importCookies = vi.hoisted(() => vi.fn(async ({ domain }: { domain: string }) => ({ imported: 1, domain, source: 'chrome' })));
vi.mock('@/lib/browser/import/home', () => ({ importCookies }));
vi.mock('@/lib/browser/config', async original => ({ ...await original<typeof import('@/lib/browser/config')>(), requireBrowser: () => {} }));
import { runAction } from './dispatch';

const ask = (ctx: object) => runAction('browser_import_cookies', { domain: 'northwind.example' }, ctx as never);

it('takes a command from this computer, straight or through the running Home', async () => {
  for (const remote of [false, true]) expect(await ask({ remote, caller: { location: 'home', apiKeyId: null } })).toMatchObject({ ok: true, result: { imported: 1 } });
});

it('refuses one from anywhere else', async () => {
  importCookies.mockClear();
  for (const ctx of [{ remote: true, caller: { location: 'elsewhere', apiKeyId: null } }, { remote: true }]) expect(await ask(ctx)).toMatchObject({ ok: false, error: { code: 'unsupported' } });
  expect(importCookies).not.toHaveBeenCalled();
});

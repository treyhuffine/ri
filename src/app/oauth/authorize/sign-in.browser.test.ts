/** Signing in on an app's sign-in page with a pairing link, so the app's request survives. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Plugin } from 'esbuild';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { BROWSER_SETUP_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';
import { AUTH_TOKEN_STORAGE_KEY } from '@/lib/api/client';

const router: Plugin = {
  name: 'router',
  setup(build) {
    build.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'router', namespace: 'stub' }));
    build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: `const router={refresh(){document.title='Signed in'}};export const useRouter=()=>router;` }));
  },
};
let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import {createRoot} from 'react-dom/client';
    import {SignInToContinue} from './src/app/oauth/authorize/sign-in';
    createRoot(document.getElementById('root')).render(<SignInToContinue client="Sample app"/>);
  `, [router]);
}, BROWSER_SETUP_MS);
afterAll(async () => { await fixture?.close(); });

it('says why a link was refused, then signs in with a new one and stays on the page', async () => {
  const page = testTimeouts(await fixture.browser.newPage(), 10_000);
  const sessions: Array<string | undefined> = [];
  try {
    await page.route('**/api/session', route => {
      sessions.push(route.request().headers().authorization);
      return route.fulfill({ status: 200, json: { ok: true } });
    });
    await page.route('**/api/devices/pair', route => (route.request().postDataJSON() as { code: string }).code === 'rg_new'
      ? route.fulfill({ status: 201, json: { token: 'ri_live_browser', device: { id: 'b', name: 'Browser', kind: 'other' } } })
      : route.fulfill({ status: 410, json: { error: 'expired', message: 'That pairing link has expired. Make a new one.' } }));
    await page.goto(fixture.url);
    const box = page.getByRole('textbox', { name: 'Pairing link or code' });
    await box.fill('https://ri.example/pair#pair=rg_old');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByText('That pairing link has expired. Make a new one.').waitFor();
    expect(sessions).toEqual([]);

    await box.fill('https://ri.example/pair#pair=rg_new');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect.poll(() => page.title()).toBe('Signed in');
    expect(sessions).toEqual(['Bearer ri_live_browser']);
    expect(await page.evaluate(name => localStorage.getItem(name), AUTH_TOKEN_STORAGE_KEY)).toBe('ri_live_browser');
  } finally { await page.close(); }
});

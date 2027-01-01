/**
 * The Vite interface's navigation in a real browser: what the dashboard and the
 * pages around it rely on from Next's router (docs/vite-interface.md).
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { BROWSER_SETUP_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';

let fixture: Awaited<ReturnType<typeof browserFixture>>;

beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Link,{NavigationProvider,startNavigation,useParams,usePathname,useRouter,useSearchParams} from './src/lib/navigation/browser';
    // As the interface has it: a page per address, one old address, and /elsewhere, which isn't ours.
    startNavigation(url=>url.pathname==='/elsewhere'?null:url.pathname==='/old'?'/new?from=old':url.pathname+url.search+url.hash);
    window.mounts=[];window.told=[];window.renders=0;
    let mounted=0;
    function Content({page}){
      const router=useRouter();window.router=router;window.renders++;
      const id=React.useState(()=>++mounted)[0];
      React.useEffect(()=>{window.mounts.push(page);},[]);
      return <main>
        <output aria-label="Page">{page}</output><output aria-label="Mount">{id}</output>
        <output aria-label="Path">{usePathname()}</output><output aria-label="Search">{useSearchParams().toString()}</output>
        <output aria-label="Id">{useParams().id??''}</output>
        <input aria-label="Draft"/>
        <Link href="/two?a=1" className="styled">Two</Link><Link href="/old">Old</Link><Link href="/elsewhere">Elsewhere</Link>
        <Link href="/two" target="_blank">New tab</Link><Link href="/two" download>Download</Link>
        <Link href="/two" onClick={event=>event.preventDefault()}>Stopped</Link>
        <Link href="/two?told" onNavigate={()=>window.told.push(location.pathname)}>Told</Link>
        <Link href="/two" onNavigate={event=>event.preventDefault()}>Refused</Link>
        <Link href="/two" scroll={false}>Stay</Link><Link href="/two#below">Below</Link><a href="#below">Section</a>
        <div style={{height:3000}}/><h2 id="below">Below here</h2><div style={{height:3000}}/>
      </main>;
    }
    createRoot(document.getElementById('root')).render(<NavigationProvider params={page=>({id:page.split('/')[2]??''})}>{page=><Content key={page} page={page}/>}</NavigationProvider>);
  `);
}, BROWSER_SETUP_MS);
afterAll(() => fixture?.close());

async function open(path = '/') {
  const context = await fixture.browser.newContext();
  const page = testTimeouts(await context.newPage(), 5_000);
  await page.goto(fixture.url + path);
  await page.getByLabel('Page').waitFor();
  // Any full page load after this clears it.
  await page.evaluate(() => { (window as { same?: boolean }).same = true; });
  return page;
}
const read = async (page: Page) => Object.fromEntries(await Promise.all(['Page', 'Mount', 'Path', 'Search'].map(async name => [name, await page.getByLabel(name, { exact: true }).innerText()])));
const sameDocument = (page: Page) => page.evaluate(() => (window as { same?: boolean }).same === true);
const shows = (page: Page, wanted: Record<string, string>) => expect.poll(() => read(page)).toMatchObject(wanted);

it('follows a link without loading the page again, and goes Back and Forward', async () => {
  const page = await open('/one');
  await page.getByRole('link', { name: 'Two', exact: true }).click();
  await shows(page, { Page: '/two', Path: '/two', Search: 'a=1', Mount: '2' });
  await page.goBack();
  await shows(page, { Page: '/one', Path: '/one', Search: '' });
  await page.goForward();
  await shows(page, { Page: '/two', Path: '/two', Search: 'a=1' });
  expect(await sameDocument(page)).toBe(true);
});

it('keeps the page mounted when only the address changes, both ways', async () => {
  const page = await open('/');
  await page.getByLabel('Draft').fill('half a sentence');
  // How the dashboard opens a chat, a note or an app.
  await page.evaluate(() => window.history.pushState(null, '', '/note/n-1?chat=c'));
  await shows(page, { Page: '/', Path: '/note/n-1', Search: 'chat=c', Mount: '1' });
  await page.goBack();
  await shows(page, { Page: '/', Path: '/', Mount: '1' });
  expect(await page.getByLabel('Draft').inputValue()).toBe('half a sentence');
});

it('changes the address quietly when the entry’s own state is handed back', async () => {
  const page = await open('/?view=a');
  const before = await page.evaluate(() => {
    const { renders } = window as unknown as { renders: number };
    window.history.replaceState(window.history.state, '', '/?view=b');
    return renders;
  });
  expect(new URL(page.url()).search).toBe('?view=b');
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => (window as unknown as { renders: number }).renders)).toBe(before);
  await shows(page, { Search: 'view=a' });
  // The same call with a state of its own is heard.
  await page.evaluate(() => window.history.replaceState(null, '', '/?view=c'));
  await shows(page, { Search: 'view=c', Mount: '1' });
});

it('replaces instead of adding when it’s asked to, or already there', async () => {
  const page = await open('/one');
  const steps = () => page.evaluate(() => window.history.length);
  const start = await steps();
  await page.evaluate(() => (window as unknown as { router: { push(to: string): void } }).router.push('/one'));
  await page.evaluate(() => (window as unknown as { router: { replace(to: string): void } }).router.replace('/three/x-1'));
  await shows(page, { Page: '/three/x-1' });
  expect(await page.getByLabel('Id').innerText()).toBe('x-1');
  expect(await steps()).toBe(start);
});

it('goes where an old address leads now, and loads one that isn’t ours', async () => {
  const page = await open('/one');
  await page.getByRole('link', { name: 'Old', exact: true }).click();
  await shows(page, { Page: '/new', Search: 'from=old' });
  expect(await sameDocument(page)).toBe(true);
  await page.getByRole('link', { name: 'Elsewhere' }).click();
  await page.waitForURL('**/elsewhere');
  await expect.poll(() => sameDocument(page)).toBe(false);
});

it('leaves the browser its own clicks', async () => {
  const page = await open('/one');
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  for (const click of [
    () => page.getByRole('link', { name: 'Two', exact: true }).click({ modifiers: [modifier] }),
    () => page.getByRole('link', { name: 'Two', exact: true }).click({ button: 'middle' }),
    () => page.getByRole('link', { name: 'New tab' }).click(),
  ]) {
    const opened = page.context().waitForEvent('page');
    await click();
    await (await opened).close();
  }
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download' }).click();
  await download;
  await page.getByRole('link', { name: 'Stopped' }).click();
  await shows(page, { Page: '/one', Mount: '1' });
  // An attribute of ours never reaches the element.
  expect(await page.getByRole('link', { name: 'Two', exact: true }).evaluate(link => link.outerHTML)).toBe('<a class="styled" href="/two?a=1">Two</a>');
});

it('tells a link’s owner before the page changes, and only when it does', async () => {
  const page = await open('/one');
  const told = () => page.evaluate(() => (window as unknown as { told: string[] }).told);
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  const opened = page.context().waitForEvent('page');
  await page.getByRole('link', { name: 'Told' }).click({ modifiers: [modifier] });
  await (await opened).close();
  expect(await told()).toEqual([]);
  await page.getByRole('link', { name: 'Refused' }).click();
  await shows(page, { Page: '/one' });
  // How the Schedules window closes over the chat it opens.
  await page.getByRole('link', { name: 'Told' }).click();
  await shows(page, { Page: '/two', Search: 'told=' });
  expect(await told()).toEqual(['/one']);
});

it('draws the right page for an entry from before this browser changed interface', async () => {
  const page = await open('/one');
  // As Next leaves one: with a state, and no mark of ours. Added by the browser's own function.
  await page.evaluate(() => {
    History.prototype.pushState.call(window.history, { __NA: true }, '', '/results');
    History.prototype.pushState.call(window.history, { __riPage: '/one' }, '', '/one');
  });
  await page.goBack();
  await shows(page, { Page: '/results', Path: '/results' });
});

it('starts a new page at its top, or where the address points', async () => {
  const page = await open('/one');
  const at = () => page.evaluate(() => window.scrollY);
  await page.evaluate(() => window.scrollTo(0, 900));
  await page.getByRole('link', { name: 'Stay' }).evaluate((link: HTMLElement) => link.click());
  await shows(page, { Page: '/two' });
  expect(await at()).toBeGreaterThan(0);
  await page.evaluate(() => (window as unknown as { router: { push(to: string): void } }).router.push('/one'));
  await expect.poll(at).toBe(0);
  await page.getByRole('link', { name: 'Below' }).click();
  await expect.poll(at).toBeGreaterThan(2000);
});

it('keeps the page through a plain link to a section of it, and Back', async () => {
  const page = await open('/');
  await page.evaluate(() => window.history.pushState(null, '', '/note/n-1'));
  await page.getByRole('link', { name: 'Section' }).click();
  await expect.poll(() => new URL(page.url()).hash).toBe('#below');
  await page.goBack();
  await shows(page, { Page: '/', Path: '/note/n-1', Mount: '1' });
});

it('comes back to an entry from before a reload', async () => {
  const page = await open('/one');
  await page.getByRole('link', { name: 'Two', exact: true }).click();
  await shows(page, { Page: '/two' });
  await page.reload();
  await shows(page, { Page: '/two', Mount: '1' });
  await page.goBack();
  await shows(page, { Page: '/one' });
});

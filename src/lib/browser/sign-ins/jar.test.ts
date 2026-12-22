/** Reading and writing what sites keep, against pages that only have storage. */
import { expect, it } from 'vitest';
import { createSignInJar, type HiddenPage } from './jar';
import { siteKey } from './model';

/** A hidden page that runs what it's given, with storage of its own for each site. */
function pages(broken: string[] = []) {
  const kept = new Map<string, Map<string, string>>();
  let origin = '';
  const page: HiddenPage = {
    on: () => () => {},
    send: async (method, params) => {
      if (method === 'Page.navigate') { const { url } = params as { url: string }; if (url.startsWith('http')) ({ origin } = new URL(url)); return broken.includes(origin) ? { errorText: 'net::ERR_FAILED' } : {}; }
      if (method !== 'Runtime.evaluate') return {};
      const items = kept.get(origin) ?? kept.set(origin, new Map()).get(origin)!;
      const storage = { get length() { return items.size; }, key: (at: number) => [...items.keys()][at], getItem: (name: string) => items.get(name) ?? null, setItem: (name: string, value: string) => { items.set(name, value); }, removeItem: (name: string) => { items.delete(name); } };
      return { result: { value: await new Function('location', 'localStorage', 'indexedDB', `return ${(params as { expression: string }).expression}`)({ origin }, storage, undefined) } };
    },
  };
  return { kept, page };
}
const key = (site: string) => siteKey('item', `https://${site}.example`, 'token');

it('goes on with the other sites when one is skipped or can\'t be reached, and says which', async () => {
  const { kept, page } = pages(['https://broken.example']);
  const jar = createSignInJar({ cookies: { read: async () => [], write: async () => {} }, page: async () => page, skip: host => host === 'home.example' });
  const placed = await jar.write(new Map([[key('home'), 'a'], [key('broken'), 'b'], [key('one'), 'c'], [key('two'), 'd'], [key('three'), null]]));
  expect([...placed]).toEqual([[key('one'), 'c'], [key('two'), 'd'], [key('three'), null]]);
  expect([...kept].map(([origin, items]) => [origin, items.get('token')])).toEqual([['https://one.example', 'c'], ['https://two.example', 'd'], ['https://three.example', undefined]]);
});

it('says a cookie wasn\'t taken when the browser refused it', async () => {
  const cookies: object[] = [];
  const jar = createSignInJar({ page: async () => pages().page, cookies: {
    read: async () => cookies as never,
    write: async sets => { if (sets.some(one => (one as { name: string }).name === 'bad')) throw new Error('Invalid cookie fields'); cookies.push(...sets.map(one => ({ ...one, session: true, expires: -1 }))); },
  } });
  const cookie = (name: string): [string, string] => [['c', '.northwind.example', '/', name, '', ''].join('\n'), JSON.stringify(['v', null, true, true, null])];
  const [good, bad] = [cookie('good'), cookie('bad')];
  expect([...await jar.write(new Map([good, bad]))]).toEqual([[good[0], good[1]], [bad[0], null]]);
});

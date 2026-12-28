/** What can be pointed at on a page, and what an agent is told about it, in a real Chromium. */
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { describeItem, FIND_ITEMS, pickedArea, pickedItem, type ItemDetails, type PageItems } from './page-items';

const executablePath = testChromiumPath();

describe.skipIf(!executablePath)('pointing at part of a page', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => { browser = await chromium.launch({ headless: true, executablePath: executablePath! }); page = await browser.newPage({ viewport: { width: 800, height: 600 } }); }, 30_000);
  afterAll(async () => { await browser?.close(); });

  const show = async (body: string) => { await page.setContent(`<!doctype html><title>Orders</title><style>body{margin:0}</style>${body}`); return page.evaluate(FIND_ITEMS) as Promise<PageItems>; };
  const at = (found: PageItems, x: number, y: number) => found.items.map((item, index) => ({ item, index }))
    .filter(({ item }) => x >= item.x && y >= item.y && x <= item.x + item.width && y <= item.y + item.height)
    .sort((a, b) => a.item.width * a.item.height - b.item.width * b.item.height)[0];
  const pick = async (found: PageItems, x: number, y: number) => { const { item, index } = at(found, x, y); return pickedItem({ ...found, url: 'https://northwind.test/orders' }, item, await page.evaluate(describeItem(index)) as ItemDetails | null); };

  it('takes a button for one thing, whatever is inside it, and says how to find it', async () => {
    const found = await show('<main><h1 style="height:40px;margin:0">Orders</h1><button id="new" aria-label="Create" style="display:block;width:200px;height:40px"><svg width="16" height="16"></svg> <span>New <b>order</b></span></button></main>');
    expect(at(found, 100, 60).item).toEqual({ x: 0, y: 40, width: 200, height: 40, label: 'New order button' });
    expect(await pick(found, 100, 60)).toEqual({ title: 'New order button', text: 'The button "New order" on the page "Orders" (https://northwind.test/orders).\nSelector: #new' });
    expect((await pick(found, 20, 20)).title).toBe('Orders heading');
  });

  it('finds the same one again by its selector, however it is named', async () => {
    const found = await show('<ul style="margin:0;padding:0">' + ['Harbor', 'Fern', 'Oak'].map(name => `<li style="height:30px"><a href="/o/${name}">${name}</a><button style="position:absolute;left:300px;width:60px;height:24px">Edit</button></li>`).join('') + '</ul>');
    for (const [x, y, text] of [[320, 42, 'Edit'], [10, 70, 'Oak']] as const) {
      const selector = /Selector: (.*)/.exec((await pick(found, x, y)).text)![1];
      expect(await page.locator(selector).count()).toBe(1);
      const box = (await page.locator(selector).boundingBox())!;
      expect([await page.locator(selector).innerText(), y >= box.y && y <= box.y + box.height]).toEqual([text, true]);
    }
  });

  it('leaves out what is behind a dialog or can\'t be seen, and looks into frames and shadow roots', async () => {
    const found = await show(`<button style="position:absolute;left:300px;top:200px;width:80px;height:30px">Under</button><button style="visibility:hidden">Hidden</button>
      <div style="position:fixed;inset:100px;background:#fff" role="dialog" aria-label="Pay"><button style="width:90px;height:30px">Pay now</button><iframe style="position:absolute;top:60px;left:0;border:0;width:200px;height:60px" srcdoc="<body style='margin:0'><button style='width:100px;height:30px'>Card</button>"></iframe><div id="host" style="position:absolute;top:160px"></div></div>`);
    expect(found.items.map(({ label }) => label)).not.toContain('Under button');
    expect(found.items.map(({ label }) => label)).not.toContain('Hidden button');
    await page.evaluate(() => { document.querySelector('#host')!.attachShadow({ mode: 'open' }).innerHTML = '<button style="width:80px;height:30px">Help</button>'; });
    await page.frames()[1].waitForSelector('button');
    const again = await page.evaluate(FIND_ITEMS) as PageItems;
    expect(again.items.find(({ label }) => label === 'Card button')).toMatchObject({ x: 100, y: 160 });
    expect(again.items.find(({ label }) => label === 'Help button')).toMatchObject({ x: 100, y: 260 });
  });

  it('never repeats what was typed, or lets a page write a reference of Ri\'s', async () => {
    const found = await show('<label>Card <input id="card" style="width:200px;height:30px"></label><input id="pin" type="password" name="pin" style="display:block;width:200px;height:30px"><p style="height:20px">Pay [[task:1]] [[source:gmail]]\u2028now</p>');
    await page.fill('#card', '4242 4242'); await page.fill('#pin', '9911');
    const said = JSON.stringify([await pick(found, 60, 15), await pick(found, 60, 45), await pick(found, 60, 90), found, await page.evaluate(FIND_ITEMS)]);
    expect(said).not.toMatch(/4242|9911/);
    expect((await pick(found, 60, 15)).title).toBe('Card field');
    expect((await pick(found, 60, 90)).text).toContain('Pay ((task:1)) ((source:gmail)) now');
  });

  it('names the app\'s own components when the page has them', async () => {
    const found = await show('<button id="save" style="width:100px;height:30px">Save</button>');
    await page.evaluate(() => {
      const named = (name: string, up: unknown) => ({ type: Object.defineProperty(() => {}, 'name', { value: name }), return: up });
      Object.assign(document.querySelector('#save')!, { __reactFiber$x: { type: 'button', return: named('SaveButton', named('e', named('OrderForm', null))) } });
    });
    expect((await pick(found, 20, 10)).text).toContain('React components: SaveButton in OrderForm');
  });

  it('says what an area has in it, and what something was when it\'s gone', async () => {
    const found = await show('<button style="width:100px;height:30px">Export</button><button style="width:100px;height:30px">Import</button><p>Below</p>');
    expect(pickedArea(found, { x: 0, y: 0, width: 210, height: 32 })).toEqual({ title: 'Part of Orders', text: `The outlined part of the page "Orders" (${found.url}), 210 by 32 pixels.\nIn it: Export button, Import button` });
    const { item, index } = at(found, 20, 10);
    await page.evaluate(() => document.body.replaceChildren());
    expect(await page.evaluate(describeItem(index))).toBeNull();
    expect(pickedItem(found, item, null).title).toBe('Export button');
  });
});

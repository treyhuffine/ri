/** Adding a photo inside an app's screen: a real sandboxed view, its own file button, and Ri's policy for the frame. */
import { it, expect } from 'vitest';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { chromium } from 'playwright-core';
import http from 'node:http';
import { prepareResource } from '@/lib/mcp-apps/resource';

/**
 * What the app builder's kit does with a photo inside Ri: the person picks it in the view's own file
 * button, the view draws it smaller, and sends it to its app in pieces that fit one tool call (64 KiB).
 */
const guest = `<html><body><input id="photo" type="file" accept="image/*"><script>
let id=0;const pending=new Map();const rpc=(method,params)=>new Promise((resolve,reject)=>{const request=++id;pending.set(request,{resolve,reject});parent.postMessage({jsonrpc:'2.0',id:request,method,params},'*')});
addEventListener('message',event=>{if(event.source!==parent)return;const m=event.data;if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}});
document.getElementById('photo').onchange=async event=>{
  const picture=await createImageBitmap(event.target.files[0]);
  const scale=Math.min(1,800/Math.max(picture.width,picture.height)),canvas=document.createElement('canvas');
  canvas.width=picture.width*scale;canvas.height=picture.height*scale;canvas.getContext('2d').drawImage(picture,0,0,canvas.width,canvas.height);
  const small=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.8));
  const bytes=new Uint8Array(await small.arrayBuffer());let text='';for(const byte of bytes)text+=String.fromCharCode(byte);
  const data=btoa(text),size=48000,parts=Math.ceil(data.length/size);
  for(let part=0;part<parts;part++)await rpc('tools/call',{name:'add_photo_part',arguments:{part,parts,data:data.slice(part*size,(part+1)*size)}});
};
rpc('ui/initialize',{protocolVersion:'2026-01-26',appInfo:{name:'Field Notes',version:'1.0.0'},appCapabilities:{}}).then(()=>parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/initialized',params:{}},'*'));
</script></body></html>`;

it('lets the person add a photo in an app’s own screen, drawn smaller and sent in pieces', async () => {
  const uri = 'ui://field-notes/app';
  const prepared = prepareResource({ contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text: guest }] }, uri, false);
  const require = createRequire(import.meta.url);
  const bundle = await build({ stdin: { contents: `import {AppViewController} from ${JSON.stringify(require.resolve('@ri/mcp-apps-host'))};window.AppViewController=AppViewController;`, resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife', platform: 'browser' });
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', req.url === '/host.js' ? 'text/javascript' : 'text/html');
    res.end(req.url === '/host.js' ? bundle.outputFiles[0].text : '<html><body><div id="view" style="height:400px"></div><script src="/host.js"></script></body></html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true, executablePath: process.env.RI_REVIEW_CHROMIUM });
  try {
    const page = await browser.newPage();
    const parts: { part: number; parts: number; data: string }[] = [];
    await page.exposeFunction('received', (part: (typeof parts)[number]) => { parts.push(part); });
    await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
    await page.evaluate(async (resource) => {
      const state = window as unknown as { AppViewController: new (...args: unknown[]) => { open(...args: unknown[]): Promise<void> }; received(part: unknown): Promise<void> };
      const controller = new state.AppViewController(document.getElementById('view'), {
        call: async (_name: string, args: unknown) => { await state.received(args); return { content: [] }; },
        context: async () => {}, navigate: () => {}, externalLink: () => {}, error: () => {},
      });
      await controller.open(resource, { id: 'view-1', packageDigest: resource.digest, path: '/', query: {}, theme: 'light', initialData: null, mcp: { input: {}, result: { content: [] } } });
    }, prepared);
    const noise = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).jpeg().toBuffer();
    const chooser = page.waitForEvent('filechooser', { timeout: 15_000 });
    await page.frameLocator('iframe').frameLocator('iframe').locator('#photo').click();
    await (await chooser).setFiles({ name: 'page.jpg', mimeType: 'image/jpeg', buffer: noise });
    await expect.poll(() => parts.length && parts.length === parts[0].parts, { timeout: 15_000 }).toBe(true);
    expect(parts.length).toBeGreaterThan(1);
    expect(Math.max(...parts.map((part) => JSON.stringify(part).length))).toBeLessThan(64 * 1024);
    const photo = await sharp(Buffer.from(parts.sort((a, b) => a.part - b.part).map((part) => part.data).join(''), 'base64')).metadata();
    expect(photo).toMatchObject({ format: 'jpeg', width: 800, height: 600 });
  } finally { await browser.close(); await new Promise<void>((resolve) => server.close(() => resolve())); }
}, 60_000);

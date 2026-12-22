/**
 * A little site for tests that browse: the pages that break a remote browser.
 * It listens on this computer, where a person may browse and an agent may not.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const page = (title: string, body: string, head = '') => `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>
<link rel="icon" href="/icon.svg"><meta name="viewport" content="width=device-width">
<style>*{box-sizing:border-box}body{margin:0;padding:24px;font:16px/1.5 sans-serif;background:#fff}input,textarea,button{font:inherit;display:block;width:260px;height:40px;margin:0 0 16px}</style>${head}${body}</html>`;

const PAGES: Record<string, string> = {
  '/': page('Northwind', '<h1>Northwind</h1><p><a href="/login">Sign in</a></p>'),
  '/login': page('Sign in', `<form onsubmit="event.preventDefault();document.title='Signed in as '+email.value">
    <input id="email" aria-label="Email" autofocus><input id="password" type="password" aria-label="Password"><button>Continue</button></form>`),
  '/keys': page('Keys', `<textarea id="box" aria-label="Notes" style="height:120px"></textarea><input id="tick" type="checkbox" aria-label="Agree" style="width:20px">
    <script>window.keys=[];addEventListener('keydown',e=>keys.push(e.key))</script>`),
  '/clicks': page('0', `<button id="more" onclick="document.title=String(++window.n)">More</button><script>window.n=0</script>`),
  '/confirm': page('Confirm', `<button id="ask" onclick="document.title=confirm('Delete the plan?')?'Deleted':'Kept'">Delete</button>
    <button id="name" onclick="document.title='Hello '+prompt('Your name?','Sam')">Name</button>`),
  // Each letter changes the address without loading anything, as search pages do.
  '/search': page('Search', `<input id="q" aria-label="Search" autofocus oninput="history.replaceState(null,'','/search?q='+encodeURIComponent(this.value))">`),
  '/freeze': page('Freeze', `<button id="freeze" onclick="document.title='Working';setTimeout(()=>{const end=Date.now()+(+new URLSearchParams(location.search).get('ms')||20000);while(Date.now()<end);document.title='Back'},50)">Work</button>`),
  '/long': page('Long', '<p>Review the plan before Thursday.</p>'.repeat(300)),
  '/still': page('Still', '<h1>Nothing moves here</h1>'),
  '/plan': page('Plan', `<select id="team" aria-label="Team" style="width:260px;height:40px" onchange="document.title='Chose '+this.value"><option>Design</option><optgroup label="Far away"><option>Research</option><option disabled>Sales</option></optgroup></select>`),
  // Something big always moves, as on a page with a video, and the rest arrives later.
  '/moving': page('Moving', `<select id="team" aria-label="Team" style="display:none;width:260px;height:40px" onchange="document.title='Chose '+this.value"><option>Design</option><option>Research</option></select>
    <div id="film" style="width:400px;height:300px"></div><script>(function draw(){film.style.background='hsl('+performance.now()/5%360+' 80% 50%)';requestAnimationFrame(draw)})();setTimeout(()=>{team.style.display='block'},3000)</script>`),
  '/files': page('Files', `<a href="data:text/plain,The%20plan" download="plan.txt" style="display:block;height:40px">Save the plan</a>`),
  '/popup': page('Popup', `<button id="open" onclick="window.open('/still')">Open</button>`),
};

export interface TestSite {
  origin: string;
  /** Let every page that was held back finish. */
  release: () => void;
  close: () => Promise<void>;
}

export async function startTestSite(): Promise<TestSite> {
  const held = new Set<http.ServerResponse>();
  const release = () => { for (const res of held) res.end(page('Slow', '<p>Here at last</p>')); held.clear(); };
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    if (pathname === '/icon.svg') return void res.writeHead(200, { 'content-type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#2457d6"/></svg>');
    const body = PAGES[pathname];
    if (pathname === '/slow') {
      // The address answers and the page never comes, until it's let go.
      held.add(res);
      res.on('close', () => held.delete(res));
      return;
    }
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body ?? page('Missing', '<p>Nothing here</p>'));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    release,
    close: async () => { release(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); },
  };
}

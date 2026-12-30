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
  '/passkey': page('Sign in', `<button onclick="navigator.credentials.get({publicKey:{challenge:new Uint8Array(32)}}).catch(error=>{document.title=error.name})">Sign in with a passkey</button>`),
  '/keys': page('Keys', `<textarea id="box" aria-label="Notes" style="height:120px"></textarea><input id="tick" type="checkbox" aria-label="Agree" style="width:20px">
    <script>window.keys=[];addEventListener('keydown',e=>keys.push(e.key))</script>`),
  '/clicks': page('0', `<button id="more" onclick="document.title=String(++window.n)">More</button><script>window.n=0</script>`),
  '/confirm': page('Confirm', `<button id="ask" onclick="document.title=confirm('Delete the plan?')?'Deleted':'Kept'">Delete</button>
    <button id="name" onclick="document.title='Hello '+prompt('Your name?','Sam')">Name</button>`),
  // It asks again as soon as it's answered.
  '/twice': page('Twice', `<button onclick="document.title=confirm('Archive the plan?')&&confirm('Delete everything?')?'All gone':'Kept'">Archive</button>`),
  // What's at the top left on a phone isn't what's there on a laptop.
  '/layout': page('Layout', `<button id="save" onclick="document.title='Saved '+ ++window.n">Save</button><button id="delete" onclick="document.title='Deleted'">Delete</button><script>window.n=0</script>`,
    '<style>body{display:flex;flex-direction:column}@media(min-width:600px){#delete{order:-1}}</style>'),
  // Each letter changes the address without loading anything, as search pages do.
  '/search': page('Search', `<input id="q" aria-label="Search" autofocus oninput="history.replaceState(null,'','/search?q='+encodeURIComponent(this.value))">`),
  '/freeze': page('Freeze', `<button id="freeze" onclick="document.title='Working';setTimeout(()=>{const end=Date.now()+(+new URLSearchParams(location.search).get('ms')||20000);while(Date.now()<end);document.title='Back'},50)">Work</button>`),
  // Stuck from the moment it opens, every time.
  '/stuck': page('Stuck', '<script>for(;;);</script>'),
  '/long': page('Long', '<p>Review the plan before Thursday.</p>'.repeat(300)),
  '/members': page('Members', '<h1>Welcome in</h1>'),
  '/members/team': page('Team', '<h1>The team</h1>'),
  // A quiet button, and a row at the very edge that lights up, as in most apps.
  '/quiet': page('Quiet', `<nav id="row" style="position:absolute;left:0;top:0;width:200px;height:32px;padding:4px">Inbox and other plans</nav><button>Edit</button><p id="words" style="position:absolute;top:320px;left:300px;width:400px">Review the plan before Thursday and send it to the whole team.</p>`,
    '<style>button{position:absolute;left:100px;top:100px;width:auto;height:32px;padding:0 14px;border:0;background:#fff;color:#4b5563}button:hover,#row.on{background:#e5e7eb;color:#111827}</style>'),
  '/still': page('Still', '<h1>Nothing moves here</h1>'),
  '/plan': page('Plan', `<select id="team" aria-label="Team" style="width:260px;height:40px" onchange="document.title='Chose '+this.value"><option>Design</option><optgroup label="Far away"><option>Research</option><option disabled>Sales</option></optgroup></select>`),
  // Something big always moves, as on a page with a video, and the rest arrives later.
  '/moving': page('Moving', `<select id="team" aria-label="Team" style="display:none;width:260px;height:40px" onchange="document.title='Chose '+this.value"><option>Design</option><option>Research</option></select>
    <div id="film" style="width:400px;height:300px"></div><script>(function draw(){film.style.background='hsl('+performance.now()/5%360+' 80% 50%)';requestAnimationFrame(draw)})();setTimeout(()=>{team.style.display='block'},3000)</script>`),
  '/files': page('Files', `<a href="data:text/plain,The%20plan" download="plan.txt" style="display:block;height:40px">Save the plan</a>`),
  // The dropdown scrolls away, and buttons that matter come where it was.
  '/rows': page('Rows', `<select id="team" aria-label="Team" style="width:800px;height:40px"><option>Design</option><option>Research</option></select><div style="height:176px"></div>
    ${Array.from({ length: 60 }, (_, row) => `<div style="display:flex;justify-content:space-between;width:800px;height:40px"><button style="width:300px" onclick="document.title='Open ${row}'">Open ${row}</button><button style="width:400px" onclick="document.title='Delete ${row}'">Delete ${row}</button></div>`).join('')}`),
  // Each letter costs it something, as in a big document.
  '/document': page('Document', `<textarea id="body" aria-label="Body" onkeydown="const end=performance.now()+30;while(performance.now()<end);"></textarea><input id="search" aria-label="Search">`),
  // Too busy to answer for a while once the pointer reaches the button.
  '/heavy': page('Heavy', `<button onmousemove="if(!window.hit){hit=1;const end=Date.now()+14000;while(Date.now()<end);setTimeout(()=>{document.title=window.paid?'Paid':'Ready'},1000)}" onclick="paid=1">Pay</button>`),
  // Opens something nobody asked for, and has a link that opens a tab the usual way.
  '/nag': page('Nag', `<a href="/login" target="_blank" rel="noopener" style="display:block;height:40px">Sign in</a>
    <a href="/slow" target="_blank" rel="noopener" onclick="setTimeout(()=>{location.href='/still?after'},300)" style="display:block;height:40px">Get the statement</a>
    <select aria-label="Open" onchange="window.open('/still')" style="display:block;width:260px;height:40px"><option>Pick one</option><option>Help</option></select><script>setTimeout(()=>window.open('/still'),600);setInterval(()=>{if(navigator.userActivation.hasBeenActive)document.title='Touched'},50)</script>`),
  '/report': page('Report', `<a href="/report.txt" style="display:block;height:40px">Get the report</a>`),
  // Asks for files the way most sites do, from a button of its own. It says what it got.
  '/attach': page('Attach', `<button onclick="one.click()">Attach a file</button><button onclick="many.click()">Attach photos</button><button onclick="folder.click()">Attach a folder</button>
    <div id="zone" style="width:400px;height:200px;background:#eee">Drop files here</div>
    <input id="one" type="file" accept=".pdf,text/plain" hidden><input id="many" type="file" accept="image/*" multiple hidden><input id="folder" type="file" webkitdirectory hidden>
    <script>async function got(files){document.title='Got '+(await Promise.all([...files].map(async f=>f.name+' '+f.size+' '+(f.size<99?await f.text():'')))).join('|')}
    for(const input of document.querySelectorAll('input'))input.onchange=()=>got(input.files);
    zone.ondragover=e=>e.preventDefault();zone.ondrop=e=>{e.preventDefault();got(e.dataTransfer.files)}</script>`),
  // Never on the page itself, as in many players. It asks what a page may do about its own sound, too.
  '/tone': page('Tone', `<button onclick="tone.paused?tone.play():tone.pause()">Play</button><iframe style="display:none"></iframe>
    <script>window.tone=new Audio('/tone.wav');tone.loop=true;tone.onplay=()=>document.title='Playing';tone.onpause=()=>document.title='Paused';
    window.canCapture=()=>[window,frames[0]].map(world=>typeof world.navigator.mediaDevices.getDisplayMedia)</script>`),
  '/export': page('Export', `<a href="/export.bin" style="display:block;height:40px">Export everything</a>`),
  '/writes': page('Writes', `<button onclick="const other=window.open('');other.document.write('<title>Receipt</title><h1>Paid</h1>');other.document.close()">Receipt</button><button onclick="window.open('').document.write('<h1>Untitled</h1>')">Note</button>`),
  '/popup': page('Popup', `<button id="open" onclick="window.open('/still')">Open</button>`),
};

/** Two seconds of A, in stereo. */
const TONE = (() => {
  const rate = 48_000, frames = rate * 2;
  const wav = Buffer.alloc(44 + frames * 4);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + frames * 4, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 4, 28); wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(frames * 4, 40);
  for (let at = 0; at < frames; at++) for (const channel of [0, 1]) wav.writeInt16LE(Math.round(Math.sin((at / rate) * 440 * 2 * Math.PI) * 12_000), 44 + at * 4 + channel * 2);
  return wav;
})();

export interface TestSite {
  origin: string;
  /** Let every page that was held back finish. */
  release: () => void;
  close: () => Promise<void>;
}

export async function startTestSite(): Promise<TestSite> {
  const held = new Map<http.ServerResponse, string>();
  const release = () => {
    for (const [res, pathname] of held) {
      if (pathname === '/report.txt') res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="report.txt"' }).end('All good');
      else if (pathname === '/export.bin') res.end(Buffer.alloc(200_000, 2));
      // Kept nowhere, so opening it again means waiting again.
      else res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end(page('Slow', '<p>Here at last</p>'));
    }
    held.clear();
  };
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    if (pathname === '/icon.svg') return void res.writeHead(200, { 'content-type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#2457d6"/></svg>');
    // Asks who they are in the browser's own box, before it shows anything. Sam's password is "plan".
    if (pathname.startsWith('/members') && req.headers.authorization !== `Basic ${Buffer.from('sam:plan').toString('base64')}`) {
      return void res.writeHead(401, { 'www-authenticate': 'Basic realm="Members"', 'content-type': 'text/html' }).end(page('Not yet', '<p>Members only</p>'));
    }
    const body = PAGES[pathname];
    if (pathname === '/slow' || pathname === '/report.txt') {
      // The address answers and the page never comes, until it's let go.
      held.set(res, pathname);
      res.on('close', () => held.delete(res));
      return;
    }
    if (pathname === '/tone.wav') return void res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': TONE.length }).end(TONE);
    if (pathname === '/export.bin') {
      // Half of it now, and the rest once it's let go.
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="export.bin"', 'content-length': 400_000 });
      res.write(Buffer.alloc(200_000, 1));
      held.set(res, pathname);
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

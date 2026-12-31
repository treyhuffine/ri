/**
 * Serves the Vite interface from the Home's own server, in front of Next
 * (docs/vite-interface.md). Next still answers everything else: the API,
 * sign-in for other apps, and every page in a browser that didn't choose this.
 *
 *   /interface                  A plain page that picks the interface for this browser. It
 *                               needs no script, so it works when an interface draws nothing.
 *   /_interface/<build>/…       A build's files. They never change, so browsers keep them.
 *   /_interface/own-<id>/…      The files of a version of the owner's own (`own-interface.ts`).
 *   any page                    The document, in a browser that chose it.
 */
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { createGzip, gzipSync } from 'node:zlib';
import { APP_NAME, PAGE_DESCRIPTION, PAGE_THEME_COLOR } from '@/constants/app';
import { FAILED_ATTRIBUTE, PAGE_CONTEXT_ID, START_HELP_ID, STARTED_ATTRIBUTE, type PageContext } from '@/interface/page-context';
import { routeFor } from '@/interface/routes';
import { permitsCookieMutation } from '@/lib/auth/request-origin';
import { APPEARANCE_SCRIPT } from '@/lib/client/appearance-script';
import { BUILD_ID, FILE_NAME, interfaceFolder, readInterfaceBuild, type InterfaceBuild } from './interface-build';
import { addOwn, connectLive, findOwn, listOwn, livePath, livePort, MAX_NAME, OWN_ID, readOwn, removeOwn, sendLive, type OwnInterface, type OwnState } from './own-interface';

const CHOICE_PATH = '/interface';
const FILES_PATH = '/_interface/';
const CHOICE_COOKIE = 'ri_interface';
const YEAR_SECONDS = 31_536_000;
/** Next's own header for a page, so neither interface's is ever kept. */
const NEVER_KEPT = 'private, no-cache, no-store, max-age=0, must-revalidate';

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wasm': 'application/wasm',
};
const COMPRESSED = new Set(['.js', '.css', '.svg', '.ttf', '.wasm']);

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ESCAPES[character]);
/** JSON that can't close the script element holding it. */
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** `vite`, a version of the owner's own, or null for the standard one. */
function chosen(request: IncomingMessage): string | null {
  const value = request.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${CHOICE_COOKIE}=`))?.slice(CHOICE_COOKIE.length + 1);
  return value === 'vite' || (value && OWN_ID.test(value)) ? value : null;
}

const headersOf = (request: IncomingMessage) => ({
  get(name: string) { const value = request.headers[name.toLowerCase()]; return Array.isArray(value) ? value.join(', ') : value ?? null; },
});

/** A page changes nothing by itself, but a version of the owner's own acts as them. So only their own sign-in adds one or loads it. */
async function isOwner(request: IncomingMessage): Promise<boolean> {
  const { pageViewerKey } = await import('@/lib/auth/page-key');
  return pageViewerKey(headersOf(request))?.scope === 'viewer';
}

/** Whether the page that asks is one of this Home's. */
function fromHere(request: IncomingMessage): boolean {
  const headers = new Headers();
  for (const name of ['origin', 'host', 'sec-fetch-site', 'x-forwarded-proto']) if (typeof request.headers[name] === 'string') headers.set(name, request.headers[name]);
  return permitsCookieMutation(new Request(`http://localhost${CHOICE_PATH}`, { method: 'POST', headers }));
}

const takesGzip = (request: IncomingMessage) => /\bgzip\b/.test(String(request.headers['accept-encoding'] ?? ''));

function sendHtml(request: IncomingMessage, response: ServerResponse, html: string, headers: Record<string, string> = {}) {
  const zipped = takesGzip(request);
  const body = zipped ? gzipSync(html) : Buffer.from(html);
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': NEVER_KEPT,
    Vary: 'Cookie, Accept-Encoding', ...(zipped ? { 'Content-Encoding': 'gzip' } : {}), ...headers,
  });
  response.end(request.method === 'HEAD' ? undefined : body);
}

function redirect(response: ServerResponse, status: 303 | 307, location: string, headers: Record<string, string> = {}) {
  response.writeHead(status, { Location: location, 'Cache-Control': NEVER_KEPT, ...headers }).end();
}

function notFound(response: ServerResponse) {
  response.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Not found');
}

/** One file of one build, `<build>/<file>`. Names are flat, so a path can't leave the build's folder. */
async function sendFile(request: IncomingMessage, response: ServerResponse, folder: string, asked: string, kept: 'public' | 'private') {
  const [build, name, ...rest] = asked.split('/');
  const extension = path.extname(name ?? '');
  if (rest.length || !BUILD_ID.test(build) || !name || !FILE_NAME.test(name) || !TYPES[extension]) return notFound(response);
  const file = path.join(/* turbopackIgnore: true */ folder, build, name);
  const size = await fs.promises.stat(file).then(found => found.isFile() ? found.size : null, () => null);
  if (size === null) return notFound(response);
  // Gone while the disk answered, so nothing would close the file again.
  if (response.destroyed) return;
  const zipped = COMPRESSED.has(extension) && takesGzip(request);
  response.writeHead(200, {
    'Content-Type': TYPES[extension], 'Cache-Control': `${kept}, max-age=${YEAR_SECONDS}, immutable`, 'X-Content-Type-Options': 'nosniff',
    ...(COMPRESSED.has(extension) ? { Vary: 'Accept-Encoding' } : {}),
    ...(zipped ? { 'Content-Encoding': 'gzip' } : { 'Content-Length': size }),
  });
  if (request.method === 'HEAD') { response.end(); return; }
  const source = fs.createReadStream(file);
  // The browser went away, or the disk did. Either way there's no one to tell.
  source.on('error', () => response.destroy());
  response.on('close', () => source.destroy());
  if (zipped) source.pipe(createGzip()).pipe(response);
  else source.pipe(response);
}

/** First in the page, since a stylesheet can fail before anything below it is read. */
const NOTICE_FAILURES = `<script>addEventListener('error',function(event){var file=event.target;if(file.tagName==='SCRIPT'||file.rel==='stylesheet'){document.documentElement.setAttribute('${FAILED_ATTRIBUTE}','');var help=document.getElementById('${START_HELP_ID}');if(help)help.hidden=false}},true)</script>`;

const BAR = 'position:fixed;inset:auto 0 0;z-index:2147483647;padding:16px 16px calc(16px + env(safe-area-inset-bottom));background:#fff;color:#111;border-top:1px solid #bbb;font:14px/1.5 system-ui,sans-serif';
const BAR_LINK = 'color:#1552b5';

/** Shown when the interface failed to load or stopped, or is slow to start. In the page, not in the interface. */
const START_HELP = `<div id="${START_HELP_ID}" hidden style="${BAR}">
${APP_NAME} couldn’t open this page yet. <a href="" style="${BAR_LINK}">Try again</a>, or <a href="${CHOICE_PATH}" style="${BAR_LINK}">choose the standard interface</a>.</div>
<script>(function(){var page=document.documentElement,help=document.getElementById('${START_HELP_ID}');if(page.hasAttribute('${FAILED_ATTRIBUTE}'))help.hidden=false;setTimeout(function(){if(!page.hasAttribute('${STARTED_ATTRIBUTE}'))help.hidden=false},20000)})()</script>`;

/**
 * Names the version on screen, and leads to the page that changes it. The Home
 * writes it rather than the interface, so it's there whatever an agent did to
 * that version, and in the desktop app, which has no address bar.
 */
const nameLabel = ({ name }: OwnInterface) => `<a href="${CHOICE_PATH}" aria-label="${escapeHtml(`This is ${name}, your own version of ${APP_NAME}. Choose an interface`)}" style="position:fixed;top:env(safe-area-inset-top);left:calc(50% + 20px);z-index:2147483646;max-width:30vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:0 8px 2px;border-radius:0 0 6px 6px;background:#1552b5;color:#fff;font:600 10px/16px system-ui,sans-serif;text-decoration:none;-webkit-app-region:no-drag">${escapeHtml(name)}</a>`;

/** Why the version this browser chose isn't the one on screen. */
const explain = (why: string) => `<div role="status" style="${BAR}"><button type="button" onclick="this.parentNode.remove()" style="float:right;margin-left:12px;font:inherit">Close</button>
This is ${APP_NAME}’s built-in interface. ${escapeHtml(why)} <a href="${CHOICE_PATH}" style="${BAR_LINK}">Choose an interface</a></div>`;

/** What draws the page: a build's files, or whatever a live server asks the page to load. */
interface Source { head: string; loading: string; around: string }

function builtSource(build: InterfaceBuild & { id: string }, page: keyof typeof build.pages, files: string, around: string): Source {
  const at = (file: string) => `${files}${build.id}/${file}`;
  const own = build.pages[page];
  return {
    head: `${[...build.css, ...(own?.css ?? [])].map(file => `<link rel="stylesheet" href="${at(file)}">`).join('')}
${[...build.js, ...(own?.js ?? [])].filter(file => file !== build.entry).map(file => `<link rel="modulepreload" href="${at(file)}">`).join('')}
<script type="module" src="${at(build.entry)}"></script>`,
    loading: page === 'dashboard' ? build.loading : '',
    around,
  };
}

function document(source: Source, attributes: Record<string, string | undefined>, context: PageContext): string {
  const html = Object.entries(attributes).filter(([, value]) => value !== undefined).map(([name, value]) => ` ${name}="${escapeHtml(value!)}"`).join('');
  return `<!DOCTYPE html><html lang="en" class="dark"${html}><head><meta charset="utf-8">
<script id="ri-appearance">${APPEARANCE_SCRIPT}</script>
${NOTICE_FAILURES}
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="${PAGE_THEME_COLOR}">
<title>${APP_NAME}</title>
<meta name="description" content="${escapeHtml(PAGE_DESCRIPTION)}">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${APP_NAME}">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<link rel="icon" href="/favicon.ico" sizes="48x48" type="image/x-icon">
<link rel="icon" href="/icon.svg" sizes="any" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-icon.png" sizes="180x180" type="image/png">
${source.head}
</head><body class="antialiased"><div id="root" style="display:contents">${source.loading}</div>
<script id="${PAGE_CONTEXT_ID}" type="application/json">${scriptJson(context)}</script>
${START_HELP}${source.around}</body></html>`;
}

interface Choices {
  now: string | null;
  trial: boolean;
  /** Null where nobody is signed in as the owner, who alone has versions of their own. */
  own: { entry: OwnInterface; state: OwnState }[] | null;
  team: boolean;
  /** The folder and name to add, from a link or a form that couldn't. */
  adding: { folder: string; name: string; problem?: string } | null;
}

/** Nothing on it runs, and no other page can show it in a frame to have its buttons pressed. */
const CHOICE_HEADERS = { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" };

function choicePage({ now, trial, own, team, adding }: Choices): string {
  const card = (title: string, about: string, value: string, { used = 'In use here', more = '' } = {}) => `<section><h2>${escapeHtml(title)}</h2>${about}
<form method="post"><input type="hidden" name="use" value="${value}"><button${(now ?? 'standard') === value ? ` disabled>${used}` : '>Use this one'}</button></form>${more}</section>`;
  const add = `<section><h2>Add your own version</h2>
<p>A folder on this ${APP_NAME}’s computer with a copy of ${APP_NAME}’s interface that you or an agent changed. The rest of ${APP_NAME} stays as it is.</p>
${adding?.problem ? `<p role="alert"><strong>${escapeHtml(adding.problem)}</strong></p>` : ''}<form method="post"><label>Folder<input name="add" required autocapitalize="none" autocomplete="off" spellcheck="false" value="${escapeHtml(adding?.folder ?? '')}"></label>
<label>Name<input name="name" maxlength="${MAX_NAME}" autocomplete="off" value="${escapeHtml(adding?.name ?? '')}"></label>
<p><strong>Add only a folder you trust.</strong> It can do everything you can do in ${APP_NAME}, and so can whoever changes that folder later.</p><button>Add and use it</button></form></section>`;
  const mine = (own ?? []).map(({ entry, state }) => card(entry.name,
    `<p>${escapeHtml(state.shows === 'live' ? 'Live. A change to its code shows as soon as it’s saved.' : state.shows === 'build' ? 'Shows its last build.' : state.why)}</p><p><code>${escapeHtml(entry.folder)}</code></p>`,
    entry.id, {
      ...(state.shows === 'nothing' ? { used: 'Chosen here' } : {}),
      more: `<form method="post"><input type="hidden" name="remove" value="${entry.id}"><button>Remove</button></form>`,
    })).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${APP_NAME} interface</title>
<style>:root{color-scheme:light dark}body{max-width:34rem;margin:0 auto;padding:3rem 1.25rem;font:16px/1.5 system-ui,sans-serif}h1{font-size:1.4rem}h2{font-size:1rem;margin:0}section{margin:1rem 0;padding:1rem;border:1px solid #8886;border-radius:12px}form{display:inline-block;margin:0 .5rem .25rem 0}label{display:block;margin:.5rem 0}input:not([type=hidden]){display:block;box-sizing:border-box;width:100%;font:inherit;padding:.4rem .6rem}section>form:has(label){display:block;margin:0}p{margin:.35rem 0 .8rem}code{font-size:.85rem;overflow-wrap:anywhere}button{font:inherit;padding:.4rem .9rem}</style></head><body>
<h1>Choose ${APP_NAME}’s interface</h1><p>This changes this browser only. Your chats, tasks, and notes stay the same.</p>
${own && adding ? add : ''}
${card('Standard', `<p>The interface ${APP_NAME} opens with.</p>`, 'standard')}
${trial ? card('Trial', '<p>The same screens, built a new way. If something looks wrong, come back to this page.</p>', 'vite') : `<p>This copy of ${APP_NAME} has no trial interface.</p>`}
${mine}${own && !adding ? add : ''}${own || team ? '' : `<p>To use a version of your own, open ${APP_NAME} and sign in with this browser first, then come back to this page.</p>`}
<p><a href="/">Open ${APP_NAME}</a></p></body></html>`;
}

export interface InterfaceHandler {
  /** Answers a request that's an interface's, or says it isn't. */
  answer: (request: IncomingMessage, response: ServerResponse, pathname: string) => Promise<boolean> | false;
  /** Takes a connection that's a live version's, or says it isn't. */
  connect: (request: IncomingMessage, socket: Duplex, head: Buffer, pathname: string) => boolean;
}

/**
 * This installation's own build is read once, as Next reads its own, so one made
 * while this server runs changes nothing until it starts again. A version of the
 * owner's own is read for each page, so a new build shows on the next one.
 */
export function createInterfaceHandler(repo: string): InterfaceHandler {
  const build = readInterfaceBuild(repo);
  const folder = interfaceFolder(repo);

  const choices = async (request: IncomingMessage, adding: Choices['adding']): Promise<string> => {
    const team = (await import('@/lib/home/authority')).showsTeam();
    const own = !team && await isOwner(request) ? await Promise.all(listOwn().map(async entry => ({ entry, state: await readOwn(entry) }))) : null;
    const now = chosen(request);
    // A link to one that's here already needs no form. Its card has the button.
    const here = !adding?.problem && own?.some(({ entry }) => entry.folder === adding?.folder);
    return choicePage({ now: now === 'vite' && !build ? null : now, trial: !!build, own, team, adding: here ? null : adding });
  };

  const choose = async (request: IncomingMessage, response: ServerResponse) => {
    if (request.method === 'GET' || request.method === 'HEAD') {
      const asked = new URL(request.url!, 'http://localhost').searchParams;
      const suggested = asked.get('folder');
      return sendHtml(request, response, await choices(request, suggested ? { folder: suggested, name: asked.get('name') ?? '' } : null), CHOICE_HEADERS);
    }
    if (request.method !== 'POST') { response.writeHead(405, { Allow: 'GET, HEAD, POST' }).end(); return; }
    // Another site can't pick for this browser.
    if (!fromHere(request)) { response.writeHead(403).end(); return; }
    let body = '';
    for await (const chunk of request) { body += chunk; if (body.length > 8192) { response.writeHead(413).end(); return; } }
    const form = new URLSearchParams(body);
    const remember = (value: string | null) => redirect(response, 303, '/', { 'Set-Cookie': `${CHOICE_COOKIE}=${value ?? ''}; Path=/; Max-Age=${value ? YEAR_SECONDS : 0}; SameSite=Lax; HttpOnly` });
    const [add, remove, wanted] = [form.get('add'), form.get('remove'), form.get('use')];
    if (add === null && remove === null && !OWN_ID.test(wanted ?? '')) return remember(wanted === 'vite' ? 'vite' : null);
    if (!await isOwner(request)) return redirect(response, 303, CHOICE_PATH);
    if (add !== null) {
      const added = addOwn(add, form.get('name') ?? '');
      if (typeof added !== 'string') return remember(added.id);
      return sendHtml(request, response, await choices(request, { folder: add, name: form.get('name') ?? '', problem: added }), CHOICE_HEADERS);
    }
    if (remove !== null) { removeOwn(remove); return redirect(response, 303, CHOICE_PATH); }
    return findOwn(wanted!) ? remember(wanted) : redirect(response, 303, CHOICE_PATH);
  };

  /** What this browser's choice comes to for one page. Null leaves the page to Next. */
  const sourceFor = async (request: IncomingMessage, choice: string, page: keyof InterfaceBuild['pages'], personal: boolean): Promise<Source | null> => {
    const builtIn = (around = '') => build && builtSource(build, page, FILES_PATH, around);
    // A team's pages are the team's, so they keep the interface everyone in it has.
    if (choice === 'vite' || !personal || !await isOwner(request)) return builtIn();
    const own = findOwn(choice);
    if (!own) return builtIn(explain('The version this browser chose isn’t on this Ri’s list.'));
    const state = await readOwn(own);
    if (state.shows === 'nothing') return builtIn(explain(`“${own.name}” can’t open. ${state.why}`));
    return state.shows === 'live' ? { head: state.head, loading: '', around: nameLabel(own) } : builtSource(state.build, page, `${FILES_PATH}${own.id}/`, nameLabel(own));
  };

  const page = async (request: IncomingMessage, response: ServerResponse, pathname: string, choice: string): Promise<boolean> => {
    const [{ showsTeam }, { documentContext, spacePageFor }] = await Promise.all([import('@/lib/home/authority'), import('@/lib/home/document-context')]);
    const team = showsTeam();
    const route = routeFor(pathname, team);
    if (!route) return false;
    if ('redirect' in route) { redirect(response, 307, route.redirect); return true; }
    const source = await sourceFor(request, choice, route.page, !team && !route.space);
    if (!source) return false;
    const space = route.space ? spacePageFor(route.space) : null;
    const { initialHomeContext, attributes } = await documentContext(headersOf(request), { team, space });
    sendHtml(request, response, document(source, attributes, { team, space, initialHomeContext }));
    return true;
  };

  const file = async (request: IncomingMessage, response: ServerResponse, pathname: string) => {
    const asked = pathname.slice(FILES_PATH.length);
    const id = asked.split('/', 1)[0];
    if (!OWN_ID.test(id)) return sendFile(request, response, folder, asked, 'public');
    const own = await isOwner(request) ? findOwn(id) : null;
    if (!own) return notFound(response);
    if (!pathname.startsWith(livePath(id))) return sendFile(request, response, interfaceFolder(own.folder), asked.slice(id.length + 1), 'private');
    const port = livePort(own.folder);
    return port ? sendLive(request, response, port) : notFound(response);
  };

  return {
    answer(request, response, pathname) {
      const reading = request.method === 'GET' || request.method === 'HEAD';
      if (pathname.startsWith(FILES_PATH)) return reading ? file(request, response, pathname).then(() => true) : false;
      if (pathname === CHOICE_PATH) return choose(request, response).then(() => true);
      const choice = chosen(request);
      // A tab still on Next's interface asks for a page's data at the page's own address.
      if (!choice || !reading || request.headers.rsc !== undefined) return false;
      return page(request, response, pathname, choice);
    },
    connect(request, socket, head, pathname) {
      const id = pathname.slice(FILES_PATH.length).split('/', 1)[0];
      if (!pathname.startsWith(FILES_PATH) || !OWN_ID.test(id) || pathname !== livePath(id)) return false;
      void (async () => {
        const own = fromHere(request) && await isOwner(request) ? findOwn(id) : null;
        const port = own && livePort(own.folder);
        if (port) connectLive(request, socket, head, port);
        else socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      })().catch(() => socket.destroy());
      return true;
    },
  };
}

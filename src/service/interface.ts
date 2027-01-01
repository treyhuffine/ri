/**
 * Serves Ri's screens from the Home's own server, in front of Next
 * (docs/vite-interface.md). Next still answers everything else: the API,
 * sign-in for other apps, and every page in a browser that chose the previous
 * interface.
 *
 *   /interface                  A plain page that picks the interface for this browser, for when
 *                               an interface can't show Settings (`interface-page.ts`).
 *   /_interface/<build>/…       A build's files. They never change, so browsers keep them.
 *   /_interface/own-<id>/…      The files of a version of the owner's own (`own-interface.ts`).
 *   any page                    The document.
 */
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { createGzip, gzipSync } from 'node:zlib';
import { APP_NAME, PAGE_DESCRIPTION, PAGE_THEME_COLOR } from '@/constants/app';
import { FAILED_ATTRIBUTE, PAGE_CONTEXT_ID, START_HELP_ID, type PageContext } from '@/interface/page-context';
import { outlineFor } from '@/interface/outlines';
import { routeFor } from '@/interface/routes';
import { permitsCookieMutation } from '@/lib/auth/request-origin';
import { APPEARANCE_SCRIPT } from '@/lib/client/appearance-script';
import { INTERFACE_COOKIE, interfaceFrom } from '@/lib/client/interface-choice';
import { BUILD_ID, FILE_NAME, interfaceFolder, readInterfaceBuild, readOutline, type InterfaceBuild } from './interface-build';
import { CHOICE_PATH, choicePage, escapeHtml, PAGE_COLOR, START_HELP, type Choices } from './interface-page';
import { addOwn, connectLive, describeOwn, findOwn, livePath, livePort, nameOf, OWN_ID, readOwn, sendLive } from './own-interface';

const FILES_PATH = '/_interface/';
const YEAR_SECONDS = 31_536_000;
/** Next's own header for a page, so neither interface's is ever kept. */
const NEVER_KEPT = 'private, no-cache, no-store, max-age=0, must-revalidate';

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wasm': 'application/wasm',
};
const COMPRESSED = new Set(['.js', '.css', '.svg', '.ttf', '.wasm']);

/** JSON that can't close the script element holding it. */
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);

const chosen = (request: IncomingMessage) => interfaceFrom(request.headers.cookie ?? '');

const headersOf = (request: IncomingMessage) => ({
  get(name: string) { const value = request.headers[name.toLowerCase()]; return Array.isArray(value) ? value.join(', ') : value ?? null; },
});

/** A version of the owner's own is a folder on their computer, so it takes their sign-in, like their other files. */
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

/** What draws the page: a build's files, or whatever a live server asks the page to load. `outline` names what it shows first. */
interface Source { head: string; outline: (name: string) => string; notice?: string }

function builtSource(repo: string, build: InterfaceBuild & { id: string }, page: keyof typeof build.pages, files: string, notice?: string): Source {
  const at = (file: string) => `${files}${build.id}/${file}`;
  const own = build.pages[page];
  return {
    head: `${[...build.css, ...(own?.css ?? [])].map(file => `<link rel="stylesheet" href="${at(file)}">`).join('')}
${[...build.js, ...(own?.js ?? [])].filter(file => file !== build.entry).map(file => `<link rel="modulepreload" href="${at(file)}">`).join('')}
<script type="module" src="${at(build.entry)}"></script>`,
    outline: name => readOutline(repo, build.id, name),
    notice,
  };
}

function document(source: Source, outline: string, attributes: Record<string, string | undefined>, context: PageContext): string {
  const html = Object.entries(attributes).filter(([, value]) => value !== undefined).map(([name, value]) => ` ${name}="${escapeHtml(value!)}"`).join('');
  return `<!DOCTYPE html><html lang="en" class="dark"${html}><head><meta charset="utf-8">
<script id="ri-appearance">${APPEARANCE_SCRIPT}</script>
${NOTICE_FAILURES}
${PAGE_COLOR}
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
</head><body class="antialiased"><div id="root" style="display:contents">${outline}</div>
<script id="${PAGE_CONTEXT_ID}" type="application/json">${scriptJson(context)}</script>
${START_HELP}</body></html>`;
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
 *
 * In development the standard screens are still Next's, which shows an edit as
 * it's saved. They are too in an installation that has no build of ours.
 */
export function createInterfaceHandler(repo: string, { development = false } = {}): InterfaceHandler {
  const build = readInterfaceBuild(repo);
  const standard = development ? null : build;
  const folder = interfaceFolder(repo);

  const choices = async (request: IncomingMessage, adding: Choices['adding']): Promise<string> => {
    const team = (await import('@/lib/home/authority')).showsTeam();
    const own = !team && await isOwner(request) ? await describeOwn() : [];
    const now = chosen(request);
    const here = now === 'next' ? standard : own.some(({ id }) => id === now);
    return choicePage({
      now: here ? now : 'standard', previous: !!standard, own,
      // One that's listed already has its own button.
      adding: team || (!adding?.problem && own.some(({ folder }) => folder === adding?.folder)) ? null : adding,
    });
  };

  const choose = async (request: IncomingMessage, response: ServerResponse) => {
    if (request.method === 'GET' || request.method === 'HEAD') {
      const folder = new URL(request.url!, 'http://localhost').searchParams.get('folder');
      return sendHtml(request, response, await choices(request, folder ? { folder } : null));
    }
    if (request.method !== 'POST') { response.writeHead(405, { Allow: 'GET, HEAD, POST' }).end(); return; }
    // Another site can't pick for this browser.
    if (!fromHere(request)) { response.writeHead(403).end(); return; }
    let body = '';
    for await (const chunk of request) { body += chunk; if (body.length > 8192) { response.writeHead(413).end(); return; } }
    const form = new URLSearchParams(body);
    let use = form.get('use');
    const folder = form.get('add');
    if (folder !== null) {
      if (!await isOwner(request)) return redirect(response, 303, '/');
      const added = addOwn(folder);
      if (typeof added === 'string') return sendHtml(request, response, await choices(request, { folder, problem: added }));
      use = added.id;
    }
    const kept = use === 'next' || (use && OWN_ID.test(use)) ? use : '';
    // Settings reads it, to say which one is in use.
    redirect(response, 303, '/', { 'Set-Cookie': `${INTERFACE_COOKIE}=${kept}; Path=/; Max-Age=${kept ? YEAR_SECONDS : 0}; SameSite=Lax` });
  };

  /** What this browser's choice comes to for one page. Null leaves the page to Next. */
  const sourceFor = async (request: IncomingMessage, choice: string, page: keyof InterfaceBuild['pages'], team: boolean): Promise<Source | null> => {
    // A folder is on its owner's own computer, so a team's server has none. One that was removed is the same as none.
    const own = choice !== 'standard' && !team && await isOwner(request) ? findOwn(choice) : null;
    if (!own) return standard && builtSource(repo, standard, page, FILES_PATH);
    const state = await readOwn(own);
    if (state.shows === 'live') return { head: state.head, outline: () => '' };
    if (state.shows === 'build') return builtSource(own.folder, state.build, page, `${FILES_PATH}${own.id}/`);
    return build && builtSource(repo, build, page, FILES_PATH, `“${nameOf(own)}” can’t open. ${state.why}`);
  };

  const page = async (request: IncomingMessage, response: ServerResponse, pathname: string, choice: string): Promise<boolean> => {
    const [{ showsTeam }, { documentContext, spacePageFor }] = await Promise.all([import('@/lib/home/authority'), import('@/lib/home/document-context')]);
    const team = showsTeam();
    const route = routeFor(pathname, team);
    if (!route) return false;
    if ('redirect' in route) { redirect(response, 307, route.redirect); return true; }
    const source = await sourceFor(request, choice, route.page, team);
    if (!source) return false;
    const space = route.space ? spacePageFor(route.space) : null;
    const { initialHomeContext, attributes } = await documentContext(headersOf(request), { team, space });
    // A team that isn't connected any more says so instead, and only the interface knows how.
    const outline = space && space.status !== 'active' ? '' : source.outline(outlineFor(route.page, new URL(request.url!, 'http://localhost'), !!initialHomeContext));
    sendHtml(request, response, document(source, outline, attributes, { team, space, initialHomeContext, notice: source.notice }));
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
      const toNext = choice === 'next' || (choice === 'standard' && !standard);
      // A tab still on Next's interface asks for a page's data at the page's own address.
      if (!reading || toNext || request.headers.rsc !== undefined) return false;
      // Most requests are for the API, and go straight on.
      if (!routeFor(pathname, false) && !routeFor(pathname, true)) return false;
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

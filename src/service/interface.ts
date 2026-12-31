/**
 * Serves the Vite interface from the Home's own server, in front of Next
 * (docs/vite-interface.md). Next still answers everything else: the API,
 * sign-in for other apps, and every page in a browser that didn't choose this.
 *
 *   /interface             A plain page that picks the interface for this browser. It
 *                          needs no script, so it works when an interface draws nothing.
 *   /_interface/<build>/…  A build's files. They never change, so browsers keep them.
 *   any page               The document, in a browser that chose it.
 */
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { createGzip, gzipSync } from 'node:zlib';
import { APP_NAME, PAGE_DESCRIPTION, PAGE_THEME_COLOR } from '@/constants/app';
import { FAILED_ATTRIBUTE, PAGE_CONTEXT_ID, START_HELP_ID, STARTED_ATTRIBUTE, type PageContext } from '@/interface/page-context';
import { routeFor } from '@/interface/routes';
import { permitsCookieMutation } from '@/lib/auth/request-origin';
import { APPEARANCE_SCRIPT } from '@/lib/client/appearance-script';
import { BUILD_ID, interfaceFolder, readInterfaceBuild } from './interface-build';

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

function choseVite(request: IncomingMessage): boolean {
  return !!request.headers.cookie?.split(';').some(part => part.trim() === `${CHOICE_COOKIE}=vite`);
}

const takesGzip = (request: IncomingMessage) => /\bgzip\b/.test(String(request.headers['accept-encoding'] ?? ''));

function sendHtml(request: IncomingMessage, response: ServerResponse, html: string) {
  const zipped = takesGzip(request);
  const body = zipped ? gzipSync(html) : Buffer.from(html);
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': NEVER_KEPT,
    Vary: 'Cookie, Accept-Encoding', ...(zipped ? { 'Content-Encoding': 'gzip' } : {}),
  });
  response.end(request.method === 'HEAD' ? undefined : body);
}

function redirect(response: ServerResponse, status: 303 | 307, location: string, headers: Record<string, string> = {}) {
  response.writeHead(status, { Location: location, 'Cache-Control': NEVER_KEPT, ...headers }).end();
}

function notFound(response: ServerResponse) {
  response.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Not found');
}

/** One file of one build. Names are flat, so a path can't leave the build's folder. */
async function sendFile(request: IncomingMessage, response: ServerResponse, folder: string, pathname: string) {
  const [build, name, ...rest] = pathname.slice(FILES_PATH.length).split('/');
  const extension = path.extname(name ?? '');
  if (rest.length || !BUILD_ID.test(build) || !name || !/^[\w-][\w.-]*$/.test(name) || !TYPES[extension]) return notFound(response);
  const file = path.join(/* turbopackIgnore: true */ folder, build, name);
  const size = await fs.promises.stat(file).then(found => found.isFile() ? found.size : null, () => null);
  if (size === null) return notFound(response);
  // Gone while the disk answered, so nothing would close the file again.
  if (response.destroyed) return;
  const zipped = COMPRESSED.has(extension) && takesGzip(request);
  response.writeHead(200, {
    'Content-Type': TYPES[extension], 'Cache-Control': `public, max-age=${YEAR_SECONDS}, immutable`, 'X-Content-Type-Options': 'nosniff',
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

/** Shown when the interface failed to load or stopped, or is slow to start. In the page, not in the interface. */
const START_HELP = `<div id="${START_HELP_ID}" hidden style="position:fixed;inset:auto 0 0;z-index:2147483647;padding:16px 16px calc(16px + env(safe-area-inset-bottom));background:#fff;color:#111;border-top:1px solid #bbb;font:14px/1.5 system-ui,sans-serif">
${APP_NAME} couldn’t open this page yet. <a href="" style="color:#1552b5">Try again</a>, or <a href="${CHOICE_PATH}" style="color:#1552b5">choose the standard interface</a>.</div>
<script>(function(){var page=document.documentElement,help=document.getElementById('${START_HELP_ID}');if(page.hasAttribute('${FAILED_ATTRIBUTE}'))help.hidden=false;setTimeout(function(){if(!page.hasAttribute('${STARTED_ATTRIBUTE}'))help.hidden=false},20000)})()</script>`;

function document(build: NonNullable<ReturnType<typeof readInterfaceBuild>>, page: keyof typeof build.pages, attributes: Record<string, string | undefined>, context: PageContext): string {
  const at = (file: string) => `${FILES_PATH}${build.id}/${file}`;
  const files = build.pages[page];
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
${[...build.css, ...(files?.css ?? [])].map(file => `<link rel="stylesheet" href="${at(file)}">`).join('')}
${[...build.js, ...(files?.js ?? [])].filter(file => file !== build.entry).map(file => `<link rel="modulepreload" href="${at(file)}">`).join('')}
<script type="module" src="${at(build.entry)}"></script>
</head><body class="antialiased"><div id="root" style="display:contents">${page === 'dashboard' ? build.loading : ''}</div>
<script id="${PAGE_CONTEXT_ID}" type="application/json">${scriptJson(context)}</script>
${START_HELP}</body></html>`;
}

function choicePage(vite: boolean, available: boolean): string {
  const option = (use: string, title: string, about: string, current: boolean) => `<form method="post"><input type="hidden" name="use" value="${use}">
<h2>${title}</h2><p>${about}</p><button${current ? ' disabled' : ''}>${current ? 'In use here' : 'Use this one'}</button></form>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${APP_NAME} interface</title>
<style>:root{color-scheme:light dark}body{max-width:34rem;margin:0 auto;padding:3rem 1.25rem;font:16px/1.5 system-ui,sans-serif}h1{font-size:1.4rem}h2{font-size:1rem;margin:0}form{margin:1rem 0;padding:1rem;border:1px solid #8886;border-radius:12px}p{margin:.35rem 0 .8rem}button{font:inherit;padding:.4rem .9rem}</style></head><body>
<h1>Choose ${APP_NAME}’s interface</h1><p>This changes this browser only. Your chats, tasks, and notes stay the same.</p>
${option('standard', 'Standard', `The interface ${APP_NAME} opens with.`, !vite)}
${available ? option('vite', 'Trial', 'The same screens, built a new way. If something looks wrong, come back to this page.', vite) : `<p>This copy of ${APP_NAME} has no trial interface.</p>`}
<p><a href="/">Open ${APP_NAME}</a></p></body></html>`;
}

async function choose(request: IncomingMessage, response: ServerResponse, available: boolean) {
  if (request.method === 'GET' || request.method === 'HEAD') return sendHtml(request, response, choicePage(available && choseVite(request), available));
  if (request.method !== 'POST') { response.writeHead(405, { Allow: 'GET, HEAD, POST' }).end(); return; }
  // Another site can't pick for this browser.
  const headers = new Headers();
  for (const name of ['origin', 'host', 'sec-fetch-site', 'x-forwarded-proto']) if (typeof request.headers[name] === 'string') headers.set(name, request.headers[name] as string);
  if (!permitsCookieMutation(new Request(`http://localhost${CHOICE_PATH}`, { method: 'POST', headers }))) { response.writeHead(403).end(); return; }
  let body = '';
  for await (const chunk of request) { body += chunk; if (body.length > 1024) { response.writeHead(413).end(); return; } }
  const vite = new URLSearchParams(body).get('use') === 'vite';
  redirect(response, 303, '/', { 'Set-Cookie': `${CHOICE_COOKIE}=${vite ? 'vite' : ''}; Path=/; Max-Age=${vite ? YEAR_SECONDS : 0}; SameSite=Lax; HttpOnly` });
}

export type InterfaceHandler = (request: IncomingMessage, response: ServerResponse, pathname: string) => Promise<boolean> | false;

/**
 * Answers a request that's the Vite interface's, or says it isn't. The build is
 * read once, as Next reads its own, so a build made while this server runs
 * changes nothing until it starts again.
 */
export function createInterfaceHandler(repo: string): InterfaceHandler {
  const build = readInterfaceBuild(repo);
  const folder = interfaceFolder(repo);

  const page = async (request: IncomingMessage, response: ServerResponse, pathname: string): Promise<boolean> => {
    const [{ showsTeam }, { documentContext, spacePageFor }] = await Promise.all([import('@/lib/home/authority'), import('@/lib/home/document-context')]);
    const team = showsTeam();
    const route = routeFor(pathname, team);
    if (!route) return false;
    if ('redirect' in route) { redirect(response, 307, route.redirect); return true; }
    const space = route.space ? spacePageFor(route.space) : null;
    const headers = { get: (name: string) => { const value = request.headers[name.toLowerCase()]; return Array.isArray(value) ? value.join(', ') : value ?? null; } };
    const { initialHomeContext, attributes } = await documentContext(headers, { team, space });
    sendHtml(request, response, document(build!, route.page, attributes, { team, space, initialHomeContext }));
    return true;
  };

  return (request, response, pathname) => {
    const reading = request.method === 'GET' || request.method === 'HEAD';
    if (pathname.startsWith(FILES_PATH)) return reading ? sendFile(request, response, folder, pathname).then(() => true) : false;
    if (pathname === CHOICE_PATH) return choose(request, response, !!build).then(() => true);
    // A tab still on Next's interface asks for a page's data at the page's own address.
    if (!build || !reading || request.headers.rsc !== undefined || !choseVite(request)) return false;
    return page(request, response, pathname);
  };
}

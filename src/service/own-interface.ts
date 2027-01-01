/**
 * Interfaces of the owner's own (docs/vite-interface.md, "Your own version").
 *
 * Each is a folder on the Home's computer, usually a checkout of Ri an agent
 * works in. The owner adds it once, in Settings. From then on the Home shows
 * what the folder has: the live server `pnpm interface:dev` runs in it, or else
 * the last build `pnpm interface:build` made there.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { constants, createGzip } from 'node:zlib';
import { z } from 'zod';
import { INTERFACE_CONTRACT } from '@/interface/contract';
import { atomicWriteFile } from '@/lib/config/atomic-write';
import { getConfigDir } from '@/lib/config/paths';
import { interfaceFolder, readInterfaceBuild, type InterfaceBuild } from './interface-build';

const ownSchema = z.object({ id: z.string(), folder: z.string() });
export type OwnInterface = z.infer<typeof ownSchema>;

export const OWN_ID = /^own-[a-f0-9]{12}$/;

/** From the folder alone, so `scripts/dev-interface.mjs` works out the same one without asking the Home. */
export const ownId = (folder: string) => `own-${createHash('sha256').update(folder).digest('hex').slice(0, 12)}`;
/** Where the Home passes a browser's requests on to the live server. */
export const livePath = (id: string) => `/_interface/${id}/live/`;

const listFile = () => path.join(/* turbopackIgnore: true */ getConfigDir(), 'interfaces.json');

/** Newest first. */
export function listOwn(): OwnInterface[] {
  try { return z.array(ownSchema).parse(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ listFile(), 'utf8'))); } catch { return []; }
}

export const findOwn = (id: string) => listOwn().find(own => own.id === id) ?? null;

/** Adds a folder, and does nothing for one that's there already. A string says why it can't. */
export function addOwn(asked: string): OwnInterface | string {
  let folder: string;
  try { folder = fs.realpathSync.native(/* turbopackIgnore: true */ asked); } catch { return 'That folder isn’t on this Ri’s computer.'; }
  if (!fs.existsSync(path.join(/* turbopackIgnore: true */ folder, 'src/interface')) && !fs.existsSync(interfaceFolder(folder))) return 'That folder has no copy of Ri’s code in it.';
  const own = { id: ownId(folder), folder };
  if (!findOwn(own.id)) save([own, ...listOwn()]);
  return own;
}

/** Forgets the folder. Nothing in it changes. */
export function removeOwn(id: string) {
  save(listOwn().filter(own => own.id !== id));
}

const save = (list: OwnInterface[]) => atomicWriteFile(listFile(), `${JSON.stringify(list, null, 2)}\n`);

export const nameOf = ({ folder }: OwnInterface) => path.basename(folder);

/** What a folder has to show right now, or why it has nothing. */
export type OwnState =
  | { shows: 'live'; port: number; head: string }
  | { shows: 'build'; build: InterfaceBuild & { id: string } }
  | { shows: 'nothing'; why: string };

/** One line of the list, in Settings and on `/interface`. */
export interface InterfaceChoice { id: string; name: string; folder: string; about: string }

export const describeOwn = () => Promise.all(listOwn().map(async (own): Promise<InterfaceChoice> => {
  const state = await readOwn(own);
  return {
    id: own.id, name: nameOf(own), folder: own.folder,
    about: state.shows === 'live' ? 'Live. Changes show as they’re saved.' : state.shows === 'build' ? 'Shows its last build.' : state.why,
  };
}));

const liveSchema = z.object({ id: z.string(), contract: z.number(), head: z.string() });
const nothing = (why: string): OwnState => ({ shows: 'nothing', why });

function outdated(contract: number): OwnState | null {
  if (contract === INTERFACE_CONTRACT) return null;
  return nothing(contract < INTERFACE_CONTRACT
    ? 'It was made for an earlier Ri. Ask an agent to bring that folder up to date and build it again.'
    : 'It was made for a newer Ri. Update Ri to use it.');
}

export async function readOwn({ id, folder }: OwnInterface): Promise<OwnState> {
  if (!fs.existsSync(/* turbopackIgnore: true */ folder)) return nothing('Its folder isn’t on this computer any more.');
  const port = livePort(folder);
  const live = port && await fetch(`http://127.0.0.1:${port}${livePath(id)}__ri`, { signal: AbortSignal.timeout(3_000) })
    .then(async answer => liveSchema.parse(await answer.json()), () => null).catch(() => null);
  // The port can be another program's by now, so the server says whose it is.
  if (port && live && live.id === id) return outdated(live.contract) ?? { shows: 'live', port, head: live.head };
  const build = readInterfaceBuild(folder);
  if (!build) return nothing('It has no finished build to show, and live editing isn’t running.');
  return outdated(build.contract) ?? { shows: 'build', build };
}

/** The port `pnpm interface:dev` left in the folder while it runs. */
export function livePort(folder: string): number | null {
  try {
    const { port } = JSON.parse(fs.readFileSync(path.join(/* turbopackIgnore: true */ interfaceFolder(folder), 'live.json'), 'utf8')) as { port?: unknown };
    return typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65_536 ? port : null;
  } catch { return null; }
}

/** What passes between a browser and the live server. Never the sign-in: the Home checked it, and Vite has no use for it. */
const ASKED = ['accept', 'if-none-match', 'if-modified-since', 'range', 'user-agent', 'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site'];
const ANSWERED = ['content-type', 'content-length', 'content-encoding', 'content-range', 'accept-ranges', 'cache-control', 'etag', 'last-modified', 'vary', 'location'];
const SOCKET = ['connection', 'upgrade', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions'];

const only = (headers: IncomingHttpHeaders, names: string[]): IncomingHttpHeaders => Object.fromEntries(names.flatMap(name => headers[name] === undefined ? [] : [[name, headers[name]]]));

/**
 * One of the live server's files. It sends code as it is, over 70 MB for the
 * first page, which is nothing on this computer and a long wait on a phone. So
 * it's compressed here.
 */
export function sendLive(request: IncomingMessage, response: ServerResponse, port: number): Promise<void> {
  return new Promise(resolve => {
    const asked = http.request({
      host: '127.0.0.1', port, method: request.method, path: request.url, headers: { ...only(request.headers, ASKED), host: `127.0.0.1:${port}` },
    }, answer => {
      const headers = only(answer.headers, ANSWERED);
      const zip = answer.statusCode === 200 && request.method === 'GET' && !headers['content-encoding']
        && /javascript|css|json|svg/.test(String(headers['content-type'])) && /\bgzip\b/.test(String(request.headers['accept-encoding']));
      if (zip) { delete headers['content-length']; Object.assign(headers, { 'content-encoding': 'gzip', vary: 'Accept-Encoding' }); }
      response.writeHead(answer.statusCode ?? 502, headers);
      answer.on('error', () => response.destroy());
      if (zip) answer.pipe(createGzip({ level: constants.Z_BEST_SPEED })).pipe(response);
      else answer.pipe(response);
    });
    asked.on('error', () => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Live editing stopped');
    });
    response.on('close', () => { asked.destroy(); resolve(); });
    asked.end();
  });
}

/** The live server's own connection, which tells the page what changed. */
export function connectLive(request: IncomingMessage, socket: Duplex, head: Buffer, port: number) {
  const asked = http.request({ host: '127.0.0.1', port, agent: false, path: request.url, headers: { ...only(request.headers, SOCKET), host: `127.0.0.1:${port}` } });
  const drop = () => { asked.destroy(); socket.destroy(); };
  asked.on('error', drop).on('response', drop);
  socket.on('error', drop).on('close', () => asked.destroy());
  asked.on('upgrade', (answer, live, first) => {
    socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(only(answer.headers, [...SOCKET, 'sec-websocket-accept'])).map(([name, value]) => `${name}: ${String(value)}\r\n`).join('')}\r\n`);
    if (first.length) socket.write(first);
    if (head.length) live.write(head);
    live.pipe(socket).pipe(live);
    live.on('error', drop).on('close', drop);
    socket.on('close', () => live.destroy());
  });
  asked.end();
}

/**
 * The web apps running on the computer this Home is on, so the person can
 * open one from any device instead of remembering which port it's on.
 *
 * What's listed is what a program chose to serve as a page at an address of
 * its own. Ri itself isn't, and neither is a port the system handed out,
 * which is what test runs and tools talking to each other use, unless Ri
 * started it as a chat's preview.
 */
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ownAddresses } from '@/lib/browser/own-addresses';
import { listChatFolders } from '@/lib/db/local-app-queries';
import { getPreviewTargetById, listWorkspaces } from '@/lib/db/queries';
import { defaultDeviceName } from '@/lib/home/device-name';
import { getSupervisor } from '@/lib/preview/supervisor';
import { processState } from '@/lib/process-state';
import { LsofTimeout } from '@/lib/service/processes';
import { readLocalPage, type LocalPage } from './page';
import { argumentsOf, firstHandedOutPort, foldersOf, listeningPorts, type ListeningPort } from './ports';

export interface LocalApp {
  url: string;
  port: number;
  /** What its page calls itself, else the folder or the program it runs from. */
  name: string;
  /** The chat it's running for, else the agent whose folder it's in. */
  runBy: string | null;
}

export interface LocalApps {
  /** What the computer is called, for someone who isn't at it. */
  computer: string;
  apps: LocalApp[];
}

/** Several views asking at once get one scan. */
const FRESH_MS = 2_000;
/** A page's name, and whether there is one, hardly changes while the program runs. */
const PAGE_MS = 60_000;
/** One that didn't answer is asked again sooner. */
const RETRY_MS = 10_000;
/** How long the list waits for one that's slow to say, like a server building its first page. It's there the next time. */
const WAIT_MS = 400;
/** After lsof gets stuck on a drive that stopped answering. Each stuck one stays until the drive is back, so they mustn't pile up. */
const REST_MS = 10 * 60_000;

interface Known { page: LocalPage | null; folder: string | null; askAgain: number; /** It isn't waiting for a sign-in, so it can be asked. */ safe: boolean }
const state = processState('local-apps', () => ({
  known: new Map<string, Known>(),
  last: null as { at: number; apps: Promise<LocalApps> } | null,
  restUntil: 0,
  computer: null as string | null,
}));

/** The ports Ri's own chats are previewing on, and whose each is. */
function previews(): Map<number, string> {
  const supervisor = getSupervisor();
  return new Map(supervisor.liveKeys().flatMap(key => {
    const port = supervisor.getPort(key);
    const chat = port ? getPreviewTargetById(key)?.executionId : null;
    return port && chat ? [[port, chat] as const] : [];
  }));
}

const isIn = (folder: string, parent: string) => folder === parent || folder.startsWith(parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`);

/** The chat working in that folder, else the agent it belongs to. The nearest folder wins. */
export function runsFor(folder: string | null, places: Array<{ folder: string; name: string }>): string | null {
  if (!folder) return null;
  return places.filter(place => isIn(folder, place.folder)).sort((a, b) => b.folder.length - a.folder.length)[0]?.name ?? null;
}

/** `gcloud auth login`, `firebase login`: a tool waiting for one answer from the browser, and looking at it would use that up. */
export const isSigningIn = (args: string[]) => args.some(arg => /^(?:auth|log-?in|sign-?in)(?::|$)/i.test(arg));

export const computerName = () => (state.computer ??= defaultDeviceName());

const keyOf = ({ port, pid }: Pick<ListeningPort, 'port' | 'pid'>) => `${port} ${pid}`;

async function scan(): Promise<LocalApps> {
  const now = Date.now();
  const previewing = previews();
  const handedOut = await firstHandedOutPort();
  const own = new Set(ownAddresses().map(address => new URL(address)).map(({ port, protocol }) => Number(port) || (protocol === 'https:' ? 443 : 80)));
  const ports = (await listeningPorts()).filter(({ port, pid }) => pid !== process.pid && !own.has(port) && (port < handedOut || previewing.has(port)));

  const { known } = state;
  const listening = new Set(ports.map(keyOf));
  for (const key of known.keys()) if (!listening.has(key)) known.delete(key);
  const due = ports.filter(listener => (known.get(keyOf(listener))?.askAgain ?? 0) <= now).map(({ port, pid }) => {
    const it = known.get(keyOf({ port, pid })) ?? { page: null, folder: null, askAgain: 0, safe: pid === null };
    known.set(keyOf({ port, pid }), Object.assign(it, { askAgain: Infinity }));
    return { port, pid, it };
  });
  const started = argumentsOf(due.flatMap(({ pid, it }) => (it.safe || pid === null ? [] : [pid])));
  const asking = due.map(async ({ port, pid, it }) => {
    try {
      if (!it.safe) {
        const args = (await started).get(pid!);
        if (!args) throw new Error('The system didn\'t say what it is.');
        // Never asked, for as long as it runs.
        if (isSigningIn(args)) return;
        it.safe = true;
      }
      Object.assign(it, { page: await readLocalPage(port), askAgain: Date.now() + PAGE_MS });
    } catch {
      // One that's busy keeps what it said last.
      it.askAgain = Date.now() + RETRY_MS;
    }
  });
  await Promise.race([Promise.all(asking), sleep(WAIT_MS)]);

  const pages = ports.flatMap(listener => { const it = known.get(keyOf(listener)); return it?.page ? [{ ...listener, it, page: it.page }] : []; });
  const unplaced = pages.filter(({ pid, it }) => pid !== null && it.folder === null);
  const folders = await foldersOf(unplaced.map(({ pid }) => pid!));
  for (const { pid, it } of unplaced) it.folder = folders.get(pid!) ?? '';

  const chats = listChatFolders();
  const places = [...listWorkspaces().map(({ cwd, name }) => ({ folder: cwd, name })), ...chats].flatMap(({ folder, name }) => (folder ? [{ folder, name }] : []));
  const apps = pages.map(({ port, program, it, page }): LocalApp => {
    const folder = it.folder || null;
    const chat = previewing.get(port);
    return { url: page.url, port, name: page.title ?? (path.basename(/* turbopackIgnore: true */ folder ?? '') || program || 'Web page'), runBy: chats.find(({ id }) => id === chat)?.name ?? runsFor(folder, places) };
  });
  return { computer: computerName(), apps: apps.sort((a, b) => a.name.localeCompare(b.name) || a.port - b.port) };
}

export function listLocalApps(): Promise<LocalApps> {
  const now = Date.now();
  if (state.last && (state.last.at > now - FRESH_MS || state.restUntil > now)) return state.last.apps;
  const apps = scan().catch((error: unknown): LocalApps => {
    if (error instanceof LsofTimeout) state.restUntil = Date.now() + REST_MS;
    console.warn('[local-apps] could not see what is running:', error instanceof Error ? error.message : error);
    return { computer: computerName(), apps: [] };
  });
  state.last = { at: now, apps };
  return apps;
}

/** What's running, for a test that shows the list. This computer's own would be different every time. */
export function setLocalApps(apps: LocalApps): void { state.computer = apps.computer; state.last = { at: Infinity, apps: Promise.resolve(apps) }; }

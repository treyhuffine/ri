/**
 * The ports programs on this computer are listening on, and the folder each
 * program runs in. Only this account's, which are the ones a person started.
 */
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { lsof } from '@/lib/service/processes';
import { untraced } from '@/lib/utils/untraced';
import { windowsProcesses } from '@/lib/utils/windows-processes';

const run = promisify(execFile);

export interface ListeningPort {
  port: number;
  /** Null when the system won't say whose it is. */
  pid: number | null;
  /** What the program is called: "node", "postgres". */
  program: string | null;
}

/** A listener reached at `localhost`: on every address, or on this computer's own. */
const isHere = (address: string) => ['*', '0.0.0.0', '::', '[::]', '::1', '[::1]'].includes(address) || address.startsWith('127.') || address === 'localhost';

function add(found: Map<number, ListeningPort>, address: string, port: number, pid: number | null, program: string | null) {
  if (!isHere(address) || !Number.isInteger(port) || port <= 0 || port > 65_535 || found.has(port)) return;
  found.set(port, { port, pid, program });
}

const sorted = (found: Map<number, ListeningPort>) => [...found.values()].sort((a, b) => a.port - b.port);

/** `lsof -F pcn`: a line for the process, one for its name, then one for each address. */
export function parseLsof(output: string): ListeningPort[] {
  const found = new Map<number, ListeningPort>();
  let pid: number | null = null;
  let program: string | null = null;
  for (const line of output.split('\n')) {
    const value = line.slice(1);
    if (line[0] === 'p') { pid = Number(value) || null; program = null; }
    else if (line[0] === 'c') program = value || null;
    else if (line[0] === 'n') {
      const colon = value.lastIndexOf(':');
      add(found, value.slice(0, colon), Number(value.slice(colon + 1)), pid, program);
    }
  }
  return sorted(found);
}

/** `/proc/net/tcp` and `tcp6`: addresses in hex, each 32 bits of them back to front. 0A is listening. */
export function parseProcNet(table: string): Array<{ port: number; inode: string }> {
  return table.split('\n').slice(1).flatMap(line => {
    const [, local, , state, , , , , , inode] = line.trim().split(/\s+/);
    if (state !== '0A' || !local) return [];
    const [address, port] = local.split(':');
    const any = /^0+$/.test(address);
    const loopback = address.length === 8 ? address.endsWith('7F') : address === '00000000000000000000000001000000' || (address.startsWith('0000000000000000FFFF0000') && address.endsWith('7F'));
    return any || loopback ? [{ port: parseInt(port, 16), inode }] : [];
  });
}

/** `netstat -ano`, whose words are in the system's language, so it goes by shape: a listener's far end is port 0. */
export function parseNetstat(output: string): ListeningPort[] {
  const found = new Map<number, ListeningPort>();
  for (const line of output.split('\n')) {
    const row = /^\s*TCP\s+(\S+):(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S+\s+(\d+)\s*$/.exec(line);
    if (row) add(found, row[1], Number(row[2]), Number(row[3]) || null, null);
  }
  return sorted(found);
}

const procNet = async () => (await Promise.all(['tcp', 'tcp6'].map(name => fs.readFile(`/proc/net/${name}`, 'utf8').catch(() => '')))).flatMap(parseProcNet);

/** Which of this account's processes holds each socket. Reading another account's isn't allowed, and those are left out. */
async function linuxListeners(): Promise<ListeningPort[]> {
  const waiting = new Map((await procNet()).map(({ port, inode }) => [`socket:[${inode}]`, port]));
  const found = new Map<number, ListeningPort>();
  if (!waiting.size) return [];
  for (const pid of (await fs.readdir('/proc')).filter(name => /^\d+$/.test(name))) {
    const files = await fs.readdir(`/proc/${pid}/fd`).catch(() => []);
    const links = await Promise.all(files.map(file => fs.readlink(`/proc/${pid}/fd/${file}`).catch(() => '')));
    const ports = links.flatMap(link => waiting.get(link) ?? []);
    if (!ports.length) continue;
    const program = (await fs.readFile(`/proc/${pid}/comm`, 'utf8').catch(() => '')).trim() || null;
    for (const port of ports) add(found, '*', port, Number(pid), program);
  }
  return sorted(found);
}

/** How long to wait for an answer. A scan takes under a tenth of a second. */
const WAIT_MS = 5_000;

/** `-b` and `-w` keep lsof from asking about drives, where one that stopped answering would hold it forever. */
const LSOF = ['-b', '-w', '-nP'];
/** lsof exits with 1 when any part of what it was asked for isn't there, and still says what it found. */
const answer = (args: string[]) => lsof([...LSOF, ...args], WAIT_MS).catch((error: { code?: unknown; stdout?: string }) => {
  if (error.code === 1) return error.stdout ?? '';
  throw error;
});

export async function listeningPorts(): Promise<ListeningPort[]> {
  if (process.platform === 'linux') return linuxListeners();
  if (process.platform === 'win32') return parseNetstat((await run(untraced('netstat.exe'), ['-ano'], { windowsHide: true, timeout: WAIT_MS, maxBuffer: 16 * 1024 * 1024 })).stdout);
  return parseLsof(await answer(['-a', '-u', String(process.getuid!()), '-iTCP', '-sTCP:LISTEN', '-Fpcn']));
}

/**
 * Whether anything is listening there, whoever's it is where the system says.
 * Nothing is sent to it. A command-line tool waiting for someone to sign in
 * takes the first thing it hears as the answer.
 */
export async function isListening(port: number): Promise<boolean> {
  const open = process.platform === 'linux' ? await procNet() : await listeningPorts();
  return open.some(listener => listener.port === port);
}

/** Windows keeps it as one line, with quotes around what has spaces in it. */
export const parseCommandLine = (line: string): string[] => (line.match(/(?:"[^"]*"|[^\s"])+/g) ?? []).map(part => part.replaceAll('"', ''));

/** What each program was started with. */
export async function argumentsOf(pids: number[]): Promise<Map<number, string[]>> {
  if (!pids.length) return new Map();
  if (process.platform === 'win32') return new Map((await windowsProcesses(pids)).map(({ pid, command }) => [pid, parseCommandLine(command)]));
  // It exits with 1 when one of them has gone, and still says the rest.
  const listed = await run(untraced('ps'), ['-ww', '-o', 'pid=,args=', '-p', pids.join(',')], { timeout: WAIT_MS, maxBuffer: 16 * 1024 * 1024 }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }));
  return new Map(listed.stdout.split('\n').flatMap(line => { const [pid, ...args] = line.trim().split(/\s+/); return pid ? [[Number(pid), args] as const] : []; }));
}

/** The folder each program was started in. Windows doesn't say. */
export async function foldersOf(pids: number[]): Promise<Map<number, string>> {
  const folders = new Map<number, string>();
  if (!pids.length || process.platform === 'win32') return folders;
  if (process.platform === 'linux') {
    await Promise.all(pids.map(async pid => {
      const folder = await fs.readlink(path.join(/* turbopackIgnore: true */ '/proc', String(pid), 'cwd')).catch(() => null);
      if (folder) folders.set(pid, folder);
    }));
    return folders;
  }
  let pid = 0;
  for (const line of (await answer(['-a', '-d', 'cwd', '-p', pids.join(','), '-Fpn'])).split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n') folders.set(pid, line.slice(1));
  }
  return folders;
}

/**
 * From here up, the system hands out ports to programs that asked for any.
 * An address someone opens is one its program chose, so nothing above it is
 * listed unless Ri gave out the port itself.
 */
export async function firstHandedOutPort(): Promise<number> {
  if (process.platform !== 'linux') return 49_152;
  return Number.parseInt(await fs.readFile('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').catch(() => ''), 10) || 49_152;
}

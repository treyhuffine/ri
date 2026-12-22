/**
 * An agent's folders on the person's devices, as the home records them
 * (docs/homes-spec.md §4.1-4.2): choosing them, checking them where they
 * are, and telling each device's worker what it has. The records are the
 * only place they're kept. A device only checks and reports.
 *
 * Every change is recorded first, then sent to that device's worker and
 * checked there. A device that isn't connected gets its folders, and
 * checks them, when it next connects (the worker stream's `hello`).
 */

import path from 'node:path';
import slugify from '@sindresorhus/slugify';
import {
  archiveReferenceFolder,
  createReferenceFolder,
  foldersToCheck,
  getWorkspaceSetup,
  getDevice,
  getFolderLink,
  getHome,
  getReferenceFolder,
  getWorkspace,
  listChatFoldersOn,
  listWorkspaceSetups,
  listDevices,
  listEnrolledDeviceIds,
  listFolderLinks,
  listReferenceFoldersForWorkspace,
  recordFolderChecks,
  removeWorkspaceSetup,
  setAgentFolder,
  setFolderLink,
  updateReferenceFolder,
  updateWorkspace,
} from '@/lib/db/queries';
import { isDeviceConnected, requestWorker, sendToWorker, WorkerUnavailableError } from '@/lib/workers/hub';
import type { WorkerFolderSetup } from '@/lib/workers/protocol';
import { checkFoldersHere, listFoldersHere, type FolderListing, FolderListingError } from './folders-here';
import { isReadOnly } from '@/lib/reference-folders/read-only';
import { gitFactsAt } from '@/lib/workspaces';

export class FoldersUnavailableError extends Error {}

/** A folder change that can't be made, with why: shown to the person as it is. */
export class FolderError extends Error {}

/** A folder chosen on a device that isn't there. */
export class FolderNotThereError extends FolderError {}

function isHost(deviceId: string): boolean {
  return getHome()?.hostDeviceId === deviceId;
}

function nameOf(deviceId: string): string {
  return getDevice(deviceId)?.name ?? 'That device';
}

/** A device's folders, as its worker is told them: each agent's, and its chats' there. */
export function folderSetupsFor(deviceId: string): WorkerFolderSetup[] {
  const chats = new Map<string, Array<{ executionId: string; path: string }>>();
  for (const { workspaceId, executionId, path } of listChatFoldersOn(deviceId)) {
    const list = chats.get(workspaceId);
    if (list) list.push({ executionId, path });
    else chats.set(workspaceId, [{ executionId, path }]);
  }
  return listWorkspaceSetups({ deviceId }).map((s) => ({
    agentId: s.workspaceId,
    sourcePath: s.sourcePath,
    ...(chats.has(s.workspaceId) ? { chats: chats.get(s.workspaceId) } : {}),
  }));
}

/** Tell a device's worker its folders, now. Nothing to do for the home, or a device that isn't connected. */
export function announceFolders(deviceId: string): void {
  if (isHost(deviceId)) return;
  sendToWorker(deviceId, { type: 'folders', setups: folderSetupsFor(deviceId) });
}

/**
 * Check a device's folders where they are, and record what it found. The
 * home looks at its own disk. A device elsewhere is asked through its
 * worker, and one that isn't connected is checked when it next connects.
 * Says whether it was checked.
 */
export async function checkDeviceFolders(deviceId: string, opts: { timeoutMs?: number } = {}): Promise<boolean> {
  const paths = foldersToCheck(deviceId);
  if (paths.length === 0) return true;
  if (isHost(deviceId)) {
    recordFolderChecks(deviceId, checkFoldersHere(paths));
    return true;
  }
  if (!isDeviceConnected(deviceId)) return false;
  try {
    const answer = (await requestWorker(deviceId, 'check_folders', { paths }, opts.timeoutMs ?? 15_000)) as {
      status: number;
      body: { results?: Array<{ path: string; exists: boolean }> };
    };
    if (answer.status !== 200 || !answer.body.results) return false;
    recordFolderChecks(deviceId, answer.body.results);
    return true;
  } catch {
    return false;
  }
}

/** Check the home's own folders: after a linked folder's place on the home changes. */
export async function checkHomeFolders(): Promise<void> {
  const host = getHome()?.hostDeviceId;
  if (host) await checkDeviceFolders(host);
}

/** A folder's folders on a device, for choosing one: the home's own, or through its worker. */
export async function listDeviceFolders(deviceId: string, at: string | null): Promise<FolderListing> {
  if (isHost(deviceId)) return listFoldersHere(at);
  const name = nameOf(deviceId);
  let answer: { status: number; body: unknown };
  try {
    answer = (await requestWorker(deviceId, 'list_folders', { path: at }, 15_000)) as { status: number; body: unknown };
  } catch (err) {
    if (err instanceof WorkerUnavailableError) {
      throw new FoldersUnavailableError(`${name} isn't running Ri right now, so its folders can't be listed. Type the path instead.`);
    }
    throw new FoldersUnavailableError(`${name} couldn't list its folders: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (answer.status !== 200) {
    throw new FolderListingError((answer.body as { message?: string } | null)?.message ?? `${name} couldn't list that folder.`);
  }
  return answer.body as FolderListing;
}

/** Record, tell the device, and check there. */
async function afterChange(deviceId: string): Promise<void> {
  announceFolders(deviceId);
  await checkDeviceFolders(deviceId);
}

/**
 * A folder as the person typed it, for a device: absolute, with `~` as
 * that device's home folder (asked of it, since it isn't the home's), and
 * there, when the device can say. A device that isn't connected takes it
 * as it is, and checks it when it's back.
 */
export async function folderOn(deviceId: string, typed: string): Promise<string> {
  const t = typed.trim();
  if (!t) throw new FolderNotThereError('Choose a folder.');
  let folder = t;
  if (t === '~' || t.startsWith('~/')) {
    const home = (await listDeviceFolders(deviceId, null).catch(() => null))?.home;
    if (!home) throw new FolderNotThereError(`${nameOf(deviceId)} isn't running Ri right now, so a path from its home folder can't be worked out. Type the whole path.`);
    folder = t === '~' ? home : path.join(home, t.slice(2));
  }
  if (!path.isAbsolute(folder)) throw new FolderNotThereError('Type the whole path, from / or ~.');
  folder = path.resolve(/* turbopackIgnore: true */ folder);
  const there = await folderThere(deviceId, folder);
  if (there === false) throw new FolderNotThereError(`${folder} isn't a folder on ${nameOf(deviceId)}.`);
  return folder;
}

/** Whether a folder is there on a device: null when it can't be asked now. */
async function folderThere(deviceId: string, folder: string): Promise<boolean | null> {
  if (isHost(deviceId)) return checkFoldersHere([folder])[0]!.exists;
  if (!isDeviceConnected(deviceId)) return null;
  try {
    const answer = (await requestWorker(deviceId, 'check_folders', { paths: [folder] }, 15_000)) as {
      status: number;
      body: { results?: Array<{ exists: boolean }> };
    };
    return answer.status === 200 ? (answer.body.results?.[0]?.exists ?? null) : null;
  } catch {
    return null;
  }
}

/**
 * Record an agent's folder on a device. On the home it's the agent's folder
 * for the rest of the app, so what the agent says about git comes from it too
 * (`gitFactsAt`). That's read first, and the two writes have nothing between
 * them. Says whether the agent went from git to not, or back.
 */
export async function recordAgentFolder(workspaceId: string, deviceId: string, folder: string): Promise<boolean> {
  const current = isHost(deviceId) ? getWorkspace(workspaceId) : null;
  const git = current ? await gitFactsAt(folder, current) : null;
  setAgentFolder(workspaceId, deviceId, folder);
  if (!current || !git) return false;
  updateWorkspace(workspaceId, git);
  return git.isGit !== current.isGit;
}

/**
 * The agent's project folder on a device. On the home it's also the
 * agent's folder for the rest of the app, which its live sessions read when
 * they start, so they're restarted into it, as changing it in the agent's
 * settings does. Saving the same folder again reads its git state again.
 */
export async function chooseWorkspaceFolder(workspaceId: string, deviceId: string, folder: string): Promise<void> {
  const chosen = await folderOn(deviceId, folder);
  const before = getWorkspaceSetup(workspaceId, deviceId)?.sourcePath ?? null;
  const gitChanged = await recordAgentFolder(workspaceId, deviceId, chosen);
  await afterChange(deviceId);
  if (isHost(deviceId) && (before !== chosen || gitChanged)) {
    const { recycleWorkspaceSessions } = await import('@/lib/executor/adapter');
    await recycleWorkspaceSessions(workspaceId);
  }
}

/**
 * Where a linked folder is on a device, or null to go without it there.
 * Live sessions that use it read their linked folders when they start, so
 * they're restarted to see the change, as editing it always did.
 */
export async function chooseLinkedFolder(referenceFolderId: string, deviceId: string, folder: string | null): Promise<void> {
  const chosen = folder === null ? null : await folderOn(deviceId, folder);
  const before = getFolderLink(deviceId, referenceFolderId);
  setFolderLink(deviceId, referenceFolderId, chosen);
  await afterChange(deviceId);
  if (!before || before.path !== chosen) {
    const ref = getReferenceFolder(referenceFolderId);
    const { recycleForReferenceFolderChange } = await import('@/lib/executor/adapter');
    if (ref) await recycleForReferenceFolderChange(ref.workspaceId);
  }
}

/**
 * A linked folder's name for a folder: what you type after `@`. Its folder
 * name, lowercased, made unique among the agent's linked folders (and the
 * ones every agent has) with `-2`, `-3` … `except` leaves one out, for
 * renaming it.
 */
export function linkedFolderAlias(workspaceId: string, raw: string, except?: string): string {
  const base = slugify(raw) || 'folder';
  const taken = new Set(listReferenceFoldersForWorkspace(workspaceId).filter((r) => r.id !== except).map((r) => r.alias));
  for (let n = 1; ; n++) {
    const alias = n === 1 ? base : `${base}-${n}`;
    if (!taken.has(alias)) return alias;
  }
}

/**
 * Add a folder to an agent, as the person picked it on a device: named after
 * the folder, editable, placed on that device. One that's already another
 * agent's folder there links that agent instead, so it follows that agent's
 * folder on every device. One the agent already has is left as it is.
 * Returns the linked folder.
 */
export async function linkFolder(
  workspaceId: string,
  deviceId: string,
  typed: string,
  opts: { readOnly?: boolean } = {},
): Promise<string> {
  const folder = await folderOn(deviceId, typed);
  const ws = getWorkspace(workspaceId);
  if (!ws) throw new FolderError('That agent is gone.');
  const own = getWorkspaceSetup(workspaceId, deviceId)?.sourcePath;
  if (own && path.resolve(/* turbopackIgnore: true */ own) === folder) {
    throw new FolderError(`${folder} is already ${ws.name}'s primary folder.`);
  }
  for (const ref of listReferenceFoldersForWorkspace(workspaceId)) {
    const placed = ref.targetWorkspaceId
      ? getWorkspaceSetup(ref.targetWorkspaceId, deviceId)?.sourcePath
      : getFolderLink(deviceId, ref.id)?.path;
    if (placed && path.resolve(/* turbopackIgnore: true */ placed) === folder) return ref.id;
  }
  const readOnly = opts.readOnly !== undefined ? { readOnly: opts.readOnly } : {};
  const other = listWorkspaceSetups({ deviceId })
    .filter((s) => s.workspaceId !== workspaceId && path.resolve(/* turbopackIgnore: true */ s.sourcePath) === folder)
    .map((s) => getWorkspace(s.workspaceId))
    .find((w) => w?.status === 'active');
  if (other) {
    return createReferenceFolder({
      workspaceId,
      alias: linkedFolderAlias(workspaceId, other.name),
      targetWorkspaceId: other.id,
      path: null,
      description: null,
      ...readOnly,
    }).id;
  }
  const ref = createReferenceFolder({ workspaceId, alias: linkedFolderAlias(workspaceId, path.basename(folder)), description: null, ...readOnly });
  try {
    await chooseLinkedFolder(ref.id, deviceId, folder);
  } catch (err) {
    // Nothing half-made: the linked folder goes with its place.
    archiveReferenceFolder(ref.id);
    throw err;
  }
  return ref.id;
}

/**
 * Make one of an agent's linked folders its primary folder, as ChatGPT's
 * Make primary does: on every device the agent is set up on, that folder
 * becomes the one its chats start in, and the old primary stays beside it
 * as a linked folder, named after itself, editable. A folder that's another
 * agent's (or every agent's) can't be: it isn't this agent's to take. Every
 * device needs the folder placed first, or the agent would be left there
 * without a primary folder.
 */
export async function makeLinkedFolderPrimary(workspaceId: string, referenceFolderId: string): Promise<void> {
  const ws = getWorkspace(workspaceId);
  const ref = getReferenceFolder(referenceFolderId);
  if (!ws || !ref || ref.status !== 'active') throw new FolderError('That folder is gone.');
  if (ref.workspaceId !== workspaceId) {
    throw new FolderError(`@${ref.alias} is linked for every agent, so it can't be ${ws.name}'s primary folder.`);
  }
  if (ref.targetWorkspaceId) {
    const target = getWorkspace(ref.targetWorkspaceId);
    throw new FolderError(`@${ref.alias} is ${target?.name ?? 'another agent'}'s folder, so it can't be ${ws.name}'s primary folder too.`);
  }
  const host = getHome()?.hostDeviceId ?? null;
  const swaps = listWorkspaceSetups({ workspaceId })
    .map((s) => ({ deviceId: s.deviceId, from: s.sourcePath, to: getFolderLink(s.deviceId, ref.id)?.path ?? null }))
    // The home first: it's the agent's folder for the rest of the app.
    .sort((a, b) => Number(b.deviceId === host) - Number(a.deviceId === host));
  const unplaced = swaps.find((s) => !s.to);
  if (unplaced) {
    throw new FolderError(`Choose where @${ref.alias} is on ${nameOf(unplaced.deviceId)} first, so ${ws.name} has a primary folder there too.`);
  }
  // Every place is checked before anything changes.
  const placed = await Promise.all(swaps.map(async (s) => ({ ...s, to: await folderOn(s.deviceId, s.to!) })));
  const first = placed[0];
  if (first) updateReferenceFolder(ref.id, { alias: linkedFolderAlias(workspaceId, path.basename(first.from), ref.id), description: null, readOnly: false });
  for (const s of placed) {
    await recordAgentFolder(workspaceId, s.deviceId, s.to);
    setFolderLink(s.deviceId, ref.id, s.from);
  }
  for (const s of placed) await afterChange(s.deviceId);
  // Its chats read their folders when they start, so they restart into the new one.
  const { recycleWorkspaceSessions } = await import('@/lib/executor/adapter');
  await recycleWorkspaceSessions(workspaceId);
}

// ─── An agent's folders across the person's devices, for the Setup tab ───

export type LinkedFolderState = 'found' | 'missing' | 'unchecked' | 'omitted' | 'unchosen';

export interface LinkedFolderOn {
  referenceFolderId: string;
  alias: string;
  description: string | null;
  /** For every agent, rather than this one. */
  forEveryAgent: boolean;
  /** Agents are told not to change it (`isReadOnly`, resolved). */
  readOnly: boolean;
  /** Another agent's project folder, rather than a folder. */
  agent: { id: string; name: string } | null;
  path: string | null;
  state: LinkedFolderState;
  problem: string | null;
}

export interface AgentFoldersOn {
  deviceId: string;
  name: string;
  isHome: boolean;
  /** Its worker is connected now. The home always is. */
  connected: boolean;
  /** The agent's project folder there, or null when it isn't set up there yet. */
  setup: { folder: string; status: string; problem: string | null; found: boolean | null } | null;
  linked: LinkedFolderOn[];
}

/**
 * An agent's folders on each of the person's devices that runs agents:
 * the home first, then the others by name. Each has its project folder, if
 * the agent is set up there, and each linked folder with its place there.
 */
export function agentFoldersEverywhere(workspaceId: string): AgentFoldersOn[] {
  const ws = getWorkspace(workspaceId);
  if (!ws) return [];
  const host = getHome()?.hostDeviceId ?? null;
  const enrolled = listEnrolledDeviceIds();
  const devices = listDevices()
    .filter((c) => c.status === 'active' && (c.id === host || enrolled.has(c.id)))
    .sort((a, b) => Number(b.id === host) - Number(a.id === host) || a.name.localeCompare(b.name));
  const refs = listReferenceFoldersForWorkspace(workspaceId);
  return devices.map((device) => {
    const setup = getWorkspaceSetup(workspaceId, device.id);
    const recorded = new Map((setup?.references ?? []).map((r) => [r.alias, r]));
    const links = new Map(listFolderLinks({ deviceId: device.id }).map((l) => [l.referenceFolderId, l]));
    const linked: LinkedFolderOn[] = refs.map((ref) => {
      const target = ref.targetWorkspaceId ? getWorkspace(ref.targetWorkspaceId) : null;
      const base = {
        referenceFolderId: ref.id,
        alias: ref.alias,
        description: ref.description ?? null,
        forEveryAgent: ref.workspaceId === null,
        readOnly: isReadOnly(ref),
        agent: target ? { id: target.id, name: target.name } : null,
      };
      if (ref.targetWorkspaceId) {
        const there = getWorkspaceSetup(ref.targetWorkspaceId, device.id);
        return {
          ...base,
          path: there?.sourcePath ?? null,
          state: !there ? ('unchosen' as const) : there.found === false ? ('missing' as const) : there.found ? ('found' as const) : ('unchecked' as const),
          problem: recorded.get(ref.alias)?.problem ?? null,
        };
      }
      const link = links.get(ref.id) ?? getFolderLink(device.id, ref.id);
      const state: LinkedFolderState = !link ? 'unchosen' : link.path === null ? 'omitted' : link.found === true ? 'found' : link.found === false ? 'missing' : 'unchecked';
      return { ...base, path: link?.path ?? null, state, problem: recorded.get(ref.alias)?.problem ?? null };
    });
    return {
      deviceId: device.id,
      name: device.name,
      isHome: device.id === host,
      connected: device.id === host || isDeviceConnected(device.id),
      setup: setup ? { folder: setup.sourcePath, status: setup.status, problem: setup.problem, found: setup.found } : null,
      linked,
    };
  });
}

/**
 * Take an agent off a device. Not the home: its folder there is where the
 * agent lives, so it's changed rather than removed.
 */
export async function removeFromDevice(workspaceId: string, deviceId: string): Promise<boolean> {
  if (isHost(deviceId)) {
    throw new FolderError(`${nameOf(deviceId)} is where your Ri runs, so the agent always has a folder there. Change it instead, or archive the agent.`);
  }
  const removed = removeWorkspaceSetup(workspaceId, deviceId);
  // New work there would only ask to set it up again: it starts on the home instead.
  if (getWorkspace(workspaceId)?.defaultDeviceId === deviceId) updateWorkspace(workspaceId, { defaultDeviceId: null });
  announceFolders(deviceId);
  return removed;
}

/**
 * Where an agent's folder is on this device (P2.4), as the home records it
 * (docs/homes-spec.md §4.1): the home sends this worker its folders when it
 * connects and whenever they change (`folders`), and this keeps them in
 * memory only. Nothing about an agent's folders is kept on this device.
 * Shared by the worker's command handlers, its reads and changes, and its
 * terminals.
 *
 * With each agent come the folders of its chats placed here. This device's
 * journal knows the ones it prepared. The rest were here before it (from the
 * computer's earlier Ri, say), and the home's word alone doesn't open them:
 * a chat's folder has to be the agent's own, or in its repository
 * (`chatFolderHere`), so nothing outside the agent's project is reachable.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { WorkerFolderSetup } from '@/lib/workers/protocol';

const book = new Map<string, string>();
const chatBook = new Map<string, { agentId: string; path: string }>();
let bookHome: string | null = null;

/** The home's latest word on this device's folders: replaces what it said before. */
export function setAgentFolders(homeId: string, setups: readonly WorkerFolderSetup[]): void {
  bookHome = homeId;
  book.clear();
  chatBook.clear();
  for (const setup of setups) {
    book.set(setup.agentId, setup.sourcePath);
    for (const chat of setup.chats ?? []) chatBook.set(chat.executionId, { agentId: setup.agentId, path: chat.path });
  }
}

/** The folder the home records for an agent on this device. */
export function agentFolderHere(homeId: string, agentId: string): string | null {
  if (bookHome !== homeId) return null;
  return book.get(agentId) ?? null;
}

/**
 * The folder the home records for a chat placed on this device, when it's
 * there and belongs to the chat's agent: the agent's own folder, or one in
 * the same repository, a worktree of it above all. To open and work in,
 * never to delete: only a worktree this device made is removed
 * (`CommandJournal.madeWorktree`).
 */
export function chatFolderHere(homeId: string, executionId: string): string | null {
  const chat = bookHome === homeId ? chatBook.get(executionId) : undefined;
  return chat ? projectFolderHere(homeId, chat.agentId, chat.path) : null;
}

/**
 * A folder the home names, when it's there and in the agent's project here,
 * by the agent's own name for it when they're the same one. Looked at every
 * time and never remembered: a worktree can be moved, and something else put
 * where it was.
 */
export function projectFolderHere(homeId: string, agentId: string, folder: string): string | null {
  const source = agentFolderHere(homeId, agentId);
  if (!source) return null;
  try {
    const [here, agent] = [folder, source].map((p) => fs.realpathSync(/* turbopackIgnore: true */ p)) as [string, string];
    if (here === agent) return source;
    const repository = repositoryOf(here);
    return repository !== null && repository === repositoryOf(agent) ? folder : null;
  } catch {
    // Not there, or can't be read.
    return null;
  }
}

/**
 * The one repository a checkout and all its worktrees share, or null outside
 * Git: what `git rev-parse --git-common-dir` answers, read from the files Git
 * keeps it in. This is asked for every key typed in a terminal, too often to
 * start Git each time.
 */
function repositoryOf(folder: string): string | null {
  for (let dir = folder; ; dir = path.dirname(/* turbopackIgnore: true */ dir)) {
    const marker = path.join(/* turbopackIgnore: true */ dir, '.git');
    const found = fs.statSync(/* turbopackIgnore: true */ marker, { throwIfNoEntry: false });
    if (found) {
      // A worktree has a file here, naming its own part of the repository.
      const own = found.isDirectory() ? marker : fs.readFileSync(/* turbopackIgnore: true */ marker, 'utf8').match(/^gitdir: (.+)$/m)?.[1];
      if (!own) return null;
      const gitDir = path.resolve(/* turbopackIgnore: true */ dir, own);
      const shared = path.join(/* turbopackIgnore: true */ gitDir, 'commondir');
      const common = fs.existsSync(/* turbopackIgnore: true */ shared) ? fs.readFileSync(/* turbopackIgnore: true */ shared, 'utf8').trim() : '.';
      return fs.realpathSync(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ gitDir, common));
    }
    if (path.dirname(dir) === dir) return null;
  }
}

/** For tests: forget them. */
export function _resetAgentFolders(): void {
  book.clear();
  chatBook.clear();
  bookHome = null;
}

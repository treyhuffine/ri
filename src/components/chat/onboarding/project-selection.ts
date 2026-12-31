import type { ExternalAgentDiscovery, ExternalAgentSource } from '@/lib/import/types';

/**
 * Which folders first-run setup brings in, from the chats Claude Code, Codex
 * and OpenCode kept on this computer. Pure, so the rule is tested on its own.
 *
 * A folder is ticked when it was used in the last 30 days and has 3 or more
 * chats. There's no limit on how many: it's every project someone is working
 * on. Git isn't needed. Folders that aren't projects (the home folder, a
 * temporary one) are never offered, and worktrees already count as the
 * repository they came from (`src/lib/import/project-folder.ts`). Everything
 * else is in the list, unticked.
 */
export const ACTIVE_DAYS = 30;
export const ACTIVE_CHATS = 3;

export const SOURCE_NAMES: Record<ExternalAgentSource, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
};

export interface SetupProject {
  folder: string;
  name: string;
  /** Every chat in it that isn't in Ri yet, newest first. They all come in. */
  sessionKeys: string[];
  /** The tools those chats are from. */
  sources: string[];
  lastActiveAt: string;
  /** Ticked to start with. */
  active: boolean;
}

/** The folders worth offering, the active ones first and each group newest first. */
export function setupProjects(discovery: ExternalAgentDiscovery, now = Date.now()): SetupProject[] {
  const since = now - ACTIVE_DAYS * 24 * 60 * 60 * 1000;
  const projects: SetupProject[] = [];
  for (const project of discovery.projects) {
    if (!project.pathExists || project.isProject === false) continue;
    const chats = project.sessions
      .filter((session) => !session.imported && session.importable !== false)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (chats.length === 0) continue;
    projects.push({
      folder: project.cwd,
      name: project.name,
      sessionKeys: chats.map((chat) => chat.key),
      sources: [...new Set(chats.map((chat) => SOURCE_NAMES[chat.source]))],
      lastActiveAt: chats[0]!.updatedAt,
      active: chats.length >= ACTIVE_CHATS && Date.parse(chats[0]!.updatedAt) >= since,
    });
  }
  return projects.sort((a, b) => Number(b.active) - Number(a.active) || b.lastActiveAt.localeCompare(a.lastActiveAt));
}

/** The ones that come in: what they ticked, or the active ones when they haven't touched it. */
export function chosenProjects(projects: readonly SetupProject[], picked: readonly string[] | null): SetupProject[] {
  if (!picked) return projects.filter((project) => project.active);
  const ticked = new Set(picked);
  return projects.filter((project) => ticked.has(project.folder));
}

/**
 * The chats to bring in, in order: the newest of each project first, so every
 * agent is there within seconds with its latest work, then all the rest.
 */
export function importOrder(projects: readonly SetupProject[]): string[] {
  return [...projects.flatMap((project) => project.sessionKeys.slice(0, 1)), ...projects.flatMap((project) => project.sessionKeys.slice(1))];
}

/** "a", "a and b", "a, b and 9 more". */
export function nameSome(names: readonly string[], show = 2): string {
  if (names.length <= show) return names.join(' and ');
  if (names.length === show + 1) return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `${names.slice(0, show).join(', ')} and ${names.length - show} more`;
}

export const plural = (n: number, one: string) => `${n.toLocaleString()} ${n === 1 ? one : `${one}s`}`;

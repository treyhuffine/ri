/**
 * Composition layer over `@agentex/workspace`. The library handles every
 * git-level primitive (worktree add/remove, structured diff, checkpoints,
 * fromSource); these helpers just encode our naming rules + DB persistence
 * around the library calls.
 *
 * The library is loaded via dynamic `import()` because its package.json
 * exports only the ESM `"import"` condition. Static imports fail in CJS
 * resolution paths (the Ri CLI dispatched via tsx). Same trick
 * `src/cli/commands/skills.ts` uses for `@agentex/agent`.
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import slugify from '@sindresorhus/slugify';
import { withinDriveTimeout, worktreeRootForAgent } from './worktrees-folder';
import { sanitizeChildEnv } from '@/lib/utils/sanitize-child-env';
import { isLeftoverWorktree, leftoverStatus, recordDropped, removeLeftoverWorktree, worktreeRecord } from './leftover-worktree';
import { runWorktreeScript, stopWorktreeSetup } from './worktree-scripts';
import type { WorkspaceRecord } from '@/db/types';

export { runWorktreeScript, type WorktreeScriptResult } from './worktree-scripts';

const execFileAsync = promisify(execFile);

/**
 * Minimal structural shape for "something that points at a worktree on
 * disk." Worktree path lives on the execution now, surfaced flattened by
 * `getChatSessionWithExecution`; these helpers only need that one field,
 * so we accept it structurally rather than coupling to a full row type.
 */
export interface WorktreePointer {
  worktreePath: string | null;
  /** The chat's branch, which a worktree git has forgotten is compared with (`leftover-worktree.ts`). */
  branchName?: string | null;
}

/** Last N lines of a script's output — enough to surface the real error. */
export function tailLines(text: string, n = 20): string {
  const lines = text.replace(/\s+$/, '').split('\n');
  return lines.slice(Math.max(0, lines.length - n)).join('\n');
}

// Cached lazy-loaded module. The library has no side effects on import,
// so caching the resolved namespace avoids repeated dynamic-import overhead.
type AgentexWorkspace = typeof import('@agentex/workspace');
let cached: AgentexWorkspace | null = null;
async function loadLib(): Promise<AgentexWorkspace> {
  if (cached) return cached;
  cached = await import('@agentex/workspace');
  return cached;
}

/** The repository's own list of local files for its worktrees, as agentex names it. */
const WORKSPACE_CONFIG = 'agentex.workspace.json';

/**
 * Put the repository's own local files into a new worktree: the `fromSource`
 * block of its agentex.workspace.json (links and copies of files like
 * .env.local), the source folder's list with the worktree's overriding it
 * field by field, as agentex reads it. agentex refuses a link whose file
 * isn't there ("no silent broken symlinks"), and that failed every worktree
 * on a device without the file, a fresh copy of the project for one. So
 * Ri applies it: what's there is brought in, what isn't is skipped and named,
 * and a local file never fails the worktree. Returns what to tell the person.
 */
async function bringLocalFiles(
  handle: { path: string; copyFromSource(globs: readonly string[]): Promise<void>; linkFromSource(paths: readonly string[]): Promise<void> },
  source: string,
  agentName: string,
): Promise<string | null> {
  const read = async (dir: string): Promise<{ link?: unknown; copy?: unknown } | null> => {
    try {
      const parsed = JSON.parse(await readFile(path.join(dir, WORKSPACE_CONFIG), 'utf8')) as { fromSource?: { link?: unknown; copy?: unknown } };
      return parsed.fromSource ?? null;
    } catch {
      return null;
    }
  };
  const [base, override] = await Promise.all([read(source), read(handle.path)]);
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const link = override?.link !== undefined ? list(override.link) : list(base?.link);
  const copy = override?.copy !== undefined ? list(override.copy) : list(base?.copy);
  const missing = link.filter((rel) => !existsSync(path.join(source, rel)));
  const notes: string[] = [];
  if (missing.length > 0) {
    notes.push(`${agentName}'s folder on this device has no ${missing.join(', ')}, so this worktree has ${missing.length === 1 ? 'none' : 'none of them'}.`);
  }
  try {
    if (copy.length > 0) await handle.copyFromSource(copy);
    const present = link.filter((rel) => !missing.includes(rel));
    if (present.length > 0) await handle.linkFromSource(present);
  } catch (err) {
    notes.push(`Some local files weren't brought in: ${err instanceof Error ? err.message : String(err)}`);
  }
  return notes.length > 0 ? notes.join(' ') : null;
}

function joinWarnings(...warnings: Array<string | null>): string | null {
  const present = warnings.filter((w): w is string => !!w);
  return present.length > 0 ? present.join(' ') : null;
}

/**
 * Where a new worktree goes: the agent's own Worktree root, or
 * `<worktrees folder>/<slug>/`. The worktrees folder is this computer's choice
 * in Settings, under This computer, and `<work-dir>/worktrees` until one is
 * chosen (`worktrees-folder.ts`). Existing worktrees elsewhere stay put (the
 * DB references them by absolute path), so only new ones land there.
 */
export { worktreeRootForAgent };

export async function detectIsGit(absolutePath: string): Promise<boolean> {
  try {
    const lib = await loadLib();
    const kind = await lib.workspace.detectKind(absolutePath);
    return kind === 'git';
  } catch {
    return false;
  }
}

/**
 * Try to detect the default branch via `<remote>/HEAD`, falling back to
 * `main` then `master`. Returns null if the path isn't a git repo or none
 * of the candidates resolve.
 */
export async function detectBaseBranch(absolutePath: string, remote = 'origin'): Promise<string | null> {
  try {
    const lib = await loadLib();
    return await lib.workspace.detectDefaultBranch(absolutePath, remote);
  } catch {
    return null;
  }
}

type GitFacts = Pick<WorkspaceRecord, 'isGit' | 'baseBranch' | 'remoteName' | 'worktreeRoot'>;

/**
 * What an agent's record should say about git once its folder is `folder`.
 * It's a fact about the folder, so it's read from there whenever the folder
 * changes, as it is for a new agent. A repository keeps the base branch and
 * remote the agent has if they still mean something there (the same repo,
 * moved). A folder that isn't one clears them, since only a git agent has them.
 */
export async function gitFactsAt(folder: string, current: GitFacts): Promise<GitFacts> {
  if (!(await detectIsGit(folder))) return { isGit: false, baseBranch: null, remoteName: null, worktreeRoot: null };
  const remoteName = current.remoteName ?? 'origin';
  const base = current.isGit ? current.baseBranch : null;
  const keepsBase = !!base && !!(
    await gitOut(folder, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])
    ?? await gitOut(folder, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remoteName}/${base}^{commit}`])
  );
  return {
    isGit: true,
    baseBranch: keepsBase ? base : await detectBaseBranch(folder, remoteName),
    remoteName,
    worktreeRoot: current.worktreeRoot,
  };
}

/**
 * Slug for the session-label half of a branch name. Prefixed with the
 * workspace slug at call time: `<workspace.slug>/<session-slug>`.
 *
 * Unlabeled sessions fall back to the id's random chars, like the worktree
 * leaf. The first 8 chars of a UUIDv7 are the top of its timestamp and only
 * change every ~65 seconds, so two unlabeled starts a minute apart used to
 * ask for the same branch.
 */
export function deriveSessionLabelSlug(label: string | null | undefined, sessionId: string): string {
  const slug = label ? slugify(label) : '';
  if (slug) return slug;
  return `session-${worktreeIdSuffix(sessionId)}`;
}

/**
 * 6 hex chars from the UUIDv7's random `rand_b` portion (chars 24–29 in
 * the canonical 8-4-4-4-12 layout). Skipping the timestamp prefix means
 * sessions created in the same millisecond don't share a suffix; 24 bits
 * of entropy is plenty for collision avoidance across one workspace's
 * worktree set, and the retry loop in createWorktreeForSession catches
 * the astronomically rare collision anyway.
 */
export function worktreeIdSuffix(sessionId: string): string {
  return sessionId.slice(24, 30);
}

/**
 * Worktree directory leaf: `<workspace-slug>-<6hex>`. The workspace prefix
 * makes the leaf self-describing in surfaces that only show the dirname
 * (IDE tabs, Finder, terminal prompt) without depending on the parent
 * directory for context.
 */
export function buildWorktreeLeaf(slug: string, sessionId: string): string {
  return `${slug}-${worktreeIdSuffix(sessionId)}`;
}

export interface CreateWorktreeForSessionResult {
  path: string;
  branch: string;
  baseSha: string;
  /**
   * Non-fatal caveat about how the base was resolved — set when the remote
   * couldn't be reached and the worktree was rooted at the local ref instead.
   * The worktree is usable; it may just be behind.
   */
  warning: string | null;
}

export interface FetchPrHeadResult {
  /** Local ref the PR head was written to (deterministic: `refs/agentex/pr/<N>`). */
  ref: string;
  /** SHA the PR head resolved to at fetch time. */
  sha: string;
}

/**
 * Fetch a GitHub PR's head into a stable local ref and return the SHA.
 *
 * Uses GitHub's `refs/pull/<N>/head` mirror, which exists on the upstream
 * remote for every PR — same-repo, fork, open, closed, merged. That's the
 * one universal handle for "the current head of PR #N" that doesn't depend
 * on the user having checked the branch out locally.
 *
 * The fetch writes into `refs/agentex/pr/<N>` (not `FETCH_HEAD`) so it's
 * atomic across concurrent calls and safe to pass as a commit-ish to
 * downstream worktree operations.
 */
export async function fetchPrHead(args: {
  ws: WorkspaceRecord;
  prNumber: number;
}): Promise<FetchPrHeadResult> {
  const { ws, prNumber } = args;
  if (!ws.isGit) throw new Error('fetchPrHead called on non-git workspace');
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error(`fetchPrHead: invalid prNumber ${prNumber}`);
  }
  const remote = ws.remoteName ?? 'origin';
  const localRef = `refs/agentex/pr/${prNumber}`;
  // `+` is the force-fetch prefix — overwrites the local ref even if the PR
  // history was rewritten. Without it, a force-push to the PR would make
  // subsequent fetches fail with "non-fast-forward."
  const refspec = `+refs/pull/${prNumber}/head:${localRef}`;
  await execFileAsync('git', ['fetch', remote, refspec], { cwd: ws.cwd });
  const { stdout } = await execFileAsync('git', ['rev-parse', localRef], { cwd: ws.cwd });
  return { ref: localRef, sha: stdout.trim() };
}

/**
 * Refresh the remote-tracking ref for `baseBranch` and return the ref
 * to base the new worktree on. Touches only `refs/remotes/<remote>/...`
 * — never the user's local branch or working tree — so inflight work
 * in the source repo is unaffected.
 *
 * On fetch failure (offline, no remote configured, network error) we
 * fall back to the local branch name so worktree creation still
 * succeeds. The caller logs a warning; the worktree may end up behind.
 */
/** Remote names configured on the repo. Empty on failure — callers fall back. */
async function listRemotes(cwd: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync('git', ['remote'], { cwd });
    return stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/** First meaningful line of a git error — the rest is command echo. */
function firstLine(message: string): string {
  const line = message
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('Command failed'))[0];
  return line ?? '';
}

/**
 * Split a base ref into the remote it lives on and the branch name there:
 * `origin/main` is `origin` + `main`. A bare `main`, or a prefix that isn't a
 * configured remote (`feature/x`), is the workspace's remote + the name as given.
 *
 * Resolved from the ref itself rather than assuming the workspace default. A
 * repo with a second remote (`public/main` alongside `origin/main`) would
 * otherwise fall through an `origin/` check and fetch the wrong thing.
 */
async function splitBaseRef(
  ws: Pick<WorkspaceRecord, 'cwd' | 'remoteName'>,
  ref: string,
): Promise<{ remote: string; branch: string }> {
  const configured = ws.remoteName ?? 'origin';
  const [maybeRemote, ...rest] = ref.split('/');
  const known = rest.length > 0 && (await listRemotes(ws.cwd)).includes(maybeRemote!);
  return known ? { remote: maybeRemote!, branch: rest.join('/') } : { remote: configured, branch: ref };
}

/** Fetch one branch into its remote-tracking ref and return that ref (`origin/main`). Throws on failure. */
async function fetchRemoteBranch(cwd: string, remote: string, branch: string): Promise<string> {
  // `+src:dst` force-updates the remote-tracking ref so a force-push
  // upstream doesn't make subsequent fetches fail with "non-fast-forward."
  const refspec = `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`;
  await execFileAsync('git', ['fetch', remote, refspec], { cwd });
  return `${remote}/${branch}`;
}

async function refreshBaseFromRemote(args: {
  ws: WorkspaceRecord;
  baseBranch: string;
}): Promise<{ ref: string; fetched: boolean; warning: string | null }> {
  const { ws, baseBranch } = args;
  const { remote, branch: branchName } = await splitBaseRef(ws, baseBranch);
  try {
    const ref = await fetchRemoteBranch(ws.cwd, remote, branchName);
    return { ref, fetched: true, warning: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ref: branchName,
      fetched: false,
      // User-facing: names the consequence, not the git invocation. The full
      // command + stderr still goes to the server log via the caller's warn.
      warning:
        `Couldn't reach ${remote} to refresh ${branchName}, so this started from your `
        + `local copy and may be behind. ${firstLine(msg)}`,
    };
  }
}

/**
 * Create a git worktree for a new execution session. Branch name is
 * `<workspace.slug>/<session-slug>` with `-2`, `-3`, ... suffixes when the
 * branch already exists. Worktree path uses the session id (not the slug)
 * so two sessions sharing a label can't collide on disk.
 *
 * The base branch is fetched from the configured remote before the worktree
 * is rooted, so a new execution always starts at the latest upstream commit
 * regardless of how stale the user's local clone is. That applies to the
 * default "+" flow AND to an explicitly picked branch — see the refresh
 * comment inline for why the latter can't be trusted as-is.
 *
 * The exception is a PR head (`refs/agentex/pr/<N>`), which `fetchPrHead`
 * has already fetched. A failed fetch is non-fatal: the worktree is rooted
 * at the local ref and a warning is logged, so being offline degrades to
 * "possibly behind" rather than "can't start work."
 */
export async function createWorktreeForSession(args: {
  ws: WorkspaceRecord;
  sessionId: string;
  sessionLabel: string | null | undefined;
  /** Override the workspace's default base branch — used by "Create from"
   *  flows where the user picks an existing PR head, branch, or issue
   *  base. Falls back to `ws.baseBranch` when omitted. */
  baseBranchOverride?: string | null;
}): Promise<CreateWorktreeForSessionResult> {
  const { ws, sessionId, sessionLabel, baseBranchOverride } = args;
  if (!ws.isGit) {
    throw new Error('createWorktreeForSession called on non-git workspace');
  }
  const trimmedOverride = baseBranchOverride?.trim();
  const requestedBase = trimmedOverride || ws.baseBranch;
  if (!requestedBase) {
    throw new Error(`Workspace ${ws.slug} has no baseBranch`);
  }
  // Where it goes first: a worktrees folder on a drive that isn't connected
  // fails now, not after waiting on the remote.
  const root = await worktreeRootForAgent(ws);
  // Refresh from the remote before rooting the worktree, so a new execution
  // starts at the latest upstream commit however stale the local clone is.
  //
  // The one override we DON'T refresh is a PR head: `fetchPrHead` just fetched
  // `refs/agentex/pr/<N>` moments ago, and re-fetching a branch by that name
  // would fail. Every other override still needs the fetch — a remote-tracking
  // ref like `origin/main` is only as fresh as the last `git fetch`, and the
  // launcher re-attaches a remembered base branch on every open, so trusting
  // overrides wholesale meant one branch pick silently disabled the refresh
  // for that workspace from then on, drifting further behind every day.
  // Anything except an already-fetched PR ref gets refreshed. Deciding WHICH
  // remote is `refreshBaseFromRemote`'s job — it reads the ref's own prefix, so
  // a second remote is handled rather than silently skipped.
  const alreadyFetchedRef = !!trimmedOverride && trimmedOverride.startsWith('refs/');
  let baseBranch = requestedBase;
  let warning: string | null = null;
  if (!alreadyFetchedRef) {
    const refreshed = await refreshBaseFromRemote({ ws, baseBranch: requestedBase });
    baseBranch = refreshed.ref;
    if (refreshed.warning) {
      console.warn(`[workspaces] ${refreshed.warning}`);
      warning = refreshed.warning;
    }
  }
  const lib = await loadLib();
  // Worktree leaf is `<workspace-slug>-<6hex>` so the dirname carries
  // context in IDE tabs / Finder where you only see the leaf. The 6 hex
  // chars come from the UUIDv7's random portion (not the timestamp
  // prefix) so burst-created sessions don't share a suffix. The full
  // session id remains the DB primary key — this is purely a handle.
  const worktreeLeafBase = buildWorktreeLeaf(ws.slug, sessionId);
  const labelSlug = deriveSessionLabelSlug(sessionLabel, sessionId);
  const baseBranchName = `${ws.slug}/${labelSlug}`;

  for (let attempt = 1; attempt <= 5; attempt++) {
    const branch = attempt === 1 ? baseBranchName : `${baseBranchName}-${attempt}`;
    const worktreeLeaf = attempt === 1 ? worktreeLeafBase : `${worktreeLeafBase}-${attempt}`;
    const worktreePath = path.join(/* turbopackIgnore: true */ root, worktreeLeaf);
    if (existsSync(worktreePath)) continue;
    try {
      const handle = await lib.workspace.create({
        kind: 'git',
        source: ws.cwd,
        baseBranch,
        path: worktreePath,
        branch,
        // The repository's local files are brought in below, without
        // failing the worktree over one this device doesn't have.
        applyFromSource: false,
      });
      if (handle.kind !== 'git') {
        throw new Error('Expected git workspace handle');
      }
      const localFiles = await bringLocalFiles(handle, ws.cwd, ws.name);
      // Copy user-configured files (default `.env*`) into the new worktree
      // so secrets / local configs travel with the session. Failures here
      // shouldn't kill the worktree — log and continue; the user can re-
      // run a copy from settings later.
      // The worktree is "ready" the instant its tracked files are checked out.
      // `filesToCopy` (.env etc.) AND the `setupCommand` (deps) both run in the
      // BACKGROUND afterwards (see `provisionWorktreeForSession`) so chat + the
      // file tree come up immediately; those files appear lazily as they land.
      return {
        path: handle.path,
        branch,
        baseSha: handle.git.baseSha,
        warning: joinWarnings(warning, localFiles),
      };
    } catch (err) {
      if (err instanceof lib.BranchExistsError || lostBranchRace(err, branch)) continue;
      throw err;
    }
  }
  throw new Error(`Could not allocate a unique branch from ${baseBranchName}`);
}

/**
 * Another create took the branch between agentex's existence check and its
 * `git worktree add -b`. agentex maps git's "a branch named ... already
 * exists" to `BranchExistsError` but not the ref-lock wording git uses when
 * the two land at the same moment, so it arrives here as a plain error.
 */
function lostBranchRace(err: unknown, branch: string): boolean {
  const stderr = err && typeof err === 'object' && 'stderr' in err ? String((err as { stderr: unknown }).stderr) : '';
  const text = `${stderr}\n${err instanceof Error ? err.message : ''}`;
  return text.includes(`cannot lock ref 'refs/heads/${branch}'`) && text.includes('reference already exists');
}

/**
 * Whether git has a worktree at `worktreePath`, on disk now or not. Archiving
 * takes a chat's worktree out of git, so one that's still there was never
 * removed: its drive was away at the time, and it holds whatever the chat left
 * in it. True when git can't say, so nothing is given up on a guess.
 */
export async function gitHasWorktree(ws: WorkspaceRecord, worktreePath: string): Promise<boolean> {
  // git looks at each worktree as it lists them, and a hung drive never answers.
  const listed = await withinDriveTimeout(gitOut(ws.cwd, ['worktree', 'list', '--porcelain'])).catch(() => null);
  if (listed === null) return true;
  return listed
    .split('\n')
    .some((line) => line.startsWith('worktree ') && path.resolve(/* turbopackIgnore: true */ line.slice('worktree '.length)) === worktreePath);
}

/** A chat's branch is there, but it couldn't be checked out anywhere. The message is for the person. */
export class WorktreeResumeError extends Error {
  constructor(branch: string, cause: unknown) {
    const text = cause && typeof cause === 'object' && 'stderr' in cause && cause.stderr ? String(cause.stderr) : cause instanceof Error ? cause.message : '';
    const said = text.split('\n').findLast((line) => line.startsWith('fatal:'))?.slice('fatal:'.length).trim() || text.trim();
    super(`Ri couldn't reopen this chat on its branch, ${branch}.${said ? ` Git says: ${said}` : ''}`, { cause });
    this.name = 'WorktreeResumeError';
  }
}

/**
 * Resume an archived session by recreating its worktree at the *original*
 * path with the *original* branch checked out. Companion to
 * `createWorktreeForSession`: rather than spawning a fresh branch off
 * `ws.baseBranch`, this reuses the branch that survived archive (the lib
 * removes the worktree but, by default, not the branch ref). Preserves
 * git state exactly AND keeps the cwd stable so downstream tools that
 * key off cwd — notably Claude Code, whose transcript dir is
 * `~/.claude/projects/<escape(cwd)>/<sid>.jsonl` — find their existing
 * state without a migration step.
 *
 * The branch matters more than the path. When the original path can't be had
 * (its drive isn't connected and the worktrees folder is somewhere else now,
 * or something took it), the branch is checked out in the folder new
 * worktrees go in. When that fails too, such as a branch checked out
 * elsewhere, this throws rather than start over on a fresh branch, which
 * would leave the chat's commits on a branch it no longer knows about.
 *
 * Returns `null` to signal "fall back to `createWorktreeForSession`": the
 * workspace isn't git, or the branch is gone and the original path can't be
 * had either.
 *
 * Implemented via `lib.workspace.create({ reuseBranch: true })` (added in
 * `@agentex/workspace@0.0.4`): if the branch exists, the lib does
 * `git worktree add <path> <branch>` and re-runs the `fromSource` copy
 * automatically; if it doesn't, the lib falls through to its normal
 * create-new path, which produces a fresh branch at the same path off
 * `ws.baseBranch`. Either outcome lands at the same cwd, which is what
 * matters for Claude transcript discovery.
 *
 * Never called for a worktree that may only be out of reach
 * (`worktreeOutOfReach`): it clears git's record of the one at the original path.
 */
export async function resumeWorktreeForSession(args: {
  ws: WorkspaceRecord;
  /** Null when it's no longer known: a reopen that failed keeps only the branch. */
  worktreePath: string | null;
  branch: string;
  sessionId: string;
}): Promise<CreateWorktreeForSessionResult | null> {
  const { ws, worktreePath, branch, sessionId } = args;
  if (!ws.isGit || !ws.baseBranch) return null;
  const branchKept = (await gitOut(ws.cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])) !== null;

  let failure: unknown = null;
  if (worktreePath && !existsSync(/* turbopackIgnore: true */ worktreePath)) {
    // A worktree whose folder was deleted by hand is still in git, which then
    // refuses its path and its branch. Without --force, so a folder that
    // turned up this instant isn't deleted with work in it.
    await gitOut(ws.cwd, ['worktree', 'remove', worktreePath]);
    try {
      return await checkOutBranchAt(ws, worktreePath, branch);
    } catch (err) {
      failure = err;
      console.error(`[resumeWorktreeForSession] could not check out ${branch} at ${worktreePath} for session ${sessionId}:`, err instanceof Error ? err.message : err);
    }
  }
  if (!branchKept) return null;

  const root = await worktreeRootForAgent(ws);
  const leaf = buildWorktreeLeaf(ws.slug, sessionId);
  const target = [leaf, ...[2, 3, 4, 5].map((n) => `${leaf}-${n}`)]
    .map((name) => path.join(/* turbopackIgnore: true */ root, name))
    .find((candidate) => candidate !== worktreePath && !existsSync(/* turbopackIgnore: true */ candidate));
  try {
    if (target) return await checkOutBranchAt(ws, target, branch);
  } catch (err) {
    failure = err;
  }
  throw new WorktreeResumeError(branch, failure);
}

/** A worktree at `target` on `branch`: the one that's there, or a new one off the base when there isn't one. */
async function checkOutBranchAt(ws: WorkspaceRecord, target: string, branch: string): Promise<CreateWorktreeForSessionResult> {
  const lib = await loadLib();
  const handle = await lib.workspace.create({
    kind: 'git',
    source: ws.cwd,
    baseBranch: ws.baseBranch!,
    path: target,
    branch,
    reuseBranch: true,
    // The repository's local files are brought in below, as for a new
    // worktree: never failing it over one this device doesn't have.
    applyFromSource: false,
  });
  if (handle.kind !== 'git') throw new Error('Expected git workspace handle');
  // filesToCopy (.env etc.) + the setupCommand both run in the background
  // after the worktree is marked ready (see `provisionWorktreeForSession`) —
  // a recreated worktree is just as fresh as a brand-new one, and we don't
  // block on either.
  //
  // The original branch is at its original base, so there's no remote
  // refresh to caveat.
  return { path: handle.path, branch, baseSha: handle.git.baseSha, warning: await bringLocalFiles(handle, ws.cwd, ws.name) };
}

/**
 * List remote-tracking branches in a workspace, most recently committed first.
 * Used by the "Create from → Branch" flow. Strips the `origin/HEAD ->
 * origin/main` symbolic ref entry that's noise in a picker.
 *
 * The sort is what makes the list usable on a long-lived repo: `for-each-ref`
 * defaults to refname order, so an alphabetical picker buries the branch you
 * pushed ten minutes ago somewhere in the four hundred you didn't.
 */
export async function listWorkspaceBranches(ws: WorkspaceRecord): Promise<string[]> {
  if (!ws.isGit) return [];
  try {
    // Plain git rather than an agentex handle: listing refs needs no base, and
    // the workspace's own checkout has none to give (see `openSourceCheckout`).
    const { stdout } = await execFileAsync(
      'git',
      ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/remotes/'],
      { cwd: ws.cwd, maxBuffer: 8 * 1024 * 1024 },
    );
    return stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      // Drop the symbolic HEAD pointer (e.g., "origin/HEAD") — a duplicate
      // of whatever main is.
      .filter((line) => !line.endsWith('/HEAD'))
      // `%(refname:short)` collapses `refs/remotes/origin/HEAD` all the way
      // down to a bare `origin` when that symref is the only thing
      // disambiguating it, which slips past the check above. A short name
      // with no slash is a remote, never a branch.
      .filter((line) => line.includes('/'));
  } catch (err) {
    console.error('[workspaces] listWorkspaceBranches failed:', err);
    return [];
  }
}

/**
 * Re-open an existing worktree for diff stats / status. Returns null if
 * the worktree path no longer exists on disk (multi-device, user deleted).
 *
 * A session running in the workspace's own checkout (Live mode, imported
 * chats: `worktreePath === ws.cwd`) opens through `openSourceCheckout`, since
 * agentex holds no base for a folder it didn't create.
 */
export async function openWorktreeHandle(
  session: WorktreePointer & { baseSha?: string | null },
  ws: Pick<WorkspaceRecord, 'cwd' | 'baseBranch' | 'remoteName'>,
): Promise<import('@agentex/workspace').Workspace | null> {
  if (!session.worktreePath) return null;
  const lib = await loadLib();
  let handle: import('@agentex/workspace').Workspace;
  try {
    if (session.worktreePath === ws.cwd) return await openSourceCheckout(ws, session.baseSha);
    handle = await openWorktreeOrTheirs(session.worktreePath, ws, session.baseSha);
  } catch (err) {
    if (err instanceof lib.WorkspaceNotFoundError) return null;
    throw err;
  }

  // Re-anchor the diff base to the LIVE merge-base of HEAD and the base branch,
  // instead of the `baseSha` frozen in the worktree metadata at create time.
  //
  // The frozen value is correct and stable for an isolated feature-branch
  // worktree until the base moves into it: after a pull, the frozen value
  // attributes everything the pull brought in to the session. merge-base(HEAD,
  // base) is the true divergence point, identical to the frozen value before a
  // pull and self-correcting to "just this session's own changes" after one.
  // (In-place sessions hit the extreme version of this, the phantom "+211k /
  // -8.4k" diff, which `openSourceCheckout` resolves the same way.) Every
  // consumer (in-session diff view, per-file original content, tree status)
  // reads `ws.git.baseSha`, so fixing it here fixes all of them at once.
  if (handle.kind === 'git') {
    const liveBase = await resolveLiveBaseSha(session.worktreePath, handle.git.base);
    if (liveBase && liveBase !== handle.git.baseSha) {
      try {
        return await lib.workspace.open(session.worktreePath, {
          source: ws.cwd,
          baseSha: liveBase,
        });
      } catch {
        // Re-open failed unexpectedly — fall back to the handle we already hold
        // (frozen base). Refining the base must never break opening a worktree.
      }
    }
  }
  return handle;
}

/**
 * A worktree Ri made, whose base agentex wrote down, or one the person made
 * themselves, which has none: an imported chat stays in the worktree it ran in
 * (`createImportSkeleton`). That one opens on the agent's base branch, as the
 * agent's own checkout does.
 */
async function openWorktreeOrTheirs(
  worktreePath: string,
  ws: Pick<WorkspaceRecord, 'cwd' | 'baseBranch' | 'remoteName'>,
  baseSha?: string | null,
): Promise<import('@agentex/workspace').Workspace> {
  const lib = await loadLib();
  try {
    return await lib.workspace.open(worktreePath, { source: ws.cwd });
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes('no base metadata')) throw err;
    return openSourceCheckout(ws, baseSha, worktreePath);
  }
}

/** Git's well-known empty tree: the base of a repo with no commits yet. */
const EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

async function gitOut(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', args, { cwd, env: sanitizeChildEnv(), timeout: 10_000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Open a folder the user owns (an agent's own folder, not a worktree we
 * made) as a read handle. Returns null when the folder is gone: callers fall
 * back to a plain listing and direct reads.
 *
 * A git checkout opens with an explicit base: its current branch at HEAD
 * (`HEAD` itself when detached, mid-rebase or bisecting). Status flags and
 * the diff "old" side then mean what they should for the user's own folder,
 * uncommitted changes. An unborn repo bases on the empty tree, so every file
 * reads as added. Anything else opens bare.
 *
 * The base is never read from agentex's worktree metadata. agentex only
 * records a base for worktrees it created, so a main checkout has none: 0.0.5
 * throws "has no base metadata". 0.0.4 resolved the metadata path against the
 * server process's cwd instead, so it read *Ri's own* repo's metadata, or threw
 * where there was none.
 */
export async function openFolderHandle(cwd: string): Promise<import('@agentex/workspace').Workspace | null> {
  if (!existsSync(cwd)) return null;
  const lib = await loadLib();
  try {
    if ((await lib.workspace.detectKind(cwd)) !== 'git') return await lib.workspace.open(cwd, { source: cwd });
    const [branch, head] = await Promise.all([
      gitOut(cwd, ['symbolic-ref', '--short', 'HEAD']),
      gitOut(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD']),
    ]);
    return await lib.workspace.open(cwd, { source: cwd, baseBranch: branch ?? 'HEAD', baseSha: head ?? EMPTY_TREE_SHA });
  } catch (err) {
    if (err instanceof lib.WorkspaceNotFoundError) return null;
    throw err;
  }
}

/**
 * Open the workspace's own checkout (Live mode, the Live freshness control)
 * with its base spelled out from our records, for the same reason
 * `openFolderHandle` does: agentex holds no base for a folder it didn't create.
 * Unlike that one, this base is the workspace's base branch, because these
 * callers ask "what did this checkout change relative to `main`" and "pull
 * `main` in", not "what's uncommitted".
 *
 * The base is the remote-tracking ref (`origin/main`) when it exists, else the
 * local branch. The sha is the live merge-base of HEAD with it, so commits made
 * here but not yet pushed count as this checkout's changes and upstream history
 * doesn't. Without a merge-base it falls back to `fallbackSha` (an execution's
 * recorded start), then HEAD, then the empty tree.
 *
 * `folder` is a worktree of that checkout the person made, opened the same way.
 *
 * Throws `WorkspaceNotFoundError` when the folder is gone.
 */
async function openSourceCheckout(
  ws: Pick<WorkspaceRecord, 'cwd' | 'baseBranch' | 'remoteName'>,
  fallbackSha?: string | null,
  folder: string = ws.cwd,
): Promise<import('@agentex/workspace').Workspace> {
  const lib = await loadLib();
  const { remote, branch } = await splitBaseRef(ws, ws.baseBranch ?? 'main');
  const tracking = `${remote}/${branch}`;
  const base = (await gitOut(folder, ['rev-parse', '--verify', '--quiet', `refs/remotes/${tracking}`]))
    ? tracking
    : branch;
  const baseSha =
    (await gitOut(folder, ['merge-base', 'HEAD', base]))
    ?? fallbackSha
    ?? (await gitOut(folder, ['rev-parse', '--verify', '--quiet', 'HEAD']))
    ?? EMPTY_TREE_SHA;
  return lib.workspace.open(folder, { source: ws.cwd, baseBranch: base, baseSha });
}

/**
 * Fetch `base` and merge (or rebase) it into `handle`: both pull buttons,
 * Live (the workspace's own checkout) and a worktree session's. The work is
 * `pullBaseInto` (branch-sync.ts), which runs in the handle's own repository
 * so the same pull works on whichever device has the worktree.
 *
 * Not agentex's `pullLatestBase`, which only takes a bare branch on
 * `origin`, while a worktree is rooted at `origin/main`. A PR head
 * (`refs/agentex/pr/<N>`) refetches the PR. Throws `MergeConflictError` on
 * conflict, leaving the tree mid-merge for the agent.
 */
export async function pullBase(args: {
  ws: WorkspaceRecord;
  handle: import('@agentex/workspace').GitWorkspace;
  base: string;
  strategy: 'merge' | 'rebase';
}): Promise<void> {
  const { pullBaseInto } = await import('./branch-sync');
  await pullBaseInto(args.handle, { strategy: args.strategy, baseBranch: args.ws.baseBranch, base: args.base });
}

/**
 * Live divergence point (merge-base) of the worktree's HEAD and its base
 * branch. Returns null when it can't be computed (no base branch, unresolvable
 * ref, detached HEAD) so the caller keeps the frozen base. Best-effort and
 * read-only — never throws.
 */
async function resolveLiveBaseSha(
  worktreePath: string,
  base: string,
): Promise<string | null> {
  const baseRef = base.trim();
  if (!baseRef) return null;
  try {
    const { stdout } = await execFileAsync('git', ['merge-base', 'HEAD', baseRef], {
      cwd: worktreePath,
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Tear down a session's worktree. Idempotent — if the path is already gone
 * we treat that as success. Throws agentex's `DirtyWorktreeError` when the
 * worktree has work that isn't committed, unless `force` is set.
 *
 * Commits the branch hasn't pushed don't stop it. Archive removes the
 * worktree and keeps the branch, and reopening checks that branch out
 * again, so they aren't lost. agentex refuses them all the same, and every
 * execution branch has some: it's rooted at `origin/main` and tracks it,
 * so each commit counts as unpushed until the first push.
 */
/** Read-only refusal check used before any harness or queue is stopped. */
export async function preflightArchiveSessionWorktree(args: { session: WorktreePointer; sourceCheckoutPath?: string; force?: boolean }): Promise<void> {
  if (!args.session.worktreePath || args.force) return;
  const lib = await loadLib();
  const status = await readWorktreeStatus(lib, args.session, args.sourceCheckoutPath, true);
  if (status?.dirty) throw new lib.DirtyWorktreeError(status);
}

export async function archiveSessionWorktree(args: {
  session: WorktreePointer;
  /** Workspace teardown script, run in the worktree before removal (optional). */
  teardownCommand?: string | null;
  /** Source checkout path, exported to the teardown script as $RI_SOURCE_CHECKOUT_PATH. */
  sourceCheckoutPath?: string;
  force?: boolean;
}): Promise<void> {
  if (!args.session.worktreePath) return;
  const worktreePath = args.session.worktreePath;
  const lib = await loadLib();

  // git no longer checks a worktree it has forgotten, so nothing looks after
  // this does. Setup stops first there: it could still write something.
  const leftover = await isLeftoverWorktree(worktreePath, args.sourceCheckoutPath);
  if (leftover) await stopWorktreeSetup(worktreePath);

  // Refuse before the teardown, not after it: a teardown stops what the
  // worktree runs, and an archive the person then cancels to review the
  // files should leave all of it as it was.
  if (!args.force) {
    const status = await readWorktreeStatus(lib, args.session, args.sourceCheckoutPath);
    if (status?.dirty) throw new lib.DirtyWorktreeError(status);
  }

  if (leftover) {
    await removeLeftoverWorktree(worktreePath);
    // Clears git's record of it, if only its `.git` was missing.
    await lib.workspace.archive(worktreePath, { source: args.sourceCheckoutPath });
    return;
  }

  // Setup can still be installing. A script that keeps writing files is what
  // makes git's removal stop partway.
  await stopWorktreeSetup(worktreePath);

  // Teardown runs while the worktree still exists, and is best-effort: a failing
  // teardown must not block archive (you should always be able to clean up).
  if (args.teardownCommand?.trim()) {
    const res = await runWorktreeScript({
      command: args.teardownCommand,
      worktreePath,
      sourceCheckoutPath: args.sourceCheckoutPath ?? worktreePath,
    });
    if (!res.ok) {
      console.warn(`[workspaces] teardown failed (exit ${res.exitCode ?? 'unknown'}):\n${tailLines(res.output)}`);
    }
  }

  // agentex checks again as it removes, so nothing written since the read
  // above is deleted unasked. Only unpushed commits are let through.
  let force = args.force ?? false;
  const record = await worktreeRecord(worktreePath);
  for (;;) {
    try {
      await lib.workspace.archive(worktreePath, { force });
      return;
    } catch (err) {
      if (err instanceof lib.WorkspaceNotFoundError) return;
      if (!force && err instanceof lib.DirtyWorktreeError && !err.status.dirty) {
        force = true;
        continue;
      }
      // git drops its record only once its own checks have passed and it has
      // started deleting, so finish what it left behind.
      if (record && recordDropped(record)) {
        await removeLeftoverWorktree(worktreePath);
        return;
      }
      throw err;
    }
  }
}

/**
 * The worktree's git status, or null when it can't be read (gone, or not a
 * worktree agentex can open). Null skips only the early refusal: agentex's
 * own check at removal still guards the files.
 */
async function readWorktreeStatus(
  lib: AgentexWorkspace,
  session: WorktreePointer,
  source: string | undefined,
  strict = false,
): Promise<import('@agentex/workspace').WorkspaceStatus | null> {
  const worktreePath = session.worktreePath!;
  // Outside the try: archiving deletes a leftover itself, with no later check
  // to catch what a failed read would have shown.
  if (source && await isLeftoverWorktree(worktreePath, source)) return leftoverStatus(worktreePath, source, session.branchName);
  try {
    // Status does not depend on the original base. Older/manual worktrees can
    // lack agentex metadata and still need a read-only dirty check.
    const handle = await lib.workspace.open(worktreePath, { ...(source && source !== worktreePath ? { source } : {}), baseBranch: 'HEAD' });
    if (handle.kind !== 'git') return null;
    const status = await handle.git.status();
    if (!status.untracked.some((p) => p.endsWith('/'))) return status;
    return { ...status, untracked: await listUntrackedFiles(worktreePath, status.untracked) };
  } catch (error) {
    if (strict && existsSync(/* turbopackIgnore: true */ worktreePath)) throw error;
    return null;
  }
}

/**
 * Every untracked file on its own, where git status folds a new folder into
 * one `dir/` entry: the person deciding should see the files they'd lose,
 * not just the folder holding them. Ignored files stay out, as in status.
 * Falls back to the folded list if git can't list them.
 */
async function listUntrackedFiles(worktreePath: string, folded: string[]): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync('git', ['ls-files', '--others', '--exclude-standard', '-z'], {
      cwd: worktreePath,
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout.split('\0').filter(Boolean).sort();
  } catch {
    return folded;
  }
}

// ─── Source-checkout freshness (Live mode) ────────────────────

export interface WorkspaceBaseStatus {
  /** Branch currently checked out in the workspace directory. */
  branch: string | null;
  /** The workspace's configured base branch, e.g. `main`. */
  base: string;
  /** Commits the base has that this checkout doesn't. */
  behind: number;
  /** Uncommitted changes present — a pull would refuse. */
  dirty: boolean;
  /** Set when the remote couldn't be reached, so `behind` may be understated. */
  warning: string | null;
}

/**
 * Measure the workspace's own checkout against its base branch.
 *
 * Fetches first, because ahead/behind is computed against the local
 * remote-tracking ref: on a clone that hasn't fetched in days, git reports
 * "0 behind" with total confidence. A fetch failure still returns counts,
 * flagged — stale numbers plus a caveat beat a blank panel.
 *
 * `dirty` comes from the library. `behind` does NOT: `status().behind` measures
 * distance from the current branch's own upstream, which is only the base
 * branch when you happen to be sitting on it. The button next to this pulls the
 * BASE, so the number beside it has to measure the same thing.
 */
export async function getWorkspaceBaseStatus(ws: WorkspaceRecord): Promise<WorkspaceBaseStatus> {
  const base = ws.baseBranch ?? 'main';
  const refreshed = await refreshBaseFromRemote({ ws, baseBranch: base });

  const handle = await openSourceCheckout(ws);
  const dirty = handle.kind === 'git' ? (await handle.git.status()).dirty : false;
  const branch = handle.kind === 'git' ? handle.git.branch : null;

  let behind = 0;
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['rev-list', '--count', `HEAD..${refreshed.ref}`],
      { cwd: ws.cwd },
    );
    behind = parseInt(stdout.trim(), 10) || 0;
  } catch {
    // Base ref unresolvable (fresh clone, renamed default) — report 0 rather
    // than failing the whole panel.
  }

  return { branch, base, behind, dirty, warning: refreshed.warning };
}

/**
 * Merge the base branch into the workspace's own checkout.
 *
 * The fetch+merge is `pullBase`, the same call the per-session pull route
 * uses, so both paths behave identically.
 *
 * Guarded on a clean tree first. Live mode's contract is that the agent works
 * in the directory the user is looking at, so merging on top of uncommitted
 * work would risk their changes to solve a problem they didn't raise.
 */
export async function pullWorkspaceBase(
  ws: WorkspaceRecord,
  opts: { strategy?: 'merge' | 'rebase' } = {},
): Promise<
  { ok: true; behind: number } | { ok: false; code: 'dirty_worktree' | 'error'; message: string }
> {
  if (!ws.isGit) return { ok: false, code: 'error', message: 'Not a git workspace' };

  const status = await getWorkspaceBaseStatus(ws);
  if (status.dirty) {
    return {
      ok: false,
      code: 'dirty_worktree',
      message:
        'You have uncommitted changes here. Commit or stash them first — pulling would merge on top of your work.',
    };
  }

  const handle = await openSourceCheckout(ws);
  if (handle.kind !== 'git') return { ok: false, code: 'error', message: 'Not a git workspace' };
  // MergeConflictError propagates to the route, which maps it to a 409 the
  // same way the per-session pull does.
  await pullBase({ ws, handle, base: status.base, strategy: opts.strategy ?? 'merge' });
  return { ok: true, behind: status.behind };
}

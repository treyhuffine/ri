'use client';

import { useSyncExternalStore } from 'react';
import type { LaunchChip } from '@/lib/executions/launch-draft';
import type { LaunchHarnessSelection } from './launch-controls';

/**
 * Imperative open/close store for the execution launcher.
 *
 * Module-level for the same reason settings is (see `settings-store.ts`):
 * the launcher is reachable from the workspace row, the rail's Create, the
 * Recent feed, and a session's row menu. Threading `onOpenLauncher` down
 * four component chains to reach three separate mount sites is exactly the
 * prop-drilling the settings store was written to kill.
 *
 * `workspaceId` is a *seed*, not a constraint. The modal renders it as a
 * changeable chip, so opening from a row prefills that workspace while
 * still allowing a launch into a different one. An explicit `null` opens it
 * with no agent picked (the rail's Create): the person writes the prompt and
 * picks where it runs, in either order.
 */
/** Optional seed for "Start with agent": the task this execution will own,
 * plus its title/body which the modal turns into a context chip. */
export interface LauncherSeed {
  workspaceId?: string | null;
  taskId?: string | null;
  pullRequest?: { url: string; repo: string; number: number };
  contextTitle?: string | null;
  contextBody?: string | null;
  onCancel?: () => void;
}

/** What a start that failed had picked, for New chat to open with again. Its words are in the draft. */
export interface ReturnedLaunch {
  workspaceId: string;
  chips: LaunchChip[];
  harnessPick: LaunchHarnessSelection | null;
  /** The computer picked for it, over the agent's default. */
  runOnPick: { workspaceId: string; deviceId: string } | null;
  taskId: string | null;
}

interface LauncherState {
  open: boolean;
  workspaceId: string | null;
  seed: LauncherSeed | null;
  /** Opened with no agent picked (`workspaceId: null`). The modal must not fill one in. */
  pickAgent: boolean;
  /** A start from this draft failed, and this opening is to try it again. */
  returned: ReturnedLaunch | null;
  /** Bumped on every open so the modal can reset its draft without an effect. */
  nonce: number;
}

let state: LauncherState = { open: false, workspaceId: null, seed: null, pickAgent: false, returned: null, nonce: 0 };
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/**
 * The draft New chat writes in. Opened with no agent, it's the launcher's own
 * and stays put while an agent is picked. Keyed to the agent, a pick would swap
 * in that agent's draft over what you typed. An address is encoded, since a
 * scoped draft key is told apart by its colons (`draftIdentity`).
 */
export function launcherDraftKey({ seed, pickAgent, workspaceId }: { seed: LauncherSeed | null; pickAgent: boolean; workspaceId: string | null }): string | undefined {
  if (seed?.pullRequest) return `launcher:pr-${encodeURIComponent(seed.pullRequest.url)}`;
  return pickAgent ? 'launcher:new' : workspaceId ? `launcher:${workspaceId}` : undefined;
}

const returned = new Map<string, ReturnedLaunch>();
/** Keep what a failed start had picked until New chat next opens on its draft, or `null` once that draft has been started. */
export function returnLaunch(draftKey: string, launch: ReturnedLaunch | null): void {
  if (launch) returned.set(draftKey, launch);
  else returned.delete(draftKey);
}
function takeReturned(draftKey: string | undefined, seed: LauncherSeed | null): ReturnedLaunch | null {
  const launch = draftKey ? returned.get(draftKey) : undefined;
  // A task brings its own context, and never another's.
  if (!draftKey || !launch || (seed?.taskId && seed.taskId !== launch.taskId)) return null;
  returned.delete(draftKey);
  return launch;
}

/** Open the launcher. Pass a workspace id (a seed, not a constraint), a full
 * seed object for "Start with agent", or `{ workspaceId: null }` to open with
 * no agent picked. A seed that leaves the workspace out reopens on the last
 * agent the launcher was seeded with. */
export function openLauncher(arg?: string | LauncherSeed | null): void {
  const seed: LauncherSeed | null =
    typeof arg === 'string' ? { workspaceId: arg } : arg ?? null;
  const pickAgent = seed?.workspaceId === null;
  // Remembered across an agent-less open, so the next seeded one still
  // falls back to the agent it fell back to before.
  const workspaceId = seed?.workspaceId ?? state.workspaceId;
  state = {
    open: true,
    workspaceId,
    seed,
    pickAgent,
    returned: takeReturned(launcherDraftKey({ seed, pickAgent, workspaceId }), seed),
    nonce: state.nonce + 1,
  };
  emit();
}

export function closeLauncher(reason: 'cancelled' | 'launched' = 'cancelled'): void {
  if (!state.open) return;
  const cancel = reason === 'cancelled' ? state.seed?.onCancel : null;
  state = { ...state, open: false };
  cancel?.();
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The launcher's current state, outside React. */
export function getLauncherState(): LauncherState {
  return state;
}

export function useLauncherStore(): LauncherState {
  return useSyncExternalStore(subscribe, getLauncherState, getLauncherState);
}

'use client';

import { DISCOVERY_KEY } from '@/components/settings/sections/imports-section';
import { apiErrorText } from '@/lib/api/client';
import { invalidateWorkspaceViews } from '@/lib/query/work-view-invalidation';
import { trpcClient } from '@/lib/trpc/client';
import { rpcOptions } from '@/lib/trpc/request-options';
import { queryOptions, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { chosenProjects, importOrder, nameSome, plural, setupProjects } from './project-selection';
import { getSetup, setSetup, type ImportingProject } from './setup-store';

/**
 * Bringing in the projects chosen in first-run setup, carried on in the
 * background. It can take minutes, and nothing waits on it. The home does all
 * of it in one request and keeps count (`src/lib/import/progress.ts`), so it
 * finishes whatever happens to this page, and one that was reloaded or lost
 * its connection halfway picks up what's going on. Module-level, outside any
 * component, so leaving the chat never drops it.
 */
export interface ImportRun {
  /** `looking`: Start was pressed before the search for projects was over. */
  status: 'looking' | 'running' | 'done' | 'failed';
  projects: ImportingProject[];
  /** How many chats have been through so far, while it runs. */
  progress?: { done: number; total: number };
  /** How many chats couldn't come in, once it's done. */
  missed?: number;
  error?: string;
}

/** How often to ask how it's going. */
const PROGRESS_MS = 3_000;

let run: ImportRun | null = null;
const listeners = new Set<() => void>();

function set(next: ImportRun | null) {
  run = next;
  for (const listener of listeners) listener();
}

const isBusy = () => run?.status === 'looking' || run?.status === 'running';

/**
 * This computer's projects from other AI tools, looked for as soon as the
 * card opens (it can take a while), under the same cache key as Settings,
 * Imports so either shows what the other found.
 */
export function importDiscoveryQuery() {
  return queryOptions({
    queryKey: [...DISCOVERY_KEY, 'here'],
    // A long history on a busy computer takes a while, and nothing waits on it.
    queryFn: () => trpcClient.imports.agentsGet.query({}, rpcOptions({ timeoutMs: 5 * 60_000 })),
    staleTime: 30_000,
    retry: false,
  });
}

/**
 * Bring in the ticked folders (`picked`, null for the active ones), waiting
 * for the search first when it isn't over. `before`: the projects of a try
 * that lost some, which stay the ones it's about.
 */
export async function bringInProjects(qc: QueryClient, picked: string[] | null, before: ImportingProject[] = []): Promise<void> {
  if (isBusy() || picked?.length === 0) return;
  setSetup({ importing: [] });
  set({ status: 'looking', projects: before });
  const query = importDiscoveryQuery();
  let discovery = qc.getQueryData(query.queryKey);
  try {
    discovery ??= await qc.fetchQuery(query);
  } catch (err) {
    // Still asked for: a reload cancels the search too, and the next page looks again.
    return set({ status: 'failed', projects: before, error: apiErrorText(err) });
  }
  const chosen = chosenProjects(setupProjects(discovery), picked);
  if (chosen.length === 0) {
    setSetup({ importing: null });
    return set(before.length > 0 ? { status: 'done', projects: before } : null);
  }

  const projects = before.length > 0 ? before : chosen.map(({ folder, name }) => ({ folder, name }));
  setSetup({ importing: projects });
  set({ status: 'running', projects });
  let answered = false;
  void follow(qc, () => answered);
  try {
    const result = await trpcClient.imports.agentsPost.mutate(
      { body: { sessionKeys: importOrder(chosen) } },
      rpcOptions({ timeoutMs: 60 * 60_000 }),
    );
    answered = true;
    finish(qc, projects, { imported: result.importedSessions + result.syncedSessions, missed: result.failures.length });
  } catch {
    answered = true;
    // Losing the answer isn't losing the work: the home carries on with it.
    await outcome(qc, projects);
  }
}

/** A page opened while they were coming in: go on from where the home is, or from the start if it was never asked. */
export function resumeImport(qc: QueryClient): void {
  const projects = getSetup().importing;
  if (run || !projects) return;
  if (projects.length === 0) return void bringInProjects(qc, getSetup().projects);
  set({ status: 'running', projects });
  void outcome(qc, projects);
}

/** For the main chat, used or not: a reload never loses what Start asked for. */
export function useResumeImport(enabled = true): void {
  const qc = useQueryClient();
  useEffect(() => { if (enabled) resumeImport(qc); }, [enabled, qc]);
}

/** Whether some of it is still to come in, and worth asking for again. */
export const canRetryImport = (of: ImportRun | null): boolean => of?.status === 'failed' || (of?.status === 'done' && !!of.missed);

/** Again, with whatever hasn't come in yet. */
export async function retryImport(qc: QueryClient): Promise<void> {
  if (!run || !canRetryImport(run)) return;
  const { projects } = run;
  qc.removeQueries({ queryKey: importDiscoveryQuery().queryKey });
  await bringInProjects(qc, projects.length > 0 ? projects.map((project) => project.folder) : getSetup().projects, projects);
}

/** Wait for the home to be done, and take the result from there. It has none when it restarted halfway. */
async function outcome(qc: QueryClient, projects: ImportingProject[]): Promise<void> {
  const last = await follow(qc);
  if (last) finish(qc, projects, last);
  else fail(qc, projects, 'It stopped before all of them were in.');
}

/**
 * Keep the count and the list of agents up to date while the home works.
 * Ends when nothing is coming in any more, with how the last import ended, or
 * when `stop` says the answer came another way.
 */
async function follow(qc: QueryClient, stop?: () => boolean): Promise<{ imported: number; missed: number } | null> {
  let seen = -1;
  for (;;) {
    // A home that can't be reached is restarting or out of reach. Ask again.
    const now = await trpcClient.imports.progress.query().catch(() => undefined);
    if (stop?.()) return null;
    if (now?.running && now.running.done !== seen) {
      seen = now.running.done;
      if (run?.status === 'running') set({ ...run, progress: now.running });
      if (seen > 0) void refreshAgents(qc);
    }
    if (now && !now.running && !stop) return now.last;
    await new Promise((resolve) => setTimeout(resolve, PROGRESS_MS));
    if (stop?.()) return null;
  }
}

function finish(qc: QueryClient, projects: ImportingProject[], { imported, missed }: { imported: number; missed: number }) {
  if (imported === 0 && missed > 0) return fail(qc, projects, 'None of their chats could be read.');
  const from = `From ${nameSome(projects.map((project) => project.name))}`;
  set({ status: 'done', projects, missed });
  settle(qc);
  toast.success(`Brought in ${plural(imported, 'chat')}`, missed > 0
    ? { description: `${from}. ${plural(missed, 'chat')} couldn’t come in.`, action: tryAgain(qc) }
    : { description: from });
}

function fail(qc: QueryClient, projects: ImportingProject[], error: string) {
  set({ status: 'failed', projects, error });
  settle(qc);
  toast.error('Couldn’t bring all your projects in', { description: error, action: tryAgain(qc) });
}

const tryAgain = (qc: QueryClient) => ({ label: 'Try again', onClick: () => void retryImport(qc) });

function settle(qc: QueryClient) {
  setSetup({ importing: null });
  void refreshAgents(qc);
  void qc.invalidateQueries({ queryKey: DISCOVERY_KEY });
}

const refreshAgents = (qc: QueryClient) =>
  Promise.all([invalidateWorkspaceViews(qc), qc.invalidateQueries({ queryKey: ['sessions', 'rail'] })]);

/** How it's going, for code outside a component. */
export const currentImportRun = (): ImportRun | null => run;

export function useImportRun(): ImportRun | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    currentImportRun,
    () => null,
  );
}

/** For tests: nothing running. */
export function resetImportRun(): void {
  run = null;
}

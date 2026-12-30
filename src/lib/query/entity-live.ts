import type { QueryClient } from '@tanstack/react-query';
import type { LiveEntity } from '@/lib/realtime/bus';
import { trpc } from '@/lib/trpc/client';
import { entityKeys, isEntityProcedureKey, type EntityRoot } from './entity-keys';

/**
 * Read again what another window, an agent or the CLI changed
 * (docs/multi-window.md). The Home names the record. A window refetches it only
 * if it's on screen, and its lists once per burst, so an agent filing fifty
 * tasks is one refresh.
 *
 * An open document is safe to refetch at any time: `live-bodies.ts` keeps
 * typing apart from what's stored, and shows new text only when nothing typed
 * here is waiting to be saved.
 */
const LISTS_EVERY_MS = 300;
const ROOTS: Partial<Record<LiveEntity, EntityRoot>> = { task: 'tasks', note: 'notes', area: 'areas' };
/** History carries every version's full text, so it waits for a pause in the edits. */
const HISTORY_AFTER_MS = 1_500;
const pending = new WeakMap<QueryClient, Set<LiveEntity>>();
const histories = new WeakMap<QueryClient, Map<string, ReturnType<typeof setTimeout>>>();

export function entityUpdated(queryClient: QueryClient, entity: LiveEntity, id: string): void {
  const root = ROOTS[entity];
  if (root) void queryClient.invalidateQueries({ queryKey: entityKeys[root].detail(id) });
  if (entity === 'scratchpad') void queryClient.invalidateQueries({ queryKey: trpc.scratchpad.get.queryKey() });
  if (entity === 'execution_scratchpad') {
    void queryClient.invalidateQueries({ queryKey: trpc.executions.scratchpadGet.queryKey({ params: { id } }) });
  }
  if (root || entity === 'stream') listsSoon(queryClient, entity);
  if (entity === 'task' || entity === 'note') historySoon(queryClient, entity, id);
}

/** What the "edited by an agent" banner and History read. */
function historySoon(queryClient: QueryClient, entity: 'task' | 'note', id: string): void {
  const timers = histories.get(queryClient) ?? new Map<string, ReturnType<typeof setTimeout>>();
  histories.set(queryClient, timers);
  const key = `${entity}:${id}`;
  clearTimeout(timers.get(key));
  timers.set(key, setTimeout(() => {
    timers.delete(key);
    void queryClient.invalidateQueries({ queryKey: ['entity-versions', entity, id] });
  }, HISTORY_AFTER_MS));
}

/** A search can ask a model for its words, so it waits for a pause too. What its rows show changes at once (optimistic-entity.ts). */
const SEARCH_AFTER_MS = 1_500;
const searches = new WeakMap<QueryClient, ReturnType<typeof setTimeout>>();
function searchSoon(queryClient: QueryClient): void {
  clearTimeout(searches.get(queryClient));
  searches.set(queryClient, setTimeout(() => {
    searches.delete(queryClient);
    void queryClient.invalidateQueries({ queryKey: trpc.search.list.pathKey() });
  }, SEARCH_AFTER_MS));
}

/** After a dropped connection anything may have changed unheard, open documents included. */
export function everythingMayHaveChanged(queryClient: QueryClient): void {
  for (const root of Object.values(ROOTS)) {
    void queryClient.invalidateQueries({ queryKey: entityKeys[root].all, predicate: (query) => isEntityProcedureKey(query.queryKey, root, 'get') });
  }
  void queryClient.invalidateQueries({ queryKey: trpc.scratchpad.get.queryKey() });
  void queryClient.invalidateQueries({ queryKey: trpc.executions.scratchpadGet.pathKey() });
  for (const entity of ['task', 'note', 'area', 'stream'] as const) listsSoon(queryClient, entity);
}

function listsSoon(queryClient: QueryClient, entity: LiveEntity): void {
  searchSoon(queryClient);
  const waiting = pending.get(queryClient);
  if (waiting) { waiting.add(entity); return; }
  const changed = new Set([entity]);
  pending.set(queryClient, changed);
  setTimeout(() => {
    pending.delete(queryClient);
    for (const kind of changed) {
      const root = ROOTS[kind];
      if (!root) void queryClient.invalidateQueries({ queryKey: ['stream'] });
      else void queryClient.invalidateQueries({ queryKey: entityKeys[root].all, predicate: (query) => !isEntityProcedureKey(query.queryKey, root, 'get') });
    }
    // Links show the titles of what they point at.
    void queryClient.invalidateQueries({ queryKey: trpc.entities.backlinksTypeGet.pathKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.entities.titlesGet.pathKey() });
  }, LISTS_EVERY_MS);
}

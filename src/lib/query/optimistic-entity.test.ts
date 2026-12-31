import type { QueryKey } from '@tanstack/react-query';
import { entityKeys } from './entity-keys';
import { trpc } from '@/lib/trpc/client';
import { describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import {
  settleEntity,
  optimisticPatch,
  optimisticRemove,
  patchEntityCaches,
  projectPatchToList,
  rollbackOptimistic,
  optimisticTransition,
} from './optimistic-entity';
import { entityUpdated } from './entity-live';
import { LIST_BODY_EXCERPT_CHARS } from '@/lib/api/dto/entity-list';

// These cache tests deliberately use partial records. Erase only the data tag
// on fixture keys, while exercising the production tRPC key shape.
const fixtureKey = (key: QueryKey): QueryKey => key;

const ACTIVE = { status: 'active' } as const;
const DONE = { status: 'done' } as const;

function seed() {
  const qc = new QueryClient();
  // Single-entity caches (full record, with body).
  qc.setQueryData(fixtureKey(entityKeys.tasks.detail('t1')), { id: 't1', status: 'active', body: 'hello', title: 'A' });
  qc.setQueryData(fixtureKey(entityKeys.tasks.detail('t2')), { id: 't2', status: 'active', body: 'world', title: 'B' });
  // List caches (DTOs: no body, carry bodyExcerpt/bodyLen).
  qc.setQueryData(fixtureKey(entityKeys.tasks.list(ACTIVE)), [
    { id: 't1', status: 'active', bodyExcerpt: 'hello', bodyLen: 5, title: 'A' },
    { id: 't2', status: 'active', bodyExcerpt: 'world', bodyLen: 5, title: 'B' },
  ]);
  qc.setQueryData(fixtureKey(entityKeys.tasks.list(DONE)), [] as unknown[]);
  // A different root must never be touched.
  qc.setQueryData(fixtureKey(entityKeys.notes.detail('n1')), { id: 'n1', body: 'note', title: 'N' });
  return qc;
}

describe('projectPatchToList', () => {
  it('passes non-body patches through untouched', () => {
    expect(projectPatchToList({ status: 'done', areaId: 'a1' })).toEqual({
      status: 'done',
      areaId: 'a1',
    });
  });

  it('translates body into excerpt + length and drops the raw body', () => {
    const out = projectPatchToList({ title: 'X', body: 'abcdef' });
    expect(out).toEqual({ title: 'X', bodyExcerpt: 'abcdef', bodyLen: 6 });
    expect('body' in out).toBe(false);
  });

  it('clamps the excerpt to LIST_BODY_EXCERPT_CHARS', () => {
    const long = 'z'.repeat(LIST_BODY_EXCERPT_CHARS + 50);
    const out = projectPatchToList({ body: long });
    expect(out.bodyExcerpt).toHaveLength(LIST_BODY_EXCERPT_CHARS);
    expect(out.bodyLen).toBe(long.length);
  });

  it('represents an emptied body as a null excerpt', () => {
    expect(projectPatchToList({ body: '' })).toEqual({ bodyExcerpt: null, bodyLen: 0 });
    expect(projectPatchToList({ body: null })).toEqual({ bodyExcerpt: null, bodyLen: 0 });
  });
});

describe('typed lifecycle cache membership', () => {
  it('moves a card between lanes, leaves aggregates intact, and projects detail bodies when inserting', async () => {
    const qc = new QueryClient();
    const from = fixtureKey(entityKeys.tasks.list({ status: 'todo', orderBy: 'sortKey' }));
    const to = fixtureKey(entityKeys.tasks.list({ status: 'in_progress', orderBy: 'sortKey' }));
    const narrowed = fixtureKey(entityKeys.tasks.list({ status: 'in_progress', energy: 'deep' }));
    const deadlines = trpc.tasks.deadlines.queryKey();
    qc.setQueryData(fixtureKey(entityKeys.tasks.detail('move')), { id: 'move', status: 'todo', body: 'Full body' });
    qc.setQueryData(from, [{ id: 'move', status: 'todo', bodyExcerpt: 'Full body', bodyLen: 9 }]);
    qc.setQueryData(to, []);
    qc.setQueryData(narrowed, []);
    qc.setQueryData<unknown>(deadlines as QueryKey, [{ id: 'move', status: 'todo', hardDeadline: '2026-10-03' }]);
    const before = qc.getQueryData(deadlines);
    const snapshot = await optimisticTransition(qc, 'move', 'in_progress');
    expect(qc.getQueryData(from)).toEqual([]);
    expect(qc.getQueryData(to)).toEqual([{ id: 'move', status: 'in_progress', bodyExcerpt: 'Full body', bodyLen: 9 }]);
    expect(qc.getQueryData(narrowed)).toEqual([]);
    expect(qc.getQueryData(deadlines)).toBe(before);
    rollbackOptimistic(qc, snapshot);
    expect(qc.getQueryData(to)).toEqual([]);
    expect(qc.getQueryData(from)).toMatchObject([{ status: 'todo' }]);
    qc.setQueryData(from, []);
    await optimisticTransition(qc, 'move', 'in_progress');
    expect(qc.getQueryData(to)).toEqual([{ id: 'move', status: 'in_progress', bodyExcerpt: 'Full body', bodyLen: 9 }]);
  });
});

describe('patchEntityCaches', () => {
  it('updates the record and its list rows after a shared body save, without cancelling refetches', async () => {
    const qc = seed();
    const listKey = fixtureKey(entityKeys.tasks.list(ACTIVE));
    let resolve!: (rows: unknown[]) => void;
    const refetch = qc.fetchQuery({ queryKey: fixtureKey(entityKeys.tasks.list(DONE)), queryFn: () => new Promise<unknown[]>((r) => { resolve = r; }), staleTime: 0 });
    patchEntityCaches(qc, 'tasks', 't1', { body: 'Typed then closed', bodyRevision: 3 });
    expect(qc.getQueryData(fixtureKey(entityKeys.tasks.detail('t1')))).toMatchObject({ body: 'Typed then closed', bodyRevision: 3 });
    const row = qc.getQueryData<Array<Record<string, unknown>>>(listKey)!.find((t) => t.id === 't1')!;
    expect(row).toMatchObject({ bodyExcerpt: 'Typed then closed', bodyLen: 17, bodyRevision: 3 });
    expect('body' in row).toBe(false);
    // The refetch that was running still lands.
    resolve([{ id: 't9' }]);
    await expect(refetch).resolves.toEqual([{ id: 't9' }]);
  });
});

describe('optimisticPatch', () => {
  it('merges a field into the single-entity cache and every list, sparing other ids', async () => {
    const qc = seed();
    await optimisticPatch(qc, 'tasks', 't1', { status: 'done' });

    expect(qc.getQueryData(fixtureKey(entityKeys.tasks.detail('t1')))).toMatchObject({ id: 't1', status: 'done' });
    const list = qc.getQueryData<Array<{ id: string; status: string }>>(fixtureKey(entityKeys.tasks.list(ACTIVE)))!;
    expect(list.find((t) => t.id === 't1')!.status).toBe('done');
    // Untouched neighbours.
    expect(qc.getQueryData(fixtureKey(entityKeys.tasks.detail('t2')))).toMatchObject({ status: 'active' });
    expect(list.find((t) => t.id === 't2')!.status).toBe('active');
  });

  it('writes body into the single cache but projects it to an excerpt in lists', async () => {
    const qc = seed();
    await optimisticPatch(qc, 'tasks', 't1', { body: 'brand new body' });

    // Single cache keeps the raw body (this is what the editor already holds).
    expect(qc.getQueryData(fixtureKey(entityKeys.tasks.detail('t1')))).toMatchObject({ body: 'brand new body' });
    // List cache gets excerpt/len, never a raw body field.
    const row = qc
      .getQueryData<Array<Record<string, unknown>>>(fixtureKey(entityKeys.tasks.list(ACTIVE)))!
      .find((t) => t.id === 't1')!;
    expect(row.bodyExcerpt).toBe('brand new body');
    expect(row.bodyLen).toBe('brand new body'.length);
    expect('body' in row).toBe(false);
  });

  it('never touches a different entity root', async () => {
    const qc = seed();
    const before = qc.getQueryData(fixtureKey(entityKeys.notes.detail('n1')));
    await optimisticPatch(qc, 'tasks', 't1', { status: 'done' });
    expect(qc.getQueryData(fixtureKey(entityKeys.notes.detail('n1')))).toBe(before);
  });

  it('returns a snapshot that rolls the cache back exactly', async () => {
    const qc = seed();
    const beforeT1 = qc.getQueryData(fixtureKey(entityKeys.tasks.detail('t1')));
    const beforeList = qc.getQueryData(fixtureKey(entityKeys.tasks.list(ACTIVE)));

    const snapshot = await optimisticPatch(qc, 'tasks', 't1', { status: 'done', title: 'ZZ' });
    expect(qc.getQueryData(fixtureKey(entityKeys.tasks.detail('t1')))).toMatchObject({ status: 'done', title: 'ZZ' });

    rollbackOptimistic(qc, snapshot);
    expect(qc.getQueryData(fixtureKey(entityKeys.tasks.detail('t1')))).toEqual(beforeT1);
    expect(qc.getQueryData(fixtureKey(entityKeys.tasks.list(ACTIVE)))).toEqual(beforeList);
  });
});

describe('optimisticRemove', () => {
  it('drops the row from lists and removes the single-entity cache', async () => {
    const qc = seed();
    await optimisticRemove(qc, 'tasks', 't1');

    const list = qc.getQueryData<Array<{ id: string }>>(fixtureKey(entityKeys.tasks.list(ACTIVE)))!;
    expect(list.map((t) => t.id)).toEqual(['t2']);
    expect(qc.getQueryData(fixtureKey(entityKeys.tasks.detail('t1')))).toBeUndefined();
    // Neighbour survives.
    expect(qc.getQueryData(fixtureKey(entityKeys.tasks.detail('t2')))).toMatchObject({ id: 't2' });
  });

  it('rolls back a removal from its snapshot', async () => {
    const qc = seed();
    const beforeList = qc.getQueryData(fixtureKey(entityKeys.tasks.list(ACTIVE)));
    const beforeT1 = qc.getQueryData(fixtureKey(entityKeys.tasks.detail('t1')));

    const snapshot = await optimisticRemove(qc, 'tasks', 't1');
    rollbackOptimistic(qc, snapshot);

    expect(qc.getQueryData(fixtureKey(entityKeys.tasks.list(ACTIVE)))).toEqual(beforeList);
    expect(qc.getQueryData(fixtureKey(entityKeys.tasks.detail('t1')))).toEqual(beforeT1);
  });
});


it.each(['tasks', 'notes', 'areas', 'workspaces'] as const)('settling %s refreshes typed titles and backlinks without touching a live body', async root => {
  const qc = new QueryClient();
  const keys = [trpc.entities.titlesGet.queryKey({ query: { refs: 'task:t1' } }),
    trpc.entities.backlinksTypeGet.queryKey({ params: { type: 'task', id: 't1' } })];
  for (const key of keys) qc.setQueryData<unknown>(key as QueryKey, { title: 'Before' });
  qc.setQueryData<unknown>(entityKeys.tasks.detail('t1') as QueryKey, { body: 'Current focused editor input' });
  settleEntity(qc, root);
  for (const key of keys) expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
  // A team chip is a request to the team, so a save here doesn't refetch them all.
  const teamRecord = trpc.spaces.record.queryKey({ kind: 'task', homeId: 'team', id: 't1' }) as QueryKey;
  qc.setQueryData<unknown>(teamRecord, { title: 'Before' });
  settleEntity(qc, root);
  expect(qc.getQueryState(teamRecord)?.isInvalidated).toBe(false);
  expect(qc.getQueryData(entityKeys.tasks.detail('t1'))).toEqual({ body: 'Current focused editor input' });
  qc.clear();
});

it('leaves another record’s first load running, and its newer copy alone when the write fails', async () => {
  const qc = seed();
  let arrive!: (note: object) => void;
  const first = qc.fetchQuery({ queryKey: fixtureKey(entityKeys.tasks.detail('t3')), queryFn: () => new Promise((resolve) => { arrive = resolve; }) });
  const snapshot = await optimisticPatch(qc, 'tasks', 't1', { body: 'typed' });
  expect(qc.getQueryState(fixtureKey(entityKeys.tasks.detail('t3')))?.fetchStatus).toBe('fetching');
  arrive({ id: 't3', title: 'C' });
  await expect(first).resolves.toEqual({ id: 't3', title: 'C' });

  qc.setQueryData(fixtureKey(entityKeys.tasks.detail('t2')), { id: 't2', title: 'Changed elsewhere meanwhile' });
  rollbackOptimistic(qc, snapshot);
  expect(qc.getQueryData(fixtureKey(entityKeys.tasks.detail('t1')))).toMatchObject({ body: 'hello' });
  expect(qc.getQueryData(fixtureKey(entityKeys.tasks.detail('t2')))).toEqual({ id: 't2', title: 'Changed elsewhere meanwhile' });
  qc.clear();
});

it('settles one record without reading the others open beside it', () => {
  const qc = seed();
  settleEntity(qc, 'tasks', 't1');
  const stale = (key: QueryKey) => qc.getQueryState(key)?.isInvalidated;
  expect(stale(fixtureKey(entityKeys.tasks.detail('t1')))).toBe(true);
  expect(stale(fixtureKey(entityKeys.tasks.detail('t2')))).toBe(false);
  expect(stale(fixtureKey(entityKeys.tasks.list(ACTIVE)))).toBe(true);
  // A write that can reach other records reads them all.
  settleEntity(qc, 'tasks');
  expect(stale(fixtureKey(entityKeys.tasks.detail('t2')))).toBe(true);
  qc.clear();
});

describe('search results', () => {
  const key = trpc.search.list.queryKey({ query: { q: 'plan' } } as never) as QueryKey;
  const hits = [
    { entityType: 'task', id: 't1', title: 'A', status: 'todo', body: 'a snippet' },
    { entityType: 'note', id: 'n1', title: 'N', status: 'active' },
  ];

  it('change with the record, and go back when the write fails', async () => {
    const qc = seed();
    qc.setQueryData(key, hits);
    const moved = await optimisticTransition(qc, 't1', 'done', {});
    expect(qc.getQueryData(key)).toEqual([{ ...hits[0], status: 'done' }, hits[1]]);
    rollbackOptimistic(qc, moved);
    expect(qc.getQueryData(key)).toEqual(hits);

    await optimisticPatch(qc, 'notes', 'n1', { title: 'New name', body: 'long text' });
    expect(qc.getQueryData(key)).toEqual([hits[0], { ...hits[1], title: 'New name' }]);
    qc.clear();
  });

  it('are asked for again once the writing stops, not at every save', () => {
    vi.useFakeTimers();
    try {
      const qc = seed();
      qc.setQueryData(key, hits);
      for (let i = 0; i < 5; i += 1) { entityUpdated(qc, 'note', 'n1'); vi.advanceTimersByTime(600); }
      expect(qc.getQueryState(key)?.isInvalidated).toBe(false);
      vi.advanceTimersByTime(1_000);
      expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
      qc.clear();
    } finally { vi.useRealTimers(); }
  });
});

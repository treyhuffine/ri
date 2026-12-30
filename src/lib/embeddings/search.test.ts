import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openAsServer } from '@/test/fixtures/home';

const mocks = vi.hoisted(() => ({
  embed: vi.fn(),
  resolution: null as null | { provider: unknown } | { kind: 'local'; unavailable: string },
}));

// A stand-in model of 4-number vectors, its space set up by each test.
vi.mock('./provider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./provider')>();
  return {
    ...actual,
    resolveProvider: () => mocks.resolution ?? { provider: { kind: 'local', model: 'test:model', dimensions: 4, label: 'Test', embed: mocks.embed } },
  };
});

const ENV_KEYS = ['RI_ROOT', 'RI_DB_PATH', 'RI_MIRROR_DISABLED'] as const;

function unitVector(dimension: number): Float32Array {
  const vector = new Float32Array(4);
  vector[dimension] = 1;
  return vector;
}

describe('vector search', () => {
  let root: string;
  let savedEnv: Record<(typeof ENV_KEYS)[number], string | undefined>;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-vector-search-'));
    savedEnv = {
      RI_ROOT: process.env.RI_ROOT,
      RI_DB_PATH: process.env.RI_DB_PATH,
      RI_MIRROR_DISABLED: process.env.RI_MIRROR_DISABLED,
    };
    process.env.RI_ROOT = path.join(root, 'ri-root');
    process.env.RI_DB_PATH = path.join(root, 'ri.db');
    process.env.RI_MIRROR_DISABLED = '1';
    mocks.embed.mockReset();
    mocks.resolution = null;
    vi.resetModules();
  });

  afterEach(async () => {
    const { resetDb } = await import('@/lib/db');
    resetDb();
    for (const key of ENV_KEYS) {
      const value = savedEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
    vi.resetModules();
  });

  async function insertEmbedding(
    entityType: 'task' | 'note' | 'stream',
    entityId: string,
    vector: Float32Array,
  ): Promise<number> {
    const { getRawDb } = await import('@/lib/db');
    const db = getRawDb();
    const { resetSpace } = await import('./space');
    resetSpace(db, { model: 'test:model', dimensions: 4 });
    const result = db
      .prepare(
        `INSERT INTO embeddings(entity_type, entity_id, content_hash, text_content)
         VALUES (?, ?, ?, ?)`,
      )
      .run(entityType, entityId, `hash-${entityId}`, `content-${entityId}`);
    const rowid = Number(result.lastInsertRowid);
    db.prepare('INSERT INTO embeddings_vec(rowid, embedding) VALUES (?, ?)').run(
      BigInt(rowid),
      vector,
    );
    return rowid;
  }

  it('runs joined KNN search with k and returns cosine similarity scores', async () => {
    const queryVector = unitVector(0);
    await insertEmbedding('task', 'exact-match', queryVector);
    await insertEmbedding('note', 'orthogonal-match', unitVector(1));
    mocks.embed.mockResolvedValue([queryVector]);

    const { vectorSearch } = await import('./search');
    const limitedHits = await vectorSearch('find the exact match', 1);
    const hits = await vectorSearch('find the exact match', 2);

    expect(limitedHits).toEqual([{ entityType: 'task', entityId: 'exact-match', score: 1 }]);
    expect(mocks.embed).toHaveBeenCalledTimes(2);
    expect(mocks.embed).toHaveBeenLastCalledWith(['find the exact match'], 'query');
    expect(hits).toEqual([
      { entityType: 'task', entityId: 'exact-match', score: 1 },
      { entityType: 'note', entityId: 'orthogonal-match', score: 0 },
    ]);
  });

  it('narrows nearest neighbours to one type and still fills the limit with it', async () => {
    const queryVector = unitVector(0);
    // Two tasks nearer the query than any note, so a mixed top 2 holds no note.
    await insertEmbedding('task', 'near-task', queryVector);
    const close = new Float32Array(4);
    close[0] = 0.9;
    close[1] = 0.1;
    await insertEmbedding('task', 'close-task', close);
    await insertEmbedding('note', 'far-note', unitVector(1));
    await insertEmbedding('stream', 'far-capture', unitVector(2));
    mocks.embed.mockResolvedValue([queryVector]);

    const { vectorSearch } = await import('./search');
    expect((await vectorSearch('plan', 2)).map((hit) => hit.entityId)).toEqual(['near-task', 'close-task']);
    expect(await vectorSearch('plan', 2, { entityType: 'note' })).toEqual([
      { entityType: 'note', entityId: 'far-note', score: 0 },
    ]);
    expect((await vectorSearch('plan', 2, { entityType: 'stream' })).map((hit) => hit.entityId)).toEqual(['far-capture']);
    // Outside clients never reach the stream, even by asking for it.
    expect(await vectorSearch('plan', 2, { entityType: 'stream', includeStream: false })).toEqual([]);
  });

  it('narrows keyword search to one type, and the search operation takes it as type', async () => {
    await openAsServer();
    const q = await import('@/lib/db/queries');
    const task = q.createTask({ title: 'Zebra crossing repaint' });
    const note = q.createNote({ title: 'Zebra field notes', body: 'Stripes' });
    const decision = q.createNote({ title: 'Zebra decision', body: 'Paint it', kind: 'decision' });
    const capture = q.createStream({ rawText: 'saw a zebra today' });

    const { ftsSearch, hybridSearch } = await import('./search');
    const ids = (hits: Array<{ entityId: string }>) => hits.map((hit) => hit.entityId).sort();
    expect(ids(ftsSearch('zebra'))).toEqual([task.id, note.id, decision.id, capture.id].sort());
    expect(ids(ftsSearch('zebra', 20, { entityType: 'task' }))).toEqual([task.id]);
    expect(ids(ftsSearch('zebra', 20, { entityType: 'note' }))).toEqual([note.id, decision.id].sort());
    expect(ids(ftsSearch('zebra', 20, { entityType: 'stream' }))).toEqual([capture.id]);
    expect(ftsSearch('zebra', 20, { entityType: 'stream', includeStream: false })).toEqual([]);
    // A note kind keeps notes of that kind, whatever type is asked for.
    expect(ids(ftsSearch('zebra', 20, { entityType: 'task', noteKind: 'decision' }))).toEqual([decision.id]);
    // No model yet: hybrid answers with keyword hits, narrowed the same way.
    mocks.resolution = { kind: 'local', unavailable: 'The search model is still downloading.' };
    expect(ids(await hybridSearch('zebra', { entityType: 'task' }))).toEqual([task.id]);

    const { GET } = await import('@/lib/server/operations/search');
    const context = { headers: new Headers(), url: 'http://ri.test/api/search', nextUrl: new URL('http://ri.test/api/search'), signal: new AbortController().signal };
    const tasks = await GET({ query: { q: 'zebra', mode: 'keyword', type: 'task' } }, context);
    expect(tasks.ok && tasks.data.map((hit) => [hit.entityType, hit.id])).toEqual([['task', task.id]]);
    const decisions = await GET({ query: { q: 'zebra', mode: 'keyword', kind: 'decision' } }, context);
    expect(decisions.ok && decisions.data.map((hit) => hit.id)).toEqual([decision.id]);
    const wrong = await GET({ query: { q: 'zebra', type: 'area' } }, context);
    expect(wrong).toMatchObject({ ok: false, status: 400 });
  });

  it('puts the record named by the search first, ahead of bodies that repeat its words', async () => {
    await openAsServer();
    const q = await import('@/lib/db/queries');
    // The words fill other records' bodies, as they do in a long planning note.
    const filler = 'Ri launch blockers and what blocks the Ri launch. '.repeat(12);
    const named = q.createTask({ title: 'Ri launch blockers', body: 'Signing, updates' });
    const decisions = q.createTask({ title: 'Finalize Architecture Decisions', body: filler });
    const plan = q.createNote({ title: 'Ri Current Plan', body: filler });
    const startsWith = q.createTask({ title: 'Ri launch blockers for teams', body: '' });
    const maya = q.createNote({ title: "Maya's onboarding", body: '' });

    const { ftsSearch, hybridSearch } = await import('./search');
    const ids = (hits: Array<{ entityId: string }>) => hits.map((hit) => hit.entityId);
    const exact = ids(ftsSearch('Ri Launch Blockers'));
    expect(exact.slice(0, 2)).toEqual([named.id, startsWith.id]);
    expect(exact.slice(2).sort()).toEqual([decisions.id, plan.id].sort());
    // Still being typed, and only some of the words.
    expect(ids(ftsSearch('ri launch blo'))[0]).toBe(named.id);
    expect(ids(ftsSearch('launch blockers'))[0]).toBe(named.id);
    // Out of order, and another form of a word.
    expect(ids(ftsSearch('blocker launch'))[0]).toBe(named.id);
    // Without a model ready the hybrid search keeps the keyword order.
    mocks.resolution = { kind: 'local', unavailable: 'The search model is still downloading.' };
    expect(ids(await hybridSearch('Ri Launch Blockers')).slice(0, 2)).toEqual([named.id, startsWith.id]);
    // An apostrophe stays part of the word.
    expect(ids(ftsSearch("maya's"))).toEqual([maya.id]);
  });

  it('shows open work before done or archived work whose title matches as well', async () => {
    await openAsServer();
    const q = await import('@/lib/db/queries');
    const { getRawDb } = await import('@/lib/db');
    // Last year's task says the words more often, so BM25 alone would put it first.
    const lastYear = q.createTask({ title: 'Quarterly taxes', body: 'quarterly taxes '.repeat(10) });
    getRawDb().prepare("UPDATE tasks SET status = 'done' WHERE id = ?").run(lastYear.id);
    const thisYear = q.createTask({ title: 'Quarterly taxes', body: '' });
    const oldNote = q.createNote({ title: 'Quarterly taxes', body: 'quarterly taxes '.repeat(10) });
    getRawDb().prepare("UPDATE notes SET status = 'archived' WHERE id = ?").run(oldNote.id);
    // A body match stays below any title match, open or not.
    const mention = q.createTask({ title: 'Accountant call', body: 'Ask about quarterly taxes' });

    const { ftsSearch } = await import('./search');
    const order = ftsSearch('quarterly taxes').map((hit) => hit.entityId);
    expect(order[0]).toBe(thisYear.id);
    expect(order.slice(1, 3).sort()).toEqual([lastYear.id, oldNote.id].sort());
    expect(order[3]).toBe(mention.id);
  });

  it('fuses keyword and semantic ranks, a record high in both above one high in either', async () => {
    await openAsServer();
    const q = await import('@/lib/db/queries');
    const named = q.createTask({ title: 'Launch blockers', body: '' });
    const both = q.createTask({ title: 'Weekly review', body: 'Two launch blockers left' });
    const meaning = q.createTask({ title: 'What still holds back shipping', body: '' });
    const words = q.createNote({ title: 'Old notes', body: `launch blockers ${'and other things '.repeat(30)}` });
    const close = new Float32Array(4);
    close[0] = 0.9;
    close[1] = 0.1;
    await insertEmbedding('task', meaning.id, unitVector(0));
    await insertEmbedding('task', both.id, close);
    await insertEmbedding('task', named.id, unitVector(1));
    mocks.embed.mockResolvedValue([unitVector(0)]);

    const { hybridSearch } = await import('./search');
    expect((await hybridSearch('launch blockers')).map((hit) => hit.entityId)).toEqual([named.id, both.id, meaning.id, words.id]);
  });

  /** Records made long ago, one of which was really changed since and one only opened. */
  async function datedRecords() {
    await openAsServer();
    const q = await import('@/lib/db/queries');
    const { getRawDb } = await import('@/lib/db');
    const db = getRawDb();
    const old = q.createTask({ title: 'Zebra old' });
    const opened = q.createTask({ title: 'Zebra opened' });
    const edited = q.createNote({ title: 'Zebra edited', body: 'Stripes' });
    const capture = q.createStream({ rawText: 'saw a zebra' });
    // Both ways a timestamp is stored: Ri's own, and SQLite's with no zone.
    db.prepare("UPDATE tasks SET created_at = '2025-01-02T18:00:00.000Z', updated_at = '2025-01-02T18:00:00.000Z'").run();
    db.prepare("UPDATE notes SET created_at = '2025-03-10 12:00:00', updated_at = '2025-03-10 12:00:00'").run();
    db.prepare("UPDATE stream SET created_at = '2025-03-20T12:00:00.000Z', updated_at = '2025-03-20T12:00:00.000Z'").run();
    db.prepare("UPDATE entity_versions SET created_at = '2025-03-10T12:00:00.000Z'").run();
    q.updateNote(edited.id, { body: 'Stripes, and spots' }, { source: 'human' });
    q.markTaskViewed(opened.id);
    // Opening leaves updated_at alone now. It used to stamp it, and records opened then still say so.
    expect(q.getTask(opened.id)!.updatedAt).toBe('2025-01-02T18:00:00.000Z');
    db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), opened.id);
    const fresh = q.createTask({ title: 'Zebra fresh' });
    return { q, db, old, opened, edited, capture, fresh };
  }

  it('narrows keyword search to records made or really changed in a period, never ones only opened', async () => {
    const { q, opened, edited, capture, fresh } = await datedRecords();
    const { ftsSearch, latestRecords } = await import('./search');
    const ids = (hits: Array<{ entityId: string }>) => hits.map((hit) => hit.entityId).sort();
    const lastWeek = new Date(Date.now() - 7 * 86_400_000).toISOString();
    // A filter on updatedAt would let the one only opened through.
    expect(Date.parse(q.getTask(opened.id)!.updatedAt)).toBeGreaterThan(Date.parse('2026-01-01'));
    expect(ids(ftsSearch('zebra', 20, { since: lastWeek }))).toEqual([edited.id, fresh.id].sort());
    expect(ids(ftsSearch('zebra', 20, { since: lastWeek, entityType: 'task' }))).toEqual([fresh.id]);
    // March 2025: the note was made then, though edited since, and the capture.
    expect(ids(ftsSearch('zebra', 20, { since: '2025-03-01T00:00:00.000Z', until: '2025-04-01T00:00:00.000Z' }))).toEqual([edited.id, capture.id].sort());
    expect(ftsSearch('zebra', 20, { until: '2025-01-01T00:00:00.000Z' })).toEqual([]);
    // With no words, the newest of the period, latest first.
    expect(latestRecords(10, { since: '2025-03-01T00:00:00.000Z' }).map((hit) => hit.entityId)).toEqual([fresh.id, edited.id, capture.id]);
    expect(latestRecords(1, { since: lastWeek })).toHaveLength(1);
    expect(latestRecords(10, { since: lastWeek, entityType: 'stream', includeStream: false })).toEqual([]);
  });

  it('fills a search by meaning from the period, however many nearer records are outside it', async () => {
    const { old, opened, edited, fresh } = await datedRecords();
    const tilted = new Float32Array(4);
    tilted[0] = 0.9;
    tilted[1] = 0.1;
    await insertEmbedding('task', old.id, unitVector(0));
    await insertEmbedding('task', opened.id, tilted);
    await insertEmbedding('note', edited.id, unitVector(1));
    await insertEmbedding('task', fresh.id, unitVector(2));
    mocks.embed.mockResolvedValue([unitVector(0)]);
    const { vectorSearch, hybridSearch } = await import('./search');
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    expect((await vectorSearch('stripes', 2)).map((hit) => hit.entityId)).toEqual([old.id, opened.id]);
    expect((await vectorSearch('stripes', 2, { since })).map((hit) => hit.entityId).sort()).toEqual([edited.id, fresh.id].sort());
    expect((await vectorSearch('stripes', 2, { since, noteKind: 'note' })).map((hit) => hit.entityId)).toEqual([edited.id]);
    expect((await hybridSearch('zebra', { since })).map((hit) => hit.entityId).sort()).toEqual([edited.id, fresh.id].sort());
  });

  it('tells people and agents when each record was made and last really changed', async () => {
    const { q, old, opened, edited, fresh } = await datedRecords();
    mocks.resolution = { kind: 'local', unavailable: 'The search model is still downloading.' };
    const { GET } = await import('@/lib/server/operations/search');
    const context = { headers: new Headers(), url: 'http://ri.test/api/search', nextUrl: new URL('http://ri.test/api/search'), signal: new AbortController().signal };
    const all = await GET({ query: { q: 'zebra' } }, context);
    const day = (id: string) => all.ok ? all.data.find((hit) => hit.id === id)?.changedAt.slice(0, 10) : null;
    expect([day(old.id), day(opened.id)]).toEqual(['2025-01-02', '2025-01-02']);
    expect(day(edited.id)).toBe(q.listEntityVersions('note', edited.id)[0].createdAt.slice(0, 10));
    expect(day(edited.id)).not.toBe('2025-03-10');
    const week = await GET({ query: { q: 'zebra', period: 'week' } }, context);
    expect(week.ok && week.data.map((hit) => hit.id).sort()).toEqual([edited.id, fresh.id].sort());
    // No words: what's new in the period, or nothing with no period either.
    const recent = await GET({ query: { q: '', period: 'week', type: 'task' } }, context);
    expect(recent.ok && recent.data.map((hit) => hit.id)).toEqual([fresh.id]);
    const blank = await GET({ query: { q: ' ' } }, context);
    expect(blank.ok && blank.data).toEqual([]);
    expect(await GET({ query: { q: 'zebra', period: 'decade' } }, context)).toMatchObject({ ok: false, status: 400 });

    const { hybridSearchWithEntities } = await import('./search');
    const found = await hybridSearchWithEntities('zebra');
    expect(found.find((hit) => hit.id === opened.id)).toMatchObject({ createdAt: '2025-01-02T18:00:00.000Z', changedAt: '2025-01-02T18:00:00.000Z' });
    expect(String(found.find((hit) => hit.id === edited.id)!.changedAt) > '2026').toBe(true);
  });

  it('counts a team\u2019s edit to a record saved here as a change, though it adds no version', async () => {
    await openAsServer();
    const q = await import('@/lib/db/queries');
    const { getRawDb } = await import('@/lib/db');
    const db = getRawDb();
    q.saveTeamConnection({ id: 'team-123', name: 'Team', url: 'https://team.test', memberId: 'member', memberName: 'Me', role: 'member' });
    const recently = new Date(Date.now() - 2 * 86_400_000);
    const note = (updatedAt: string, body: string) => q.saveNoteProjection({
      teamId: 'team-123', sourceNoteId: 'remote-note', state: 'active',
      fields: { title: 'Zebra shared note', body, url: null },
      source: { addedAt: updatedAt, bodyRevision: 1, updatedAt, syncedAt: updatedAt, area: null },
    });
    const task = (updatedAt: string, body: string) => q.saveTaskProjection({
      teamId: 'team-123', sourceTaskId: 'remote-task', state: 'active',
      fields: { title: 'Zebra shared task', description: null, body, outcome: null, hardDeadline: null, status: 'todo' },
      source: { assigned: true, addedAt: null, bodyRevision: 1, statusChangedCount: 0, updatedAt, syncedAt: updatedAt, area: null, assignee: null },
    });
    note('2025-01-02T18:00:00.000Z', 'Stripes');
    task('2025-01-02T18:00:00.000Z', 'Stripes');
    const age = () => {
      db.prepare("UPDATE notes SET created_at = '2025-01-02T18:00:00.000Z'").run();
      db.prepare("UPDATE tasks SET created_at = '2025-01-02T18:00:00.000Z'").run();
    };
    age();
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    mocks.resolution = { kind: 'local', unavailable: 'The search model is still downloading.' };
    const { ftsSearch, hybridSearchWithEntities, latestRecords } = await import('./search');
    // Saved here long ago and only synced since: nothing has changed.
    expect(ftsSearch('zebra', 20, { since })).toEqual([]);

    // Teammates edit both. A team's times come in either stored format.
    const savedNote = note(recently.toISOString(), 'Stripes, and spots');
    const savedTask = task(recently.toISOString().slice(0, 19).replace('T', ' '), 'Stripes, and spots');
    const both = [savedNote.id, savedTask.id].sort();
    expect(q.listEntityVersions('note', savedNote.id)).toEqual([]);
    expect(ftsSearch('zebra', 20, { since }).map((hit) => hit.entityId).sort()).toEqual(both);
    expect(latestRecords(10, { since }).map((hit) => hit.entityId).sort()).toEqual(both);
    const day = recently.toISOString().slice(0, 10);
    const { GET } = await import('@/lib/server/operations/search');
    const context = { headers: new Headers(), url: 'http://ri.test/api/search', nextUrl: new URL('http://ri.test/api/search'), signal: new AbortController().signal };
    const found = await GET({ query: { q: 'zebra', period: 'week' } }, context);
    expect(found.ok && found.data.map((hit) => hit.changedAt.slice(0, 10))).toEqual([day, day]);
    expect((await hybridSearchWithEntities('zebra')).map((hit) => String(hit.changedAt).slice(0, 10))).toEqual([day, day]);
    // Found by when it was made too, so a range in the past still holds it.
    expect(ftsSearch('zebra', 20, { since: '2025-01-01T00:00:00.000Z', until: '2025-02-01T00:00:00.000Z' }).map((hit) => hit.entityId).sort()).toEqual(both);
  });

  it('searches by meaning only with the model whose vectors are stored', async () => {
    await insertEmbedding('task', 'stored', unitVector(0));
    mocks.embed.mockResolvedValue([unitVector(0)]);
    const { vectorSearch } = await import('./search');
    const { SearchByMeaningUnavailable } = await import('./provider');
    expect(await vectorSearch('anything', 5)).toHaveLength(1);
    // Another model's query vector would compare unlike things: no vector search until the index starts over.
    mocks.resolution = { provider: { kind: 'custom', model: 'custom:https://example.test/v1#other', dimensions: 4, label: 'Other', embed: mocks.embed } };
    await expect(vectorSearch('anything', 5)).rejects.toBeInstanceOf(SearchByMeaningUnavailable);
    mocks.resolution = { kind: 'local', unavailable: 'Search by meaning can’t run on this Mac.' };
    await expect(vectorSearch('anything', 5)).rejects.toThrow('can’t run on this Mac');
  });

  it('answers with keywords alone, quietly while meaning is unavailable and with a log when the model fails', async () => {
    await openAsServer();
    const q = await import('@/lib/db/queries');
    const task = q.createTask({ title: 'Quarterly invoices' });
    await insertEmbedding('task', task.id, unitVector(0));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { hybridSearch } = await import('./search');
    mocks.resolution = { kind: 'local', unavailable: 'The search model is still downloading.' };
    expect((await hybridSearch('invoices')).map((hit) => hit.entityId)).toEqual([task.id]);
    expect(warn).not.toHaveBeenCalled();
    mocks.resolution = null;
    mocks.embed.mockRejectedValue(new Error('The search model stopped.'));
    expect((await hybridSearch('invoices')).map((hit) => hit.entityId)).toEqual([task.id]);
    expect(warn).toHaveBeenCalledWith('[search] vector search failed, using keywords:', 'The search model stopped.');
  });
});

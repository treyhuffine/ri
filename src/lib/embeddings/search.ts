import { getRawDb } from '@/lib/db';
import { assertPersonalCapability, isTeamAuthority } from '@/lib/home/authority';
import { resolveProvider, SearchByMeaningUnavailable, spaceOf } from './provider';
import { spaceMatches } from './space';
import { toFtsMatchQuery, normalizeFtsRank, titleMatch } from './fts-query';
import type { NoteKind } from '@/db/types';
import { isTerminal, normalizeTaskStatus } from '@/lib/tasks/lifecycle';

export { toFtsMatchQuery, normalizeFtsRank };

/**
 * Narrow a search to one kind of record. `noteKind` keeps notes of that stored
 * kind (docs/homes-spec.md §9.7), never by title, and `note` includes notes from
 * before kinds existed. It implies `entityType: 'note'`.
 */
export interface SearchKindFilter {
  /** Tasks, notes or stream items only, so a narrowed search fills its limit with them. */
  entityType?: SearchHit['entityType'];
  noteKind?: NoteKind;
  /** Outside content clients search tasks and notes, never the private capture stream. */
  includeStream?: boolean;
  /** Only records made, or whose content last changed, from this instant on. */
  since?: string;
  /** Only records made, or whose content last changed, before this instant. */
  until?: string;
}

const ENTITY_TABLES = { task: 'tasks', note: 'notes', stream: 'stream' } as const;
const ENTITY_TYPES = Object.keys(ENTITY_TABLES) as Array<SearchHit['entityType']>;

/** Whether a search narrowed this way reads this kind of record. */
function searches(type: SearchHit['entityType'], { entityType, noteKind, includeStream = true }: SearchKindFilter): boolean {
  if (noteKind) return type === 'note';
  if (entityType) return type === entityType && (type !== 'stream' || includeStream);
  return type !== 'stream' || includeStream;
}

function noteKindSql(kind: NoteKind, alias: string): string {
  return kind === 'decision' ? `${alias}.kind = 'decision'` : `(${alias}.kind = 'note' OR ${alias}.kind IS NULL)`;
}

/**
 * When a record's content last changed, as SQL over its row: its newest
 * version, or when it was made. A team's record saved here gets no version
 * when the team edits it, so it goes by when the team last changed it too.
 * Never `updated_at`, which moving a record in a list bumps, as opening one
 * used to (docs/search.md). One format out, whichever way each was stored.
 */
function changedAtSql(type: SearchHit['entityType'], alias: string): string {
  const instant = (value: string) => `strftime('%Y-%m-%dT%H:%M:%fZ', ${value})`;
  const made = instant(`${alias}.created_at`);
  if (type === 'stream') return made;
  const edited = `(SELECT MAX(v.created_at) FROM entity_versions v WHERE v.entity_type = '${type}' AND v.entity_id = ${alias}.id)`;
  const changedAtTeam = `json_extract(${alias}.source, '$.updatedAt')`;
  return `MAX(${made}, COALESCE(${instant(edited)}, ''), COALESCE(${instant(changedAtTeam)}, ''))`;
}

/** When each hit's content last changed, by its entity ID. */
export function listChangedAt(hits: Array<Pick<SearchHit, 'entityType' | 'entityId'>>): Map<string, string> {
  const db = getRawDb();
  return new Map(ENTITY_TYPES.flatMap((type) => {
    const ids = hits.filter((hit) => hit.entityType === type).map((hit) => hit.entityId);
    if (ids.length === 0) return [];
    return db
      .prepare(`SELECT r.id, ${changedAtSql(type, 'r')} AS changedAt FROM ${ENTITY_TABLES[type]} r WHERE r.id IN (SELECT value FROM json_each(?))`)
      .raw()
      .all(JSON.stringify(ids)) as Array<[string, string]>;
  }));
}

/** What a record must pass beyond its type, as SQL over its row. `@since` and `@until` come from `periodParams`. */
function conditionsSql(type: SearchHit['entityType'], alias: string, { noteKind, since, until }: SearchKindFilter): string[] {
  const within = (at: string) => `(@since IS NULL OR julianday(${at}) >= julianday(@since)) AND (@until IS NULL OR julianday(${at}) < julianday(@until))`;
  return [
    ...(noteKind ? [noteKindSql(noteKind, alias)] : []),
    ...(since || until ? [`((${within(`${alias}.created_at`)}) OR (${within(changedAtSql(type, alias))}))`] : []),
  ];
}

/** The named parameters `conditionsSql` uses, when it uses any. */
function periodParams({ since, until }: SearchKindFilter): Array<{ since: string | null; until: string | null }> {
  return since || until ? [{ since: since ?? null, until: until ?? null }] : [];
}

export interface SearchHit {
  entityType: 'task' | 'note' | 'stream';
  entityId: string;
  /** Higher is better. It orders the hits of one search and means nothing across searches. */
  score: number;
}

/**
 * Vector similarity search using sqlite-vec.
 * Returns results sorted by cosine similarity descending.
 *
 * The query's vector comes from the same model as the stored ones, or there's
 * no vector search: `SearchByMeaningUnavailable` while the model downloads,
 * on a computer that can't run it, or while the index starts over for a new
 * model. Keyword search covers those times (docs/search.md).
 */
export async function vectorSearch(query: string, limit = 20, filter: SearchKindFilter = {}): Promise<SearchHit[]> {
  assertPersonalCapability('Search by meaning');
  const resolution = resolveProvider();
  if (!('provider' in resolution)) throw new SearchByMeaningUnavailable(resolution.unavailable);
  const db = getRawDb();
  if (!spaceMatches(db, spaceOf(resolution.provider))) throw new SearchByMeaningUnavailable('The search index is getting ready.');
  const [queryEmbedding] = await resolution.provider.embed([query], 'query');
  const types = ENTITY_TYPES.filter((type) => searches(type, filter));
  if (types.length === 0) return [];
  // Narrowed inside the index, so the nearest records are the nearest of
  // those that qualify, and the limit fills with them.
  const eligible = types.map((type) => {
    const conditions = conditionsSql(type, 'r', filter);
    const join = conditions.length ? ` JOIN ${ENTITY_TABLES[type]} r ON r.id = x.entity_id` : '';
    return `SELECT x.id FROM embeddings x${join} WHERE ${[`x.entity_type = '${type}'`, ...conditions].join(' AND ')}`;
  });
  const narrowed = types.length < ENTITY_TYPES.length || filter.noteKind || filter.since || filter.until;
  const rows = db
    .prepare(
      `WITH nearest AS (
         SELECT rowid, distance
         FROM embeddings_vec
         WHERE embedding MATCH ?
           AND k = ?
           ${narrowed ? `AND rowid IN (${eligible.join(' UNION ALL ')})` : ''}
       )
       SELECT e.entity_type AS entityType, e.entity_id AS entityId, nearest.distance
       FROM nearest
       JOIN embeddings e ON e.id = nearest.rowid
       ORDER BY nearest.distance`,
    )
    .all(queryEmbedding, limit, ...periodParams(filter)) as Array<{
    entityType: SearchHit['entityType'];
    entityId: string;
    distance: number;
  }>;

  return rows.map((r) => ({
    entityType: r.entityType,
    entityId: r.entityId,
    score: 1 - r.distance, // cosine similarity = 1 - cosine distance
  }));
}

/**
 * The newest records, latest change first: what a search narrowed to a
 * period lists before any words are typed.
 */
export function latestRecords(limit: number, filter: SearchKindFilter = {}): SearchHit[] {
  const types = ENTITY_TYPES.filter((type) => searches(type, filter));
  if (types.length === 0) return [];
  const each = types.map((type) => {
    const conditions = conditionsSql(type, 'r', filter);
    return `SELECT '${type}' AS entityType, r.id AS entityId, ${changedAtSql(type, 'r')} AS changedAt FROM ${ENTITY_TABLES[type]} r${conditions.length ? ` WHERE ${conditions.join(' AND ')}` : ''}`;
  });
  return (getRawDb()
    .prepare(`SELECT entityType, entityId FROM (${each.join(' UNION ALL ')}) ORDER BY julianday(changedAt) DESC, entityId DESC LIMIT ?`)
    .all(limit, ...periodParams(filter)) as Array<Pick<SearchHit, 'entityType' | 'entityId'>>)
    .map((row) => ({ ...row, score: 0 }));
}

/**
 * How much a word counts in each FTS column, title first. People name a record
 * by its title, so a word there counts ten times one in the body.
 */
const TASK_RELEVANCE = 'bm25(tasks_fts, 10.0, 3.0, 1.0, 1.0)'; // title, description, body, raw_input
const NOTE_RELEVANCE = 'bm25(notes_fts, 10.0, 1.0)'; // title, body
/** Rows read per table at least, so a title match below other records' BM25 still leads a short list. */
const MIN_KEYWORD_CANDIDATES = 50;

interface KeywordHit extends SearchHit {
  /** How closely the record's title matches the search (`titleMatch`, 0-4). */
  titleMatch: number;
}

/** Done or archived work, which a search shows after open work that matches as well. */
function finished(type: SearchHit['entityType'], status: string | null): boolean {
  if (type === 'task') return isTerminal(normalizeTaskStatus(status));
  return type === 'note' && status === 'archived';
}

/**
 * Keyword search across tasks, notes and stream, best first: by how closely
 * the title matches (`titleMatch`), then open work before done or archived,
 * then BM25 with title words weighted highest. `score` is the title match
 * plus a fraction for the rest, so it orders hits but means nothing across
 * searches.
 */
export function ftsSearch(query: string, limit = 20, filter: SearchKindFilter = {}): SearchHit[] {
  return keywordHits(query, limit, filter).map(({ entityType, entityId, score }) => ({ entityType, entityId, score }));
}

function keywordHits(query: string, limit: number, filter: SearchKindFilter): KeywordHit[] {
  const searchTerm = toFtsMatchQuery(query);
  if (!searchTerm) return [];
  const db = getRawDb();
  const candidates = Math.max(limit, MIN_KEYWORD_CANDIDATES);
  const also = (type: SearchHit['entityType'], alias: string) => conditionsSql(type, alias, filter).map((sql) => ` AND ${sql}`).join('');
  const tables: Array<{ type: SearchHit['entityType']; sql: string }> = [
    {
      type: 'task',
      sql: `SELECT t.id, t.title, t.status, ${TASK_RELEVANCE} AS relevance
            FROM tasks_fts JOIN tasks t ON t.rowid = tasks_fts.rowid
            WHERE tasks_fts MATCH ?${also('task', 't')} ORDER BY relevance LIMIT ?`,
    },
    {
      type: 'note',
      sql: `SELECT n.id, n.title, n.status, ${NOTE_RELEVANCE} AS relevance
            FROM notes_fts JOIN notes n ON n.rowid = notes_fts.rowid
            WHERE notes_fts MATCH ?${also('note', 'n')} ORDER BY relevance LIMIT ?`,
    },
    {
      // A capture has no title, only its text.
      type: 'stream',
      sql: `SELECT s.id, NULL AS title, NULL AS status, rank AS relevance
            FROM stream_fts JOIN stream s ON s.rowid = stream_fts.rowid
            WHERE stream_fts MATCH ?${also('stream', 's')} ORDER BY rank LIMIT ?`,
    },
  ];

  const hits: KeywordHit[] = [];
  for (const { type, sql } of tables) {
    if (!searches(type, filter)) continue;
    let rows: Array<{ id: string; title: string | null; status: string | null; relevance: number }>;
    try {
      rows = db.prepare(sql).all(searchTerm, candidates, ...periodParams(filter)) as typeof rows;
    } catch {
      continue; // FTS query may fail on unusual input
    }
    for (const row of rows) {
      const tier = titleMatch(row.title, query);
      const open = finished(type, row.status) ? 0 : 0.5;
      hits.push({ entityType: type, entityId: row.id, titleMatch: tier, score: tier + open + normalizeFtsRank(row.relevance) / 2 });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Reciprocal rank fusion's usual constant: a list's first hit adds 1/61, its tenth 1/70. */
const RRF_K = 60;

/**
 * Hybrid search: keyword and semantic hits fused by rank (reciprocal rank
 * fusion), since a BM25 score and a cosine similarity aren't on one scale. A
 * record near the top of both lists wins. Title matches lead as in
 * `ftsSearch`: `score` is the title match (0-4) plus the fused rank score.
 */
export async function hybridSearch(
  query: string,
  { limit = 20, ...filter }: { limit?: number } & SearchKindFilter = {},
): Promise<SearchHit[]> {
  // A team space searches by keyword only: it runs no AI (docs/homes-spec.md §9.2).
  if (isTeamAuthority()) return ftsSearch(query, limit, filter);

  // Both at once. Meaning isn't available while the model downloads, on a
  // computer that can't run it, or while the index starts over: keywords
  // alone then, and only a real failure is logged.
  const [vecResults, ftsResults] = await Promise.all([
    vectorSearch(query, limit * 2, filter).catch((err) => {
      if (!(err instanceof SearchByMeaningUnavailable)) {
        console.warn('[search] vector search failed, using keywords:', err instanceof Error ? err.message : err);
      }
      return [] as SearchHit[];
    }),
    Promise.resolve(keywordHits(query, limit * 2, filter)),
  ]);

  const fused = new Map<string, SearchHit>();
  const add = (hit: SearchHit, position: number, tier: number) => {
    const key = `${hit.entityType}:${hit.entityId}`;
    const entry = fused.get(key) ?? { entityType: hit.entityType, entityId: hit.entityId, score: tier };
    entry.score += 1 / (RRF_K + position + 1);
    fused.set(key, entry);
  };
  ftsResults.forEach((hit, i) => add(hit, i, hit.titleMatch));
  vecResults.forEach((hit, i) => add(hit, i, 0));

  return Array.from(fused.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

// ─── Entity hydration ────────────────────────────────────────────

/** A SearchHit hydrated with the entity's display fields. */
export interface SearchHitWithEntity extends Record<string, unknown> {
  type: SearchHit['entityType'];
  score: number;
  id: string;
}

const SNIPPET_MAX = 500;

function truncate(value: unknown): unknown {
  return typeof value === 'string' && value.length > SNIPPET_MAX
    ? value.slice(0, SNIPPET_MAX) + '...'
    : value;
}

/**
 * Hybrid search + entity hydration. The single implementation behind the
 * chat agent's `searchKnowledgeBase` tool, Ri's `search`
 * action, and deck generation's context-gathering tool — keeps the
 * per-entity column selection and snippet truncation in one place.
 *
 * Hits whose row has since been deleted are dropped (embeddings can lag
 * a hard delete).
 */
export async function hybridSearchWithEntities(
  query: string,
  { limit = 10, ...filter }: { limit?: number } & SearchKindFilter = {},
): Promise<SearchHitWithEntity[]> {
  const hits = await hybridSearch(query, { limit, ...filter });
  const db = getRawDb();

  return hits
    .map((hit) => {
      let entity: Record<string, unknown> | undefined;

      if (hit.entityType === 'task') {
        entity = db
          .prepare(
            `SELECT id, title, description, status, area_id AS areaId, hard_deadline AS hardDeadline, user_context AS userContext, body, created_at AS createdAt, ${changedAtSql('task', 'tasks')} AS changedAt FROM tasks WHERE id = ?`,
          )
          .get(hit.entityId) as Record<string, unknown> | undefined;
        if (entity) entity.body = truncate(entity.body);
      } else if (hit.entityType === 'note') {
        entity = db
          .prepare(`SELECT id, title, body, COALESCE(kind, 'note') AS kind, area_id AS areaId, task_id AS taskId, created_at AS createdAt, ${changedAtSql('note', 'notes')} AS changedAt FROM notes WHERE id = ?`)
          .get(hit.entityId) as Record<string, unknown> | undefined;
        if (entity) entity.body = truncate(entity.body);
      } else if (hit.entityType === 'stream') {
        entity = db
          .prepare('SELECT id, raw_text AS rawText, created_at AS createdAt, source FROM stream WHERE id = ?')
          .get(hit.entityId) as Record<string, unknown> | undefined;
        if (entity) entity.rawText = truncate(entity.rawText);
      }

      if (!entity) return null;
      return { type: hit.entityType, score: hit.score, ...entity } as SearchHitWithEntity;
    })
    .filter((e): e is SearchHitWithEntity => e !== null);
}

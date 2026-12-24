import { and, desc, eq, gte, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { CreateRestoreOperationInput, RestoreOperationRecord, TurnChangesRecord } from '@/db/types';
import { getDb } from '@/lib/db';
import { chatEvents, executionPlacements, executions, restoreOperations as restores, turnChanges as turns } from '@/lib/db/schema';
import type { TurnWindowReport } from '@/lib/turn-snapshots/types';

// ─── Turns ────────────────────────────────────────────────────

export function getTurnChanges(sessionId: string, id: string): TurnChangesRecord | undefined {
  return getDb().select().from(turns).where(and(eq(turns.id, id), eq(turns.sessionId, sessionId))).get();
}

/** A chat's newest turns, newest first. */
export function latestTurnChanges(sessionId: string, limit: number): TurnChangesRecord[] {
  return getDb().select().from(turns).where(eq(turns.sessionId, sessionId)).orderBy(desc(turns.heardAt), desc(turns.id)).limit(limit).all();
}

/** This turn and everything the chat did after it, oldest first. */
export function turnChangesSince(sessionId: string, heardAt: string, limit: number): TurnChangesRecord[] {
  return getDb().select().from(turns).where(and(eq(turns.sessionId, sessionId), gte(turns.heardAt, heardAt)))
    .orderBy(turns.heardAt, turns.id).limit(limit).all();
}

/**
 * The last thing the chat itself added, or the message that began the turn
 * when it ended before adding anything. A message somebody sent meanwhile
 * isn't part of the turn that ended.
 */
function lastEventOf(sessionId: string, startedAt: string | null): string | null {
  const its = ne(chatEvents.source, 'user');
  return getDb().select({ id: chatEvents.id }).from(chatEvents)
    .where(and(eq(chatEvents.sessionId, sessionId), startedAt ? or(its, lte(chatEvents.createdAt, startedAt)) : its))
    .orderBy(desc(chatEvents.createdAt), desc(chatEvents.id)).limit(1).get()?.id ?? null;
}

/**
 * Keep what a device reports about a turn. Reports carry the whole of it, so
 * a repeat or an older one changes nothing. Returns whether this one did.
 */
export function recordTurnChanges(sessionId: string, place: { deviceId: string; executionId: string | null; generation: number | null }, report: TurnWindowReport): boolean {
  const db = getDb();
  const known = db.select({ sessionId: turns.sessionId, deviceId: turns.deviceId, report: turns.report, anchorEventId: turns.anchorEventId, heardAt: turns.heardAt })
    .from(turns).where(eq(turns.id, report.id)).get();
  if (known && (known.sessionId !== sessionId || known.deviceId !== place.deviceId || known.report.revision >= report.revision)) return false;
  // Where it shows is settled when it ends, before anything else can be said.
  const anchorEventId = known?.anchorEventId ?? (report.state === 'open' ? null : lastEventOf(sessionId, known?.heardAt ?? null));
  if (known) db.update(turns).set({ report, anchorEventId }).where(eq(turns.id, report.id)).run();
  else db.insert(turns).values({ id: report.id, sessionId, ...place, heardAt: new Date().toISOString(), anchorEventId, report }).run();
  return true;
}

// ─── Restores ─────────────────────────────────────────────────

export function getRestore(sessionId: string, id: string): RestoreOperationRecord | undefined {
  return getDb().select().from(restores).where(and(eq(restores.id, id), eq(restores.sessionId, sessionId))).get();
}

export function latestRestores(sessionId: string, limit: number): RestoreOperationRecord[] {
  return getDb().select().from(restores).where(eq(restores.sessionId, sessionId)).orderBy(desc(restores.heardAt), desc(restores.id)).limit(limit).all();
}

export function restoresSince(sessionId: string, heardAt: string, limit: number): RestoreOperationRecord[] {
  return getDb().select().from(restores).where(and(eq(restores.sessionId, sessionId), gte(restores.heardAt, heardAt)))
    .orderBy(restores.heardAt, restores.id).limit(limit).all();
}

/** The same request again finds the row it made the first time. */
export function createRestore(input: CreateRestoreOperationInput): void {
  getDb().insert(restores).values(input).onConflictDoNothing().run();
}

export function updateRestore(id: string, patch: Partial<Pick<RestoreOperationRecord, 'result' | 'conversation' | 'toldAt'>>): void {
  getDb().update(restores).set(patch).where(eq(restores.id, id)).run();
}

/** One the device refused or never began, so nothing happened. Never one with an ending. */
export function forgetRestore(id: string): void {
  getDb().delete(restores).where(and(eq(restores.id, id), or(isNull(restores.result), sql`json_extract(${restores.result}, '$.state') = 'applying'`))).run();
}

/** The message that told the harness about some restores never reached it, so the next one says it again. */
export function restoresNotTold(sessionId: string, since: string): void {
  getDb().update(restores).set({ toldAt: null }).where(and(eq(restores.sessionId, sessionId), gte(restores.toldAt, since))).run();
}

/** Restores that changed files and that the chat's harness hasn't been told about. */
export function untoldRestores(sessionId: string): RestoreOperationRecord[] {
  return getDb().select().from(restores)
    .where(and(eq(restores.sessionId, sessionId), isNull(restores.toldAt), isNotNull(restores.result)))
    .orderBy(restores.heardAt, restores.id).all()
    .filter((row) => (row.result?.state === 'done' || row.result?.state === 'kept') && row.result.fileCount > 0);
}

// ─── Who else is on the device ────────────────────────────────

export interface PlacedFolder {
  executionId: string;
  path: string;
  label: string | null;
  settingUp: boolean;
}

/** The folder of every execution on a device. One that was never placed anywhere is on the home's own. */
export function foldersOn(deviceId: string, isHome: boolean): PlacedFolder[] {
  const here = eq(executionPlacements.deviceId, deviceId);
  return getDb().select({
    executionId: executions.id, label: executions.label, script: executions.setupScriptStatus,
    path: sql<string | null>`coalesce(${executionPlacements.worktreePath}, ${executions.worktreePath})`,
  }).from(executions).leftJoin(executionPlacements, and(eq(executionPlacements.executionId, executions.id), isNull(executionPlacements.endedAt)))
    .where(isHome ? or(here, isNull(executionPlacements.id)) : here).all()
    .flatMap(({ path, script, ...row }) => (path ? [{ ...row, path, settingUp: script === 'running' }] : []));
}

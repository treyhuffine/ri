import { and, eq, inArray } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { chatSessions, triggers, userState } from './schema';
import type { HarnessId } from '@/lib/harness/registry';

/** Only operational metadata, never transcripts or historic model lists. */
export function harnessHasDependentWork(harness: HarnessId, runningSessionIds: string[]): boolean {
  const db = getDb();
  if (db.select({ id: userState.id }).from(userState).where(eq(userState.defaultHarness, harness)).limit(1).get()) return true;
  if (db.select({ id: triggers.id }).from(triggers).where(and(eq(triggers.enabled, true), eq(triggers.harness, harness))).limit(1).get()) return true;
  return runningSessionIds.length > 0 && Boolean(db.select({ id: chatSessions.id }).from(chatSessions)
    .where(and(eq(chatSessions.harness, harness), inArray(chatSessions.id, runningSessionIds))).limit(1).get());
}

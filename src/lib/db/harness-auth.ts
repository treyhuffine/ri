import { and, eq, inArray, ne, or } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { chatSessions, triggers, userState } from './schema';
import type { HarnessId } from '@/lib/harness/registry';

/** Only operational metadata, never transcripts or historic model lists. */
export function harnessHasDependentWork(harness: HarnessId, runningSessionIds: string[]): boolean {
  const db = getDb();
  if (db.select({ id: userState.id }).from(userState).where(eq(userState.defaultHarness, harness)).limit(1).get()) return true;
  // Like dispatchToChat, follow the chat's current harness after a switch.
  const scheduled = db.select({ id: triggers.id }).from(triggers)
    .leftJoin(chatSessions, eq(triggers.targetSessionId, chatSessions.id))
    .where(and(eq(triggers.enabled, true), or(
      and(ne(triggers.targetKind, 'session'), eq(triggers.harness, harness)),
      and(eq(triggers.targetKind, 'session'), eq(chatSessions.status, 'active'), eq(chatSessions.harness, harness)),
    ))).limit(1).get();
  if (scheduled) return true;
  return runningSessionIds.length > 0 && Boolean(db.select({ id: chatSessions.id }).from(chatSessions)
    .where(and(eq(chatSessions.harness, harness), inArray(chatSessions.id, runningSessionIds))).limit(1).get());
}

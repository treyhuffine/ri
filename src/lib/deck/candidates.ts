import { and, desc, eq, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { DECK_GENERATION_TASK_LIMIT } from '@/lib/ai/deck-generation';
import { getDb } from '@/lib/db';
import { tasks } from '@/lib/db/schema';
import { todayLocalDate } from '@/lib/deck/date';
import { isReady, normalizeTaskStatus } from '@/lib/tasks/lifecycle';

/**
 * The tasks today's generated Deck may draw from: Ready Todo, by the one
 * eligibility rule. A shared task from a team is one of them like any other
 * while it's this person's (docs/homes-spec.md §9.3), and rests archived,
 * out of reach, once it isn't.
 */
export function readyDeckCandidates(now: Date) {
  // The generated daily stack draws only from READY TODO: status = todo, no
  // unresolved blocker, and not snoozed past `now`. In progress work is
  // deliberately excluded here — it belongs in Current Work, not the generated
  // stack (see the Deck/attention contract). Recurrence readiness is the
  // next-occurrence-due check below.
  const db = getDb();
  const nowIso = now.toISOString();
  // A next occurrence is a calendar date, due from the start of its local day
  // (src/lib/tasks/recurrence.ts). Older rows may hold an instant, so compare
  // only its leading date.
  const localToday = todayLocalDate(now);
  const occurrenceDue = sql`substr(${tasks.nextRecurrenceAt}, 1, 10) <= ${localToday}`;
  const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  // SQL PREFILTER — cheap and loose. The authoritative Ready check is the
  // canonical `isReady` predicate applied in JS below, so blocker-resolution
  // (only a Done blocker resolves) and recurrence-due are decided in exactly one
  // place. The SQL still excludes the clear non-candidates, including a
  // future-recurring Todo (recurrence set and its next occurrence not yet due) so
  // it cannot leak through the ordinary Todo query.
  const readyGate = and(
    eq(tasks.status, 'todo'),
    or(isNull(tasks.resurfaceAfter), lte(tasks.resurfaceAfter, nowIso)),
    or(isNull(tasks.recurrence), isNull(tasks.nextRecurrenceAt), occurrenceDue),
  );

  const activeTasks = db
    .select()
    .from(tasks)
    .where(and(readyGate, isNull(tasks.parentId)))
    .orderBy(sql`${tasks.sortKey} ASC NULLS LAST`, desc(tasks.createdAt))
    .limit(DECK_GENERATION_TASK_LIMIT)
    .all();

  const deadlineTasks = db
    .select()
    .from(tasks)
    .where(and(readyGate, isNotNull(tasks.hardDeadline), lte(tasks.hardDeadline, sevenDaysFromNow)))
    .orderBy(tasks.hardDeadline)
    .all();

  const recurringDue = db
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.status, 'todo'),
        isNull(tasks.blockedOn),
        isNotNull(tasks.recurrence),
        occurrenceDue,
      ),
    )
    .all();

  const taskMap = new Map<string, (typeof activeTasks)[number]>();
  for (const t of activeTasks) taskMap.set(t.id, t);
  for (const t of deadlineTasks) taskMap.set(t.id, t);
  for (const t of recurringDue) taskMap.set(t.id, t);

  const candidates = Array.from(taskMap.values());
  // AUTHORITATIVE Ready filter — the single source of truth for eligibility.
  // Resolve each candidate's blocker once (only a Done blocker resolves; an open
  // or archived blocker still blocks), then keep Ready Todo per the canonical
  // predicate. Every downstream deck path derives from this set.
  const blockerIds = candidates.map((t) => t.blockedOn).filter((b): b is string => !!b);
  const blockerStatus = new Map<string, string>();
  if (blockerIds.length > 0) {
    for (const b of db.select({ id: tasks.id, status: tasks.status }).from(tasks).where(inArray(tasks.id, blockerIds)).all()) {
      blockerStatus.set(b.id, b.status);
    }
  }
  return candidates.filter((t) =>
    isReady({
      status: normalizeTaskStatus(t.status),
      hasUnresolvedBlocker: !!t.blockedOn && blockerStatus.get(t.blockedOn) !== 'done',
      resurfaceAfter: t.resurfaceAfter ?? null,
      recurrence: t.recurrence ?? null,
      nextRecurrenceAt: t.nextRecurrenceAt ?? null,
      now: nowIso,
    }),
  );
}

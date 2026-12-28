import type Database from 'better-sqlite3';

/**
 * Moving chat pads to their workstream (docs/scratchpad.md, "A workstream's
 * pad").
 *
 * A chat's scratchpad used to live on each chat tab (`chat_sessions.scratch_pad`).
 * It belongs to the workstream now (`execution_scratchpads`), so every tab
 * shows the same one. At boot, `moveChatPadsToWorkstreams` moves whatever an
 * older version left on a chat into its workstream's pad and clears it there,
 * so nothing anyone wrote is lost and the old column empties itself.
 *
 * Raw handle only, like the other boot steps in `db/index.ts`: no queries.ts,
 * no getDb(). Retire with the old column at the next baseline squash.
 */

export interface ChatPad {
  /** The chat tab's name, shown above its part when a workstream had several. */
  label: string | null;
  pad: string;
}

/** Between two parts of a merged pad. The bold tab name opening each part marks the seam (the pad's editor has no rules). */
const PART_BREAK = '\n\n';

export function hasText(pad: string | null | undefined): pad is string {
  return !!pad && pad.trim() !== '';
}

/**
 * One workstream's pad from what it already holds and its chats' pads, in tab
 * order. A single chat pad moves as it is. Several each get their tab's name
 * above them in bold, so the merged pad still says where each part came from.
 */
export function mergeChatPads(existing: string | null, pads: readonly ChatPad[]): string | null {
  const written = pads.filter((p) => hasText(p.pad));
  const labelled = written.length > 1;
  const parts = written.map((p) =>
    labelled ? `**${p.label?.trim() || 'Untitled chat'}**\n\n${p.pad}` : p.pad,
  );
  if (hasText(existing)) parts.unshift(existing);
  return parts.length ? parts.join(PART_BREAK) : existing;
}

interface ChatPadRow extends ChatPad {
  id: string;
  executionId: string;
}

/**
 * Move every pad left on a chat into its workstream's pad, then clear the
 * chat's. Tabs go in the order the tab strip shows them (`byTabOrder`): the
 * ones dragged into place by their key, then the rest by when they started.
 * Cheap when there's nothing to move (one scan of `chat_sessions`, a few
 * thousand small rows), which is every boot after the first.
 *
 * A pad only leaves its chat when its workstream is there to take it. A chat
 * with no workstream, or one pointing at a workstream that's gone, keeps its
 * pad where it is, unread rather than lost.
 */
export function moveChatPadsToWorkstreams(sqlite: Database.Database): void {
  const rows = sqlite
    .prepare(
      `SELECT c.id, c.execution_id AS executionId, c.label, c.scratch_pad AS pad
       FROM chat_sessions c
       JOIN executions e ON e.id = c.execution_id
       WHERE c.scratch_pad IS NOT NULL
       ORDER BY c.execution_id, c.tab_sort_key IS NULL, c.tab_sort_key, c.started_at, c.id`,
    )
    .all() as ChatPadRow[];
  if (rows.length === 0) return;

  const byWorkstream = new Map<string, ChatPadRow[]>();
  for (const row of rows) {
    const list = byWorkstream.get(row.executionId) ?? [];
    list.push(row);
    byWorkstream.set(row.executionId, list);
  }

  const read = sqlite.prepare(`SELECT body FROM execution_scratchpads WHERE execution_id = ?`);
  const write = sqlite.prepare(
    `INSERT INTO execution_scratchpads (execution_id, body, created_at, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (execution_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`,
  );
  const clear = sqlite.prepare(`UPDATE chat_sessions SET scratch_pad = NULL WHERE id = ?`);
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    for (const [executionId, pads] of byWorkstream) {
      const existing = (read.get(executionId) as { body: string } | undefined)?.body ?? null;
      const merged = mergeChatPads(existing, pads);
      if (merged !== null && merged !== existing) write.run(executionId, merged, now, now);
    }
    for (const row of rows) clear.run(row.id);
  })();
}

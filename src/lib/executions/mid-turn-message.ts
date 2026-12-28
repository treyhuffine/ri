import type { ChatEventRecord } from '@/lib/api/dto/records';

interface CodexMessage { raw?: { params?: { item?: { delivery?: unknown; questions?: unknown } } } }

/**
 * A message an agent sends the person while its turn goes on. In Persistent,
 * Codex works for hours in one turn and says what's worth saying as it goes
 * (docs/persistent-mode.md), so waiting for the turn's end would tell the
 * person everything too late. Null for any other row. `asks` is true when the
 * message is a question, which Codex sends the same way and doesn't wait on.
 * Both are only on Codex's own item, kept in the row's `raw`.
 */
export function midTurnMessage(event: Pick<ChatEventRecord, 'source'> & { raw?: unknown }): { asks: boolean } | null {
  if (event.source !== 'agent') return null;
  const item = (event.raw as CodexMessage | null | undefined)?.raw?.params?.item;
  if (item?.delivery !== 'async') return null;
  return { asks: Array.isArray(item.questions) && item.questions.length > 0 };
}

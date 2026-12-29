/**
 * What every write to a task, note, area or capture sets off once it's stored:
 * each open window hears about it (`entity_updated` on the page feed) and the
 * markdown mirror follows. `queries.ts` calls these after its writes, so a
 * window never depends on which route, action or agent made the change
 * (docs/multi-window.md).
 *
 * A write by another process (the `ri` CLI at a terminal) reaches neither.
 * `src/lib/realtime/outside-writes.ts` finds those.
 */
import * as mirror from '@/lib/export/mirror';
import type { EntityType } from '@/lib/export/mirror/config';
import { publishEntityUpdated } from '@/lib/realtime/bus';

export { MutationContext } from '@/lib/export/mirror';

export function syncEntity(type: EntityType, id: string): Promise<void> {
  publishEntityUpdated(type, id);
  return mirror.syncEntity(type, id);
}

export function syncDeletion(type: EntityType, id: string): Promise<void> {
  publishEntityUpdated(type, id);
  return mirror.syncDeletion(type, id);
}

export function syncBatch(context: mirror.MutationContext): Promise<void> {
  for (const [type, id] of context.entries()) publishEntityUpdated(type, id);
  return mirror.syncBatch(context);
}

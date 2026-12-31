import { getDeck, recordDeckShown } from '@/lib/db/queries';
import { todayLocalDate } from '@/lib/deck/date';
import { reply, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';

/**
 * What the person has had in front of them on this deck. Only that counts as
 * passed over (docs/deck-chats.md), so a deck made while they were away doesn't.
 * Neither does one from an earlier day, on screen while today's is being made.
 */
export async function POST(rpcInput: rpcZ.infer<typeof POSTInput>, _request: OperationContext) {
  const deck = getDeck(rpcInput.params.id);
  if (!deck) return reply({ error: 'Deck not found' }, { status: 404 });
  if (deck.forDate === todayLocalDate()) recordDeckShown(deck.id, rpcInput.body.keys);
  return reply({ ok: true });
}

export const POSTInput = rpcZ.object({
  params: rpcZ.object({ id: rpcZ.string().min(1) }).strict(),
  body: rpcZ.object({ keys: rpcZ.array(rpcZ.string().regex(/^(task|chat):/).max(200)).max(100) }).strict(),
}).strict();

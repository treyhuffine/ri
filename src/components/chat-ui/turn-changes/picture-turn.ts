import type { TurnChangesList, TurnChangesView } from '@/lib/turn-changes/view';

/** The turn a restore's files were pictured in, followed back through undos. It names the store their contents are in. */
export function pictureTurn(list: TurnChangesList | undefined, aim: { turnId: string } | { undoes: string }): TurnChangesView | null {
  let turnId = 'turnId' in aim ? aim.turnId : null;
  let undoes = 'undoes' in aim ? aim.undoes : null;
  for (let steps = 0; !turnId && undoes && steps < 50; steps++) {
    const id: string = undoes;
    const restore = list?.restores.find((each) => each.id === id);
    turnId = restore?.turnId ?? null;
    undoes = restore?.undoes ?? null;
  }
  return list?.turns.find((turn) => turn.id === turnId) ?? null;
}

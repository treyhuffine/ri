import type { TurnChangesList, TurnChangesView } from '@/lib/turn-changes/view';

const startedLate = (turn: TurnChangesView) => turn.folders.some((folder) => folder.startedLate);

/**
 * The turn that restoring from this one goes back to before. The agent began
 * some by itself, with no picture from before, so those go back to before the
 * message that led to them. That turn may have changed nothing and show nothing.
 */
export function restorePoint(list: TurnChangesList | undefined, turn: TurnChangesView): TurnChangesView | null {
  if (!startedLate(turn)) return turn;
  const at = list?.turns.findIndex((each) => each.id === turn.id) ?? -1;
  return at < 0 ? null : list!.turns.slice(at + 1).find((each) => !startedLate(each)) ?? null;
}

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

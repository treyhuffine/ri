'use client';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { RestoreAim } from '@/hooks/use-turn-changes';
import type { TurnChangesList } from '@/lib/turn-changes/view';
import { RestoreDialog } from './restore-dialog';

interface TurnChangesContextValue {
  sessionId: string;
  /** Undefined until the home answers, and in a chat with no folder of its own. */
  list: TurnChangesList | undefined;
  /** Opens the preview. Nothing changes until the person agrees there. */
  openRestore: (aim: RestoreAim) => void;
}

const Context = createContext<TurnChangesContextValue>({ sessionId: '', list: undefined, openRestore: () => {} });
export const useTurnChangesContext = () => useContext(Context);

/** One chat's turns and restores for everything in its transcript, and the one dialog they open. */
export function TurnChangesProvider({ sessionId, list, children }: { sessionId: string; list: TurnChangesList | undefined; children: ReactNode }) {
  // Counted, so opening the same turn again starts over.
  const [asked, setAsked] = useState<{ aim: RestoreAim; n: number } | null>(null);
  const [open, setOpen] = useState(false);
  const openRestore = useCallback((aim: RestoreAim) => {
    setAsked((prev) => ({ aim, n: (prev?.n ?? 0) + 1 }));
    setOpen(true);
  }, []);
  const value = useMemo(() => ({ sessionId, list, openRestore }), [sessionId, list, openRestore]);
  return (
    <Context.Provider value={value}>
      {children}
      {asked && <RestoreDialog key={`${sessionId}:${asked.n}`} sessionId={sessionId} aim={asked.aim} visit={asked.n} list={list} open={open} onOpenChange={setOpen} onUndo={(id) => openRestore({ undoes: id })} />}
    </Context.Provider>
  );
}

'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { SentFrom } from '@/lib/sessions/sent-from';

/**
 * A place that shows chats and goes on once you've answered one: the chat
 * open over Board, which brings up the next (docs/board-trial.md). It hears
 * of every way of answering (a message, a handoff's button, a question or a
 * permission) from the hooks that send them, once the Home has it, so no
 * surface inside the chat has to know where it's shown.
 */
export interface AnswerPlace {
  /** Saved with each message sent here. */
  sentFrom: SentFrom;
  onAnswered: (chatId: string, kind: 'message' | 'request') => void;
}

const Context = createContext<AnswerPlace | null>(null);

export function AnswerPlaceProvider({ value, children }: { value: AnswerPlace; children: ReactNode }) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useAnswerPlace(): AnswerPlace | null {
  return useContext(Context);
}

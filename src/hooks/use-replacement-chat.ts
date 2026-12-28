'use client';

import { useHomeDocumentScope } from '@/components/home/home-context';
import type { EditorSnapshot } from '@/components/chat/editor/chat-input-editor';
import { saveChatDraft } from '@/components/chat/editor/draft-storage';
import type { EffortLevel } from '@/db/types';
import type { HarnessId } from '@/lib/harness/registry';

/** What the model menu asks for when a pick needs a new chat. */
export interface ReplacementChoice {
  harness: HarnessId;
  /** Absent: the engine's default model. */
  model?: string;
  variant?: string;
  effort?: EffortLevel;
  serviceTier?: string;
  ultracode?: boolean;
}

/** The pick and the words in the box, as every "start a new chat" mutation takes them. */
export function replacementChat({ harness, ...settings }: ReplacementChoice, draft: EditorSnapshot | null) {
  return { providerId: harness, ...settings, draft };
}

/** What those mutations accept. A plain new chat gives nothing. */
export type ReplacementChat = Partial<ReturnType<typeof replacementChat>>;

/**
 * Start the chat that takes over from this one, with what was typed here in
 * its box. The words are saved before anyone hears about the new chat, since
 * its box reads them once, when it opens.
 */
export function useStartWithDraft() {
  const scope = useHomeDocumentScope();
  return async <T extends { session: { id: string } }>(starting: Promise<T>, draft: EditorSnapshot | null | undefined): Promise<T> => {
    const started = await starting;
    if (draft) saveChatDraft(started.session.id, draft.doc, scope);
    return started;
  };
}

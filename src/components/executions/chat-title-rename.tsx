'use client';
import { Field } from '@/components/system/field';

import { useEffect, useRef, useState } from 'react';
import { useUpdateSession } from '@/hooks/use-execution';
import type { ChatSessionWithExecution } from '@/lib/api/dto/records';
import { chatTitle, type ChatTitle } from '@/lib/sessions/chat-title';
import { cn } from '@/lib/utils';

/** A chat's title being renamed in place (`useChatRename`). */
export interface ChatRename {
  /** The title, or null when it has none yet. */
  label: string | null;
  /** What to show for it: the title, or its first message until the title arrives (`chatTitle`). */
  title: ChatTitle;
  /**
   * Its title is on its way, so there's nothing to rename yet. Only while its
   * folder is being set up and its first turn runs: a title that never came
   * (the message was refused, Ri restarted) leaves a name the person can
   * still give it.
   */
  locked: boolean;
  editing: boolean;
  /** Turns the title into a field holding it. */
  begin: () => void;
  draft: string;
  setDraft: (draft: string) => void;
  /** Saves the field and turns it back into the title. */
  commit: () => void;
  /** Turns it back without saving. */
  cancel: () => void;
}

/**
 * Renaming a chat from its title, the same in the execution view's header
 * and in the chat open beside an agent's main chat: click the title and it
 * becomes a field (`ChatTitleInput`). Enter or leaving the field saves via
 * PATCH /api/sessions/:id, Escape cancels. The draft holds the text being
 * typed, so React Query repaints from server data don't clobber it.
 *
 * The title is the EXECUTION's label, stable across its chats. Starting a
 * new chat on the same execution gives that chat its own `session.label`
 * (its title in the All chats list) and leaves this one alone. Only an
 * orphaned chat, whose execution was hard-deleted, falls back to its own.
 *
 * While the first message stands in for a title still being made, there is
 * nothing to rename: `locked` says so, and `begin` does nothing.
 *
 * `editingId` also ends the edit when the chat changes, without an effect.
 * The execution view doesn't remount on navigation, so a boolean alone
 * would carry a rename in progress into the next chat.
 */
export function useChatRename(
  session: ChatSessionWithExecution,
  { isRunning, isSettingUp, untitled }: { isRunning: boolean; isSettingUp: boolean; untitled?: string },
): ChatRename {
  const updateSession = useUpdateSession();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const label = session.execution?.label ?? session.label ?? null;
  const title = chatTitle(session, { untitled });
  const locked = title.kind === 'standIn' && (isRunning || (isSettingUp && !session.setupError));

  return {
    label,
    title,
    locked,
    editing: editingId === session.id,
    begin: () => {
      if (locked) return;
      setDraft(label ?? '');
      setEditingId(session.id);
    },
    draft,
    setDraft,
    commit: () => {
      const next = draft.trim();
      setEditingId(null);
      if (next === (label ?? '')) return;
      // Rename the execution, the durable artifact, so the title survives a
      // new chat. An orphaned chat renames itself.
      if (session.executionId) {
        updateSession.mutate({ id: session.id, executionLabel: next || null });
      } else {
        updateSession.mutate({ id: session.id, label: next || null });
      }
    },
    cancel: () => setEditingId(null),
  };
}

/** Why a title can't be clicked yet, where "Rename" would be. */
export const TITLE_ON_ITS_WAY = 'You can rename it once it has a title';

/**
 * The field a title turns into while it's renamed, focused with its text
 * selected. Its size is the caller's, to match the title it replaces.
 */
export function ChatTitleInput({ rename, className }: { rename: ChatRename; className?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const input = ref.current;
      input?.focus();
      // The phone and desktop headers both render the field and one is
      // hidden, so only the one that took focus selects.
      if (input && document.activeElement === input) input.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <Field
      ref={ref}
      value={rename.draft}
      onChange={(e) => rename.setDraft(e.target.value)}
      onBlur={rename.commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          rename.commit();
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          rename.cancel();
        }
      }}
      aria-label="Chat title"
      // Empty, since the first message isn't a name to edit, but still shown.
      placeholder={rename.title.text}
      maxLength={120}
      spellCheck={false}
      className={cn('min-w-0 w-auto', className)}
      purpose="title"
      titleSize="inline"
    />
  );
}

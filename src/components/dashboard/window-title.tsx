'use client';

import { useEffect } from 'react';
import { APP_NAME } from '@/constants/app';
import { usePendingDocument } from '@/hooks/use-document-autosave';
import { useSession } from '@/hooks/use-execution';
import { useNote } from '@/hooks/use-notes';
import { useTask } from '@/hooks/use-tasks';
import { useWorkspace } from '@/hooks/use-workspaces';
import { noteLabel } from '@/lib/notes/label';
import { chatTitle } from '@/lib/sessions/chat-title';
import type { ActiveView } from '@/types/dashboard';

/**
 * Names this window after what it shows, so several can be told apart in the
 * Window menu, Mission Control and a browser's tabs (docs/multi-window.md).
 */
export function WindowTitle({ view }: { view: ActiveView }) {
  const doc = view.kind === 'documents' ? view.doc : undefined;
  const noteId = doc?.type === 'note' ? doc.id : null;
  const taskId = doc?.type === 'task' ? doc.id : null;
  const { data: chat } = useSession(view.kind === 'execution' ? view.id : null);
  const { data: agent } = useWorkspace(view.kind === 'agent' ? view.id : null);
  const { data: savedNote } = useNote(noteId);
  const { data: savedTask } = useTask(taskId);
  const note = usePendingDocument('notes', noteId, savedNote);
  const task = usePendingDocument('tasks', taskId, savedTask);
  const title = view.kind === 'execution' ? chat && chatTitle(chat, { untitled: 'New chat' }).text
    : view.kind === 'agent' ? agent?.name
    : view.kind === 'skill' ? 'Skill'
    : view.kind === 'apps' ? 'Apps'
    : noteId ? note && noteLabel(note.title, note.body)
    : taskId ? task && (task.title.trim() || 'Untitled task')
    : view.kind === 'documents' ? 'Notes & tasks'
    : APP_NAME;
  useEffect(() => { if (title) document.title = title; }, [title]);
  // The next page names itself.
  useEffect(() => () => { document.title = APP_NAME; }, []);
  return null;
}

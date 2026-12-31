'use client';

import { toast } from 'sonner';
import { TAKE_BACK_MS, useArchiveWithUndo } from '@/hooks/use-archive-execution';
import { useMarkSessionRead, useMarkSessionUnread, useSettleAsk } from '@/hooks/use-workspaces';
import type { WorkItem } from '@/lib/sessions/work-board';
import { isSessionUnread } from '@/lib/utils/session-sort';
import { workItemIdentity } from './work-card';

/** The tabs of an item with a reply you haven't read. */
function unreadTabs({ row }: WorkItem): string[] {
  if (row.kind === 'agent') return [row.id];
  return [row.session, ...(row.session.otherTabs ?? [])].filter(isSessionUnread).map((tab) => tab.id);
}

/** What a card or the open chat can do to its chat without a reply. `finish` hears which one is done with. */
export function useWorkActions(finish: (key: string, answered?: string) => void) {
  const markRead = useMarkSessionRead();
  const markUnread = useMarkSessionUnread();
  const settleAsk = useSettleAsk();
  const { archive } = useArchiveWithUndo();
  const read = (item: WorkItem) => { for (const id of unreadTabs(item)) markRead.mutate(id); };
  return {
    read,
    settle: (item: WorkItem) => {
      const { chatId: id, turnStatus } = item;
      if (!turnStatus) return;
      const { at, line } = turnStatus;
      // Only the tab that asked: news in another is still news.
      const wasUnread = unreadTabs(item).includes(id);
      settleAsk.mutateAsync({ id, at, settled: true }).then(({ turnStatus: now }) => {
        // Answered somewhere else meanwhile, or it has asked something else since, which stays.
        if (now?.at !== at) { if (now) toast('It has something new for you', { description: now.line }); return; }
        if (wasUnread) markRead.mutate(id);
        finish(item.key, id);
        toast('Taken off Needs you', {
          description: line,
          duration: TAKE_BACK_MS,
          action: { label: 'Undo', onClick: () => {
            settleAsk.mutate({ id, at, settled: false });
            if (wasUnread) markUnread.mutate(id);
          } },
        });
      }, () => { /* It says so, and the ask is back. */ });
    },
    /** Null for a main chat, which isn't archived from here. */
    archiver: (item: WorkItem) => {
      if (item.row.kind === 'agent') return null;
      const { session } = item.row;
      return () => {
        finish(item.key);
        void archive({ id: session.id, executionId: session.executionId, workspaceId: session.workspaceId, label: workItemIdentity(item).title });
      };
    },
  };
}

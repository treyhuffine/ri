'use client';

import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useConfirm } from '@/components/system/confirm-dialog';
import { archiveAnywayDialog } from '@/components/executions/uncommitted-files';
import { requestWorkbenchView } from '@/components/executions/workbench/view-request';
import { useWorkActivity, useWorkNavigation } from '@/contexts/work-context';
import { useUndoArchive } from '@/hooks/use-execution';
import { cachedRailSession, dirtyWorktreeOf, useArchiveSession, useBulkArchiveSessions } from '@/hooks/use-workspaces';
import { chatTitle } from '@/lib/sessions/chat-title';
import { bulkArchiveToast, startedArchiveToast, type StartedOutcomeLike } from '@/lib/sessions/started-archive-copy';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** How long a notice with a way back stays: long enough to see what it was, and take it back. */
export const TAKE_BACK_MS = 8_000;

/** A chat being archived, as known on the click, before the server answers. */
export interface ArchivingChat {
  /** The chat's session id. */
  id: string;
  /** Its execution, so a viewer on a sibling chat of it leaves too. */
  executionId: string | null | undefined;
  /** Its agent, where a viewer on it goes. Without one, Home. */
  workspaceId: string | null | undefined;
}

export interface ArchiveExecutionArgs extends ArchivingChat {
  /** Its name in the dialog and the error toast. The dialog falls back to the server's. */
  label: string | null | undefined;
}

/**
 * Leave the chat on screen when it's among `chats` being archived (or a
 * sibling chat of one of their executions): for its agent, or Home without
 * one, or the view's own way out (`leaveChat`). Call it on the click, before
 * the request: nothing about archiving navigates when the request settles.
 */
export function useLeaveArchivedChat() {
  const { openAgent, goHome, leaveChat } = useWorkNavigation();
  const { activeSessionId, activeExecutionId } = useWorkActivity();
  return useCallback(
    (chats: readonly ArchivingChat[]) => {
      if (!activeSessionId) return;
      const open = chats.find((c) => c.id === activeSessionId || (!!c.executionId && c.executionId === activeExecutionId));
      if (!open) return;
      if (leaveChat) leaveChat(open.workspaceId ?? null);
      else if (open.workspaceId) openAgent(open.workspaceId);
      else goHome();
    },
    [activeSessionId, activeExecutionId, leaveChat, openAgent, goHome],
  );
}

/**
 * Open a chat's execution on its Changes view: what Review does in the
 * archive dialog, so the person lands on the files at stake.
 */
export function useReviewChanges() {
  const { openExecution } = useWorkNavigation();
  return useCallback(
    (sessionId: string) => {
      requestWorkbenchView(sessionId, 'changes');
      openExecution(sessionId);
    },
    [openExecution],
  );
}

/**
 * The one archive-an-execution flow, shared by every surface that offers
 * it (rail kebab, rail quick action, execution header, action bar, a
 * returned result's Archive chat):
 *
 *   1. Archive right away. Archiving is undone from History, and a clean
 *      worktree (committed work, pushed or not) loses nothing, so there's
 *      nothing to ask. The row vanishes at once ({@link useArchiveSession}
 *      is optimistic).
 *   2. Only when the worktree has files that aren't committed does the
 *      server refuse, naming them. The dialog lists those files and offers
 *      Review changes (opens the execution on Changes), Cancel, or Archive
 *      anyway, which force-removes the worktree.
 *   3. Any other failure is a toast naming the chat.
 *   4. Archiving the execution on screen (its chat, or a sibling chat of
 *      it) leaves for its agent, or Home, on the click, before the request
 *      starts ({@link useLeaveArchivedChat}, shared with bulk archive). Removing a worktree can take a while, and the person may be
 *      somewhere else by the time it returns, so nothing navigates when it
 *      settles: the dialog and the toast show wherever they are, Cancel and
 *      a failure leave them there (the row comes back), and Archive anyway
 *      doesn't move them. Archiving another execution leaves the view in
 *      place.
 *
 * Returns `archive` (resolves `true` when the execution ended up archived,
 * `false` if the person kept it or it failed) plus the mutation's
 * `isPending` for driving button spinners.
 */
export function useArchiveExecution() {
  const { mutateAsync, isPending } = useArchiveSession();
  const confirm = useConfirm();
  const review = useReviewChanges();
  const leave = useLeaveArchivedChat();

  const archive = useCallback(
    async ({ id, executionId, workspaceId, label }: ArchiveExecutionArgs): Promise<boolean> => {
      leave([{ id, executionId, workspaceId }]);
      const name = label?.trim();
      const failed = (err: unknown) => {
        toast.error(name ? `Couldn't archive "${name}"` : "Couldn't archive the chat", { description: errorMessage(err) });
        return false;
      };
      // Its finished started chats went with it. Say so, and name any that stay.
      const announce = (row: { startedChats?: StartedOutcomeLike } | null | undefined) => {
        const message = row?.startedChats && startedArchiveToast(row.startedChats, { kind: 'parent', label: name || null });
        if (message) toast.success(message.title, message.description ? { description: message.description } : undefined);
      };
      try {
        announce(await mutateAsync({ id, force: false }));
        return true;
      } catch (err) {
        const dirty = dirtyWorktreeOf(err);
        if (!dirty) return failed(err);
        const force = await confirm(
          archiveAnywayDialog([{ id, label: name || dirty.label, files: dirty.files, omitted: dirty.omitted }], review),
        );
        if (!force) return false;
        try {
          announce(await mutateAsync({ id, force: true }));
          return true;
        } catch (err2) {
          return failed(err2);
        }
      }
    },
    [mutateAsync, confirm, review, leave],
  );

  return { archive, isPending };
}

/**
 * {@link useArchiveExecution} where one chat gives way to the next: on Board,
 * and in a chat open over it. It also says what went, at once, since clearing
 * a folder away can take a while, and has Undo when it's done. With `says`
 * false it's the plain one.
 */
export function useArchiveWithUndo(says = true) {
  const qc = useQueryClient();
  const { archive: plain, isPending } = useArchiveExecution();
  const { mutate: bringBack } = useUndoArchive();
  const withUndo = useCallback(
    async (chat: ArchiveExecutionArgs): Promise<boolean> => {
      const { id, executionId, label } = chat;
      // Pinned as a whole, and the rail's row for it can be another of its tabs.
      const pinned = !!cachedRailSession(qc, id, executionId)?.execution?.pinnedAt;
      const description = label?.trim() || undefined;
      const said = toast.loading('Archiving…', { description });
      const archived = await plain(chat);
      if (archived) toast('Archived', { id: said, description, duration: TAKE_BACK_MS, action: { label: 'Undo', onClick: () => bringBack({ id, pinned }) } });
      else toast.dismiss(said);
      return archived;
    },
    [plain, qc, bringBack],
  );
  return { archive: says ? withUndo : plain, isPending };
}

/**
 * Archive many chats at once, from the Archive chats window: the same steps as
 * one ({@link useArchiveExecution}), each asked or said once for all of them.
 * If the chat on screen is among them it's left on the click. Chats with files
 * that aren't committed come back in one dialog that names them, and Archive
 * anyway archives only those. One toast says how many went, and another names
 * any that failed, since the person may be somewhere else by then.
 */
export function useArchiveMany() {
  const { mutateAsync } = useBulkArchiveSessions();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const review = useReviewChanges();
  const leave = useLeaveArchivedChat();

  return useCallback(
    async (ids: readonly string[]): Promise<void> => {
      if (ids.length === 0) return;
      const rows = new Map(ids.map((id) => [id, cachedRailSession(qc, id)]));
      leave(ids.map((id) => ({ id, executionId: rows.get(id)?.executionId, workspaceId: rows.get(id)?.workspaceId })));

      const { succeeded, dirty, failed, started } = await mutateAsync({ ids: [...ids], force: false });
      let archived = succeeded.length;
      let alsoArchived = started.archived;
      let kept = started.kept;
      if (dirty.length > 0 && (await confirm(archiveAnywayDialog(dirty, review)))) {
        const forced = await mutateAsync({ ids: dirty.map((d) => d.id), force: true });
        archived += forced.succeeded.length;
        failed.push(...forced.failed);
        alsoArchived = [...alsoArchived, ...forced.started.archived];
        kept = [...kept, ...forced.started.kept];
      }

      const message = bulkArchiveToast(archived, { archived: alsoArchived, kept });
      if (message) toast.success(message.title, message.description ? { description: message.description } : undefined);
      if (failed.length > 0) {
        toast.error(`Couldn't archive ${failed.length} chat${failed.length === 1 ? '' : 's'}`, {
          description: failed.map((f) => `${chatTitle(rows.get(f.id)).text}: ${f.message}`).join('\n'),
        });
      }
    },
    [mutateAsync, qc, confirm, review, leave],
  );
}

'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, Loader2, Plus, X } from 'lucide-react';
import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { InlineAction } from '@/components/system/inline-action';
import { MenuAction } from '@/components/system/menu-action';
import { Sheet, SheetContent, SheetTitle } from '@/components/system/sheet';
import { StatusBadge } from '@/components/system/status-badge';
import { useWorkNavigation } from '@/contexts/work-context';
import { useCloseExecutionChat, useExecutionChats } from '@/hooks/use-execution';
import { sessionsApi, type ExecutionChatHistoryEntry } from '@/lib/api/sessions';
import { chatTitle, placeholderTitleClass, type ChatTitle } from '@/lib/sessions/chat-title';
import { cn } from '@/lib/utils';
import { isSessionUnread, latestActivityAt } from '@/lib/utils/session-sort';
import { byTabOrder } from './execution-chat-tabs';
import { TabActivityDot, useTabActivity } from './tab-activity';

function formatWhen(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** A tab's own title. Tabs share the chat's, so it can't tell them apart. */
const tabTitleOf = (entry: ExecutionChatHistoryEntry) => chatTitle(entry, { own: true, untitled: 'Untitled chat' });

interface MobileChatSwitcherProps {
  sessionId: string;
  executionId: string;
  /**
   * The chat's title: its execution's label, the name every list shows and
   * Rename edits (`useChatRename`), or its first message until that arrives.
   * Stable across the chat's tabs.
   */
  title: ChatTitle;
  /** The agent's name, leading the second line when the title says enough. */
  agentName?: string | null;
  /** Status, Live and location, after the lead on the second line, when there's any to say. */
  meta?: ReactNode;
  /** The agent's icon, before the title (`AgentIcon`: its image, emoji or initials). */
  agentIcon?: ReactNode;
  onNewChat?: () => void;
  newChatPending?: boolean;
  /** The rename field, in the title's place while the title is renamed. */
  renameInput?: ReactNode;
}

/**
 * Phone header title and chat switcher, in place of the desktop tab strip so
 * the top of the screen stays one bar. Line one is the chat's title (the
 * same name the lists show), a count of its chats with a dot when another
 * one is waiting on you, unread or running, and a chevron. Tapping it opens a sheet with New
 * chat, the open tabs (each closable) and earlier chats. Line two leads with
 * the open tab's own name when several are open, since the title can't say
 * which one this is, and with the agent's name otherwise.
 */
export function MobileChatSwitcher({
  sessionId,
  executionId,
  title: shown,
  agentName,
  meta,
  agentIcon,
  onNewChat,
  newChatPending,
  renameInput,
}: MobileChatSwitcherProps) {
  const { openExecution } = useWorkNavigation();
  const qc = useQueryClient();
  const { data } = useExecutionChats(executionId, sessionId, { refetchInterval: 30_000 });
  const closeChat = useCloseExecutionChat();
  const [open, setOpen] = useState(false);

  // Warm sibling session rows so switching chats from the sheet is instant,
  // matching ExecutionChatTabs.
  const prefetchIds = [
    ...new Set((data?.sessions ?? []).filter((s) => s.id !== sessionId).map((s) => s.id)),
  ];
  const prefetchKey = prefetchIds.join(',');
  useEffect(() => {
    for (const cid of prefetchIds) {
      void qc.prefetchQuery({
        queryKey: ['session', cid],
        queryFn: () => sessionsApi.get(cid),
        staleTime: 30_000,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefetchKey, sessionId]);

  const entries = (data?.sessions ?? []).map((s) => ({ ...s, isCurrent: s.id === sessionId }));
  const currentEntry = entries.find((s) => s.isCurrent);
  const openTabs = entries.filter((s) => s.status === 'active' || s.isCurrent).sort(byTabOrder);
  const archived = entries.filter((s) => !openTabs.some((t) => t.id === s.id));
  const activityOf = useTabActivity();
  const otherAsking = entries.some((s) => !s.isCurrent && activityOf(s) === 'asking');
  const otherUnread = entries.some((s) => !s.isCurrent && isSessionUnread(s));
  const otherRunning = entries.some((s) => !s.isCurrent && s.running);
  const totalCount = entries.length;

  const title = shown.text;
  // Which tab this is, when the title alone can't tell.
  const tabTitle = openTabs.length > 1 && currentEntry ? tabTitleOf(currentEntry).text : null;
  const tabLabel = tabTitle !== title ? tabTitle : null;
  const lead = tabLabel ?? agentName ?? null;

  const handleCloseTab = (entry: ExecutionChatHistoryEntry & { isCurrent: boolean }) => {
    if (entry.isCurrent) {
      const fallback = openTabs.filter((t) => t.id !== entry.id).at(-1);
      if (!fallback) return;
      openExecution(fallback.id);
    }
    closeChat.mutate(entry.id);
  };

  return (
    <>
      {renameInput ? (
        <div className="flex items-center gap-1.5 min-w-0">
          {agentIcon}
          {renameInput}
        </div>
      ) : (
        <InlineAction
          purpose="heading"
          type="button"
          onClick={() => setOpen(true)}
          aria-label={`Switch chat: ${title}${tabLabel ? `, ${tabLabel}` : ''}${totalCount > 1 ? ` (${totalCount} chats)` : ''}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          className="flex max-w-full min-w-0 items-center gap-1 text-left"
        >
          {agentIcon}
          <span className={cn('truncate text-[14.5px] font-semibold leading-tight text-foreground', placeholderTitleClass(shown.kind))}>
            {title}
          </span>
          {totalCount > 1 && (
            <StatusBadge size="count" className="inline-flex flex-shrink-0 items-center gap-1 tabular-nums">
              {totalCount}
              {otherAsking ? (
                <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-amber-500" />
              ) : otherUnread ? (
                <span aria-hidden className="size-1.5 rounded-full bg-primary" />
              ) : otherRunning ? (
                <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
              ) : null}
            </StatusBadge>
          )}
          <ChevronDown size={14} aria-hidden className="flex-shrink-0 text-muted-foreground" />
        </InlineAction>
      )}
      {/* Clipped, so the line can never run under Tools or the menu. */}
      <div className="flex items-center gap-1.5 min-w-0 overflow-hidden pl-0.5 text-[11px] text-muted-foreground">
        {lead && (
          <>
            <span className={cn('min-w-0 truncate', tabLabel && 'font-medium text-foreground/80')}>{lead}</span>
            {meta && <span aria-hidden className="flex-shrink-0 text-muted-foreground/50">·</span>}
          </>
        )}
        {meta}
      </div>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" showCloseButton={false} padding="md" className="max-h-[82dvh] flex flex-col">
          <SheetTitle className="sr-only">Switch chat</SheetTitle>
          <div aria-hidden className="mx-auto mb-3 h-1 w-9 flex-shrink-0 rounded-full bg-muted-foreground/30" />

          <div className="flex flex-shrink-0 items-center justify-between gap-3 border-b border-border pb-3">
            <div className="min-w-0">
              <div className={cn('truncate text-[15px] font-semibold text-foreground', shown.kind === 'standIn' && placeholderTitleClass(shown.kind))}>
                {shown.kind === 'untitled' ? 'Chats' : title}
              </div>
              {data && (
                <div className="text-[12px] text-muted-foreground">
                  {totalCount === 1 ? '1 chat' : `${totalCount} chats`}
                </div>
              )}
            </div>
            {onNewChat && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={newChatPending}
                onClick={() => {
                  setOpen(false);
                  onNewChat();
                }}
                className="flex-shrink-0 gap-1"
              >
                {newChatPending ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
                New chat
              </Button>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto pt-2">
            {openTabs.length > 0 && (
              <div className="space-y-0.5">
                {archived.length > 0 && (
                  <div className="px-2 pb-1 pt-0.5 text-[11px] font-semibold text-muted-foreground/75">
                    Open chats
                  </div>
                )}
                {openTabs.map((entry) => {
                  const unread = !entry.isCurrent && isSessionUnread(entry);
                  const { text: label, kind } = tabTitleOf(entry);
                  const canClose = openTabs.length > 1;
                  return (
                    <div
                      key={entry.id}
                      className="flex items-center gap-1"
                    >
                      <MenuAction
                        type="button"
                        size="touch"
                        selected={entry.isCurrent}
                        aria-current={entry.isCurrent ? 'page' : undefined}
                        onClick={() => {
                          if (!entry.isCurrent) openExecution(entry.id);
                          setOpen(false);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                      >
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="flex items-center gap-1.5 min-w-0">
                            {unread && <span aria-hidden className="size-1.5 flex-shrink-0 rounded-full bg-primary" />}
                            <span className={cn('truncate text-[14px] text-foreground', unread || entry.isCurrent ? 'font-semibold' : 'font-medium', placeholderTitleClass(kind))}>
                              {label}
                            </span>
                            <TabActivityDot activity={activityOf(entry)} labelled className="size-1.5" />
                          </span>
                          <span className="text-[11.5px] text-muted-foreground">
                            {entry.isCurrent ? 'Current' : (
                              <>
                                {unread && <span className="text-primary">Unread · </span>}
                                {formatWhen(latestActivityAt(entry) ?? entry.startedAt)}
                              </>
                            )}
                          </span>
                        </span>
                        {entry.isCurrent && <Check size={15} className="flex-shrink-0 text-primary" strokeWidth={2.5} />}
                      </MenuAction>
                      {canClose && (
                        <IconButton
                          type="button"
                          label={`Close ${label}`}
                          variant="ghost"
                          size="touch"
                          disabled={closeChat.isPending}
                          onClick={() => handleCloseTab(entry)}
                        >
                          <X size={15} />
                        </IconButton>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {archived.length > 0 && (
              <div className="mt-3 space-y-0.5 border-t border-border pt-2.5">
                <div className="px-2 pb-1 text-[11px] font-semibold text-muted-foreground/75">
                  Earlier chats
                </div>
                {archived.map((entry) => {
                  const unread = isSessionUnread(entry);
                  const { text: label, kind } = tabTitleOf(entry);
                  return (
                    <MenuAction
                      key={entry.id}
                      type="button"
                      size="touch"
                      onClick={() => {
                        openExecution(entry.id);
                        setOpen(false);
                      }}
                      className="flex w-full items-center gap-2.5 text-left"
                    >
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="flex items-center gap-1.5 min-w-0">
                          {unread && <span aria-hidden className="size-1.5 flex-shrink-0 rounded-full bg-primary" />}
                          <span className={cn('truncate text-[14px] text-foreground', unread ? 'font-semibold' : 'font-medium', placeholderTitleClass(kind))}>
                            {label}
                          </span>
                        </span>
                        <span className="text-[11.5px] text-muted-foreground">
                          {unread && <span className="text-primary">Unread · </span>}
                          Archived · {formatWhen(latestActivityAt(entry) ?? entry.startedAt)}
                        </span>
                      </span>
                    </MenuAction>
                  );
                })}
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

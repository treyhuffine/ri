'use client';
import { InlineAction } from '@/components/system/inline-action';

import { Button } from '@/components/system/button';
import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { History, Maximize2, MessageSquare } from 'lucide-react';
import { apiErrorStatus } from '@/lib/api/client';
import { ChatLookupState } from '@/components/chat/chat-lookup-state';
import { HarnessChatSession } from '@/components/chat/harness-chat';
import { ExecutionTranscript } from '@/components/executions/execution-transcript';
import { ExecutionActionBar } from '@/components/executions/action-bar/execution-action-bar';
import { ExecutionChatsMenu } from '@/components/executions/execution-chat-tabs';
import { ChatStatusText, CHAT_STATUS_DOT, useChatStatus } from '@/components/executions/chat-status';
import { ArchivedChatNotice } from '@/components/executions/archived-chat-notice';
import { ChatTitleInput, TITLE_ON_ITS_WAY, useChatRename } from '@/components/executions/chat-title-rename';
import {
  ExecutionChatColumn,
  useExecutionChat,
  useStartExecutionChat,
  type ExecutionChatState,
} from '@/components/executions/execution-chat-column';
import type { ExecutionComposerHandle } from '@/components/executions/execution-composer';
import { requestWorkbenchView } from '@/components/executions/workbench/view-request';
import { useWorkActivity } from '@/contexts/work-context';
import { useContinueSession, useExecutionChats, useSession } from '@/hooks/use-execution';
import { useMarkSessionRead, useWorkspace } from '@/hooks/use-workspaces';
import { useCoordinatorName } from '@/hooks/use-user-state';
import { useOpenFileListener } from '@/lib/entity-refs/open-file-event';
import type { ChatSessionWithExecution } from '@/lib/api/dto/records';
import type { WorkspaceRecord } from '@/db/types';
import { isSessionUnread } from '@/lib/utils/session-sort';
import { BACKGROUND_DOT } from '@/components/workspaces/activity-style';
import { Tip } from '@/components/ui/tip';
import { chatTitle } from '@/lib/sessions/chat-title';
import { cn } from '@/lib/utils';

/**
 * A chat open beside an agent's main chat (docs/agents-view-spec.md,
 * "Chats beside the agent"). The agent view is where you oversee the
 * agent's work, so a chat you open from it (a link in the main chat, a row
 * in Overview) opens here, in the tools panel, instead of leaving.
 *
 * It's the chat itself, not a preview: the same column the execution view
 * has (execution-chat-column.tsx), so you can answer a question, approve,
 * steer or stop it here. The workbench's tools (files, preview, terminal,
 * changes) stay in the full view, one click away on Full view. The git
 * chip comes along, since it's where the work ends up.
 *
 * Board shows chats this way too, over the board (docs/home-tabs.md). There
 * it's in no agent's view, so it always names the chat's agent, and it opens
 * with the caret in the composer, since you came to answer.
 *
 * Put away with the × on its tab. Putting it away never closes or
 * archives the chat, but archiving it puts it away (the agent view's
 * `leaveChat`). Links inside it open here too, replacing it.
 */
export function AgentBesideChat({
  chatId,
  agent,
  active,
  onOpenChat,
  onOpenFull,
  onClose,
  label = 'Chat beside the agent',
  autoFocus = false,
}: {
  chatId: string;
  /** The agent whose view this is, or null outside one. A chat in another agent names its agent. */
  agent: WorkspaceRecord | null;
  /** Its tab is in front, so it's being looked at: viewing is the read receipt. */
  active: boolean;
  /** Show another chat here (a sibling on the execution, a new one). */
  onOpenChat: (chatId: string) => void;
  /** Leave for the chat's full view. */
  onOpenFull: (chatId: string) => void;
  onClose: () => void;
  /** What the region is called. */
  label?: string;
  /** Put the caret in the composer as it opens. Beside an agent, looking comes first and the main chat keeps it. */
  autoFocus?: boolean;
}) {
  const { data: session, error, fetchStatus, refetch } = useSession(chatId);

  let body: ReactNode;
  if (!session) {
    body = apiErrorStatus(error) === 404 ? (
      <div className="flex flex-1 items-center justify-center px-8 text-center">
        <div>
          <p className="text-[13px] font-semibold text-foreground">This chat isn&apos;t here anymore.</p>
          <p className="mt-1 text-[11px] text-muted-foreground/80">It may have been deleted, or the link is wrong.</p>
          <Button
            onClick={onClose}
            variant="ghost"
            size="sm"
            className="mt-3 inline-flex items-center"
          >
            Put it away
          </Button>
        </div>
      </div>
    ) : (
      <ChatLookupState paused={fetchStatus === 'paused'} error={error} retry={() => void refetch()} />
    );
  } else if (session.type === 'execution' || session.executionId) {
    body = <BesideExecutionChat key={chatId} session={session} agent={agent} active={active} onOpenChat={onOpenChat} onOpenFull={onOpenFull} autoFocus={autoFocus} />;
  } else {
    body = <BesideOtherChat key={chatId} session={session} agent={agent} active={active} autoFocus={autoFocus} />;
  }

  return (
    <section aria-label={label} className="flex h-full min-h-0 min-w-0 flex-col bg-background">
      {body}
    </section>
  );
}

/**
 * An execution chat: its header, then its column. An archived chat shows
 * its conversation and waits for Continue rather than resuming on sight:
 * looking at an old chat from a link shouldn't bring it back.
 */
function BesideExecutionChat({
  session,
  agent,
  active,
  onOpenChat,
  onOpenFull,
  autoFocus,
}: {
  session: ChatSessionWithExecution;
  agent: WorkspaceRecord | null;
  active: boolean;
  autoFocus: boolean;
  onOpenChat: (chatId: string) => void;
  onOpenFull: (chatId: string) => void;
}) {
  const chatId = session.id;
  const chat = useExecutionChat(chatId);
  const composerRef = useRef<ExecutionComposerHandle | null>(null);
  const newChat = useStartExecutionChat(chatId, onOpenChat);
  const continueWork = useContinueSession(chatId);
  const rootRef = useRef<HTMLDivElement>(null);
  useReadWhileShown(chatId, active, chat.isRunning);

  // File chips in this chat open its full view on Files, at the file: the
  // file tree and viewer are the workbench's. Only chips in this chat, so
  // the main chat's own chips are left alone.
  useOpenFileListener(
    useCallback(
      (detail) => {
        if (!detail.origin || !rootRef.current?.contains(detail.origin)) return;
        requestWorkbenchView(chatId, 'files', detail.path);
        onOpenFull(chatId);
      },
      [chatId, onOpenFull],
    ),
  );

  const current = chat.session ?? session;
  const archived = current.status === 'archived';
  return (
    <div ref={rootRef} className="flex min-h-0 flex-1 flex-col">
      <BesideHeader
        session={current}
        agent={agent}
        chat={chat}
        onOpenChat={onOpenChat}
        onOpenFull={() => onOpenFull(chatId)}
      />
      {chat.session ? (
        <ExecutionChatColumn
          chat={chat}
          composerRef={composerRef}
          autoFocus={autoFocus}
          // Short, for the narrower column, and about what you do from here.
          placeholder={agent ? 'Steer this chat' : 'Reply'}
          composerDisabledReason={archived ? (continueWork.isPending ? 'Resuming…' : 'Continue this chat to reply') : undefined}
          notice={archived && <ArchivedChatNotice reopen={continueWork} />}
          onSwitchProvider={newChat.start}
          switchingProvider={newChat.isPending}
          onOpenFork={onOpenChat}
        />
      ) : (
        <ChatLookupState error={chat.error} retry={() => undefined} />
      )}
    </div>
  );
}

/**
 * Who it is and where it stands, and the ways out: the execution's other
 * chats when it has more than one, the git chip, and Full view. The title
 * renames in place, as in the full view's header.
 */
function BesideHeader({
  session,
  agent,
  chat,
  onOpenChat,
  onOpenFull,
}: {
  session: ChatSessionWithExecution;
  agent: WorkspaceRecord | null;
  chat: ExecutionChatState;
  onOpenChat: (chatId: string) => void;
  onOpenFull: () => void;
}) {
  const status = useChatStatus({
    session,
    workspace: chat.workspace,
    isRunning: chat.isRunning,
    hasBackgroundTasks: chat.hasBackgroundTasks,
  });
  const { data: chats } = useExecutionChats(session.executionId ?? null, session.id, { refetchInterval: 30_000 });
  const entries = (chats?.sessions ?? []).map((s) => ({ ...s, isCurrent: s.id === session.id }));
  const rename = useChatRename(session, { untitled: 'Untitled chat' });
  // Over Board the card's line is right above and leads, so the name is grey here, as an agent's is on a card.
  const leads = !(agent === null && session.turnStatus?.line);
  const elsewhere = session.workspaceId && session.workspaceId !== agent?.id ? chat.workspace?.name : null;

  return (
    <header className="@container/beside flex flex-shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border px-3 py-1.5">
      <div className="flex min-w-0 flex-1 basis-56 items-center gap-2">
        {entries.length > 1 && (
          <ExecutionChatsMenu
            entries={entries}
            onOpen={onOpenChat}
            unreadElsewhere={entries.some((s) => !s.isCurrent && isSessionUnread(s))}
          />
        )}
        <div className="min-w-0 flex-1">
          <h2 className={cn('flex min-w-0 items-center text-[12.5px]', leads ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground')}>
            {elsewhere && (
              <Tip label={elsewhere} onlyWhenTextHidden>
                <span className="max-w-[45%] flex-shrink-0 truncate font-medium text-muted-foreground">{elsewhere} ›{'\u00a0'}</span>
              </Tip>
            )}
            {rename.editing ? (
              // Sized and placed so the text stays where the title's was.
              <ChatTitleInput rename={rename} className="flex-1" />
            ) : (
              <Tip label={rename.locked ? TITLE_ON_ITS_WAY : rename.title.text} onlyWhenTextHidden={!rename.locked}>
                <InlineAction
                  type="button"
                  aria-disabled={rename.locked || undefined}
                  dimmed={rename.title.kind === 'standIn'}
                  onClick={rename.begin}
                  className={cn('min-w-0 cursor-text truncate text-left', rename.title.kind === 'untitled' && 'italic')}
                >
                  {rename.title.text}
                </InlineAction>
              </Tip>
            )}
          </h2>
          {/* Over Board, its card's line and place already say it's done. */}
          {!(agent === null && status.quiet) && <ChatStatusText status={status} className="text-[11px]" />}
        </div>
      </div>
      <div className="ml-auto flex min-w-0 max-w-full items-center gap-1.5">
        {chat.workspace && <ExecutionActionBar session={session} workspace={chat.workspace} fit />}
        <Tip label="Open it with its files, changes, preview and terminal">
          <Button
            type="button"
            onClick={onOpenFull}
            variant="secondary"
            size="sm"
            className="inline-flex flex-shrink-0 items-center gap-1.5"
          >
            <Maximize2 size={12} />
            Full view
          </Button>
        </Tip>
      </div>
    </header>
  );
}

/**
 * A chat that isn't an execution's: the app's main chat or another
 * agent's, reached through a link between chats. Live like any other, with
 * a header naming whose it is.
 */
function BesideOtherChat({ session, agent, active, autoFocus }: { session: ChatSessionWithExecution; agent: WorkspaceRecord | null; active: boolean; autoFocus: boolean }) {
  const { data: owner } = useWorkspace(session.workspaceId ?? null);
  const coordinatorName = useCoordinatorName();
  const archived = session.status === 'archived';
  useReadWhileShown(session.id, active && !archived, false);
  const whose = session.type === 'coordinator'
    ? agent && session.workspaceId === agent.id ? `${agent.name}'s earlier main chat` : session.workspaceId ? `${owner?.name ?? 'Agent'} main chat` : `${coordinatorName} main chat`
    : 'Chat';
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        {archived ? <History size={13} className="text-muted-foreground" /> : <MessageSquare size={13} className="text-muted-foreground" />}
        <div className="min-w-0">
          <h2 className="truncate text-[12.5px] font-semibold text-foreground">{session.label ?? session.standInTitle ?? whose}</h2>
          <p className="truncate text-[11px] text-muted-foreground">{archived ? `${whose} · archived` : whose}</p>
        </div>
      </header>
      {archived ? (
        <ExecutionTranscript session={session} workspace={undefined} isRunning={false} />
      ) : (
        <HarnessChatSession sessionId={session.id} autoFocusComposer={autoFocus} />
      )}
    </div>
  );
}

/**
 * Viewing is the read receipt: mark the chat read when its tab comes to
 * the front, and when a reply lands while it's in front. The composer marks
 * it read on focus and send as well.
 */
function useReadWhileShown(chatId: string, shown: boolean, isRunning: boolean) {
  const markRead = useMarkSessionRead();
  const markReadRef = useRef(markRead);
  useEffect(() => {
    markReadRef.current = markRead;
  }, [markRead]);
  useEffect(() => {
    if (shown) markReadRef.current.mutate(chatId);
  }, [shown, chatId]);
  const prevRunningRef = useRef(isRunning);
  useEffect(() => {
    if (prevRunningRef.current && !isRunning && shown) markReadRef.current.mutate(chatId);
    prevRunningRef.current = isRunning;
  }, [isRunning, shown, chatId]);
}

/**
 * The chat beside, in a word and a dot: its title, and how it's doing by
 * the same signals the rail shows (working, waiting on you, something
 * running in the background). Its tab and the tools box both show it.
 */
export function useBesideChatSummary(chatId: string): { title: string; dot: string | null } {
  const { data: session } = useSession(chatId);
  const { streamingSessionIds, pendingInputSessionIds, backgroundSessionIds } = useWorkActivity();
  const title = session ? chatTitle(session, { untitled: 'Untitled chat' }).text : 'Chat';
  const dot = pendingInputSessionIds.has(chatId)
    ? cn(CHAT_STATUS_DOT.amber, 'animate-pulse')
    : streamingSessionIds.has(chatId)
      ? cn(CHAT_STATUS_DOT.green, 'animate-pulse')
      : backgroundSessionIds.has(chatId)
        ? BACKGROUND_DOT
        : null;
  return { title, dot };
}

/** The beside chat's tab in the tools strip. */
export function BesideChatTabLabel({ chatId }: { chatId: string }) {
  const { title, dot } = useBesideChatSummary(chatId);
  return (
    <>
      <MessageSquare size={12} className="flex-shrink-0" />
      <span className="max-w-40 truncate">{title}</span>
      {dot && <span aria-hidden className={cn('h-1.5 w-1.5 flex-shrink-0 rounded-full', dot)} />}
    </>
  );
}

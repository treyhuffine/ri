'use client';

import { useState, type KeyboardEvent } from 'react';
import { Archive, ArrowRight, ArrowUp, Check, GitMerge, GitPullRequest, Loader2 } from 'lucide-react';
import { AgentIcon } from '@/components/agents/agent-icon';
import { PendingInputArea } from '@/components/chat-ui/pending-input-area';
import { Button } from '@/components/system/button';
import { Card } from '@/components/system/card';
import { IconButton } from '@/components/system/icon-button';
import { InlineAction } from '@/components/system/inline-action';
import { TextArea } from '@/components/system/text-area';
import { Tip } from '@/components/ui/tip';
import { StartedFromLine } from '@/components/workspaces/started-mark';
import { matchesSendKey } from '@/constants/commands';
import { useAskPulls, useBoardCard, useCardDraft, useCardReply } from '@/hooks/use-board-card';
import { usePendingInput } from '@/hooks/use-execution';
import { useTouchFirst } from '@/hooks/use-touch-first';
import type { AskPulls, BoardCard } from '@/lib/api/sessions';
import { attachmentUrl } from '@/lib/attachments/view';
import { chatTitle, placeholderTitleClass } from '@/lib/sessions/chat-title';
import { asksOnlyToMerge } from '@/lib/sessions/turn-status';
import type { WorkColumnId, WorkItem } from '@/lib/sessions/work-board';
import { formatCompactRelative } from '@/lib/utils/relative-time';
import { latestActivityAt } from '@/lib/utils/session-sort';
import { cn } from '@/lib/utils';

/** What a card is about, whether it's a chat or an agent's main chat. */
export function workItemIdentity({ row }: WorkItem) {
  if (row.kind === 'agent') {
    const { workspace, chat } = row.item;
    return { agent: workspace.name, icon: workspace, title: 'Main chat', titleKind: 'title' as const, at: latestActivityAt(chat), waitingOn: chat.waitingOn ?? null };
  }
  const { session } = row;
  const { text, kind } = chatTitle(session, { untitled: 'Untitled chat' });
  const name = session.workspaceName ?? 'No agent';
  return {
    agent: name,
    icon: { name, attachments: session.workspaceAttachments ?? [], emoji: session.workspaceEmoji ?? null, areaId: session.workspaceAreaId ?? null },
    title: text, titleKind: kind, at: session.lastActivityAt ?? session.startedAt, waitingOn: session.waitingOn ?? null,
  };
}

/**
 * One chat on the Board you work from (docs/board-trial.md), with enough on
 * it to answer from: what it asks or says, what answering sets going, the
 * start of its last reply, its next step or options as buttons, and a box to
 * reply in. The rest of the card opens the chat over the board.
 */
export function WorkCard({ item, column, open, showFrom = true, onOpen, onSent, onSettle, onRead, onArchive }: {
  item: WorkItem;
  column: WorkColumnId;
  /** Its chat is open over the board. */
  open: boolean;
  showFrom?: boolean;
  onOpen: () => void;
  /** Its reply was sent from here. */
  onSent: () => void;
  onSettle: () => void;
  onRead: () => void;
  onArchive: (() => void) | null;
}) {
  const { agent, icon, title, titleKind, at, waitingOn } = workItemIdentity(item);
  const { turnStatus, pending, chatId } = item;
  const { data } = useBoardCard(item);
  const reply = useCardReply(chatId);
  const [sent, setSent] = useState(false);
  const send = async (text: string) => {
    await reply.mutateAsync(text);
    setSent(true);
    onSent();
  };

  const line = pending ? null : turnStatus?.line ?? null;
  const headline = line ?? title;
  const asks = column === 'needsYou' && !pending;
  const ago = formatCompactRelative(at);
  const startedBy = item.row.kind === 'execution' ? item.row.session.startedBy : null;
  const canReply = column !== 'working' && !pending;
  const { data: pulls } = useAskPulls(item, asks);

  return (
    <Card as="article" padding="md" shadow selected={open} data-board-card={item.key} aria-label={`${agent}: ${title}`}
      className="relative flex w-full min-w-0 flex-col gap-1.5 wrap-anywhere">
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <AgentIcon workspace={icon} size="xs" />
        <span className={cn('truncate', line ? 'max-w-[45%] shrink-0' : 'flex-1')}>{agent}</span>
        {line && <><span aria-hidden className="shrink-0 opacity-50">·</span>
          <Tip label={title} onlyWhenTextHidden><span className={cn('min-w-0 flex-1 truncate', placeholderTitleClass(titleKind))}>{title}</span></Tip></>}
        {at && ago && <time dateTime={at} className="shrink-0 text-[11px] tabular-nums">{ago}</time>}
      </div>
      {/* The words are the button, and it covers the card. The controls below sit above it.
          The clamp is on the words inside: on the button, its round corners would cut into them. */}
      <InlineAction type="button" purpose="heading" onClick={onOpen} aria-pressed={open} data-board-open
        className={cn('w-fit text-left after:absolute after:inset-0', !line && placeholderTitleClass(titleKind))}>
        <span className="line-clamp-4">{headline}</span>
      </InlineAction>
      {showFrom && startedBy && <StartedFromLine startedBy={startedBy} className="text-xs" />}
      {asks && turnStatus?.unblocks && (
        <p className="line-clamp-2 text-xs leading-snug text-muted-foreground"><span className="font-medium text-foreground/80">Then:</span> {turnStatus.unblocks}</p>
      )}
      {!pending && data?.lastReply && (
        <p className={cn('text-xs leading-relaxed text-muted-foreground', asks ? 'line-clamp-3' : 'line-clamp-2')}>{data.lastReply}</p>
      )}
      {!pending && !!data?.pictures.length && <Pictures files={data.pictures} />}
      {asks && !!pulls?.pulls.length && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <Pulls pulls={pulls.pulls} />
          {pulls.over && <Button type="button" size="sm" variant="secondary" onClick={onSettle} className="relative z-10"><Check />Already done</Button>}
        </div>
      )}
      {pending && <Waiting chatId={chatId} fallback={waitingOn} />}
      {canReply && (sent
        ? <p role="status" className="flex items-center gap-1.5 pt-0.5 text-xs text-muted-foreground"><Check className="size-3.5" />Sent. It&apos;s on it.</p>
        : <div className="relative z-10 mt-0.5 flex flex-col gap-1.5">
          {data && <Answers card={data} asked={asks && !!line} merged={!!pulls?.over} disabled={reply.isPending} onSend={(text) => void send(text).catch(() => {})} />}
          <div className="flex items-end gap-1">
            <ReplyBox chatId={chatId} name={title} pending={reply.isPending} onSend={send} />
            {asks
              ? !pulls?.over && <IconButton type="button" size="sm" label="Already done" tooltip="Already done. Takes it off Needs you without a reply" onClick={onSettle}><Check /></IconButton>
              : column === 'finished' && <IconButton type="button" size="sm" label="Mark as read" onClick={onRead}><Check /></IconButton>}
            {onArchive && <IconButton type="button" size="sm" label="Archive" onClick={onArchive}><Archive /></IconButton>}
          </div>
        </div>)}
    </Card>
  );
}

/** What the agent is stopped on, answered right here with the chat's own card. */
function Waiting({ chatId, fallback }: { chatId: string; fallback: string | null }) {
  const { data } = usePendingInput(chatId);
  if (!data?.length) return fallback ? <p className="line-clamp-4 text-xs leading-relaxed text-muted-foreground">{fallback}</p> : null;
  return <div className="relative z-10 mt-0.5"><PendingInputArea sessionId={chatId} flush /></div>;
}

/**
 * The handoff's next step, or its options, each sending the reply its agent
 * wrote for it. `asked`: the card's headline is already the question. `merged`:
 * what it named is in, so a button that only says to merge it is gone.
 */
function Answers({ card, asked, merged, disabled, onSend }: { card: BoardCard; asked: boolean; merged: boolean; disabled: boolean; onSend: (text: string) => void }) {
  const stands = (label: string) => !(merged && asksOnlyToMerge(label));
  if (card.decision) {
    return (
      <div role="group" aria-label={card.decision.question} className="flex flex-col gap-1">
        {!asked && <p className="text-xs font-medium leading-snug text-foreground/90">{card.decision.question}</p>}
        <div className="flex flex-wrap gap-1.5">
          {card.decision.options.filter((option) => stands(option.label)).map((option) => (
            <Tip key={option.label} label={option.detail ?? `Sends "${option.message}"`}>
              <Button type="button" size="sm" variant={option.recommended ? 'primary' : 'secondary'} disabled={disabled} onClick={() => onSend(option.message)} className="min-w-0 shrink">
                <span className="truncate">{option.label}</span>
              </Button>
            </Tip>
          ))}
        </div>
      </div>
    );
  }
  if (!card.nextStep || !stands(card.nextStep.label)) return null;
  const { label, message } = card.nextStep;
  return (
    <div className="flex">
      <Tip label={`Sends "${message}"`}>
        <Button type="button" size="sm" variant="primary" disabled={disabled} onClick={() => onSend(message)} className="min-w-0 shrink">
          <ArrowRight /><span className="truncate">{label}</span>
        </Button>
      </Tip>
    </div>
  );
}

/** One line until you type in it. Enter sends, as in the chat. */
function ReplyBox({ chatId, name, pending, onSend }: { chatId: string; name: string; pending: boolean; onSend: (text: string) => Promise<void> }) {
  const [text, setText] = useCardDraft(chatId);
  const touchFirst = useTouchFirst();
  const ready = !!text.trim() && !pending;
  const submit = () => {
    if (!ready) return;
    // Cleared once the Home has it, so a send that fails keeps the words.
    onSend(text.trim()).then(() => setText(''), () => {});
  };
  return (
    <div className="flex min-w-0 flex-1 items-end gap-1">
      <TextArea aria-label={`Reply to ${name}`} placeholder="Reply" rows={1} autoSize maxRows={6} size="sm" value={text} readOnly={pending}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
          if (!matchesSendKey(e.nativeEvent, touchFirst)) return;
          e.preventDefault();
          submit();
        }}
        className="min-w-0 flex-1" />
      {(text.trim() || pending) && (
        <IconButton type="button" size="sm" variant="primary" label="Send reply" disabled={!ready} onClick={submit}>
          {pending ? <Loader2 className="animate-spin" /> : <ArrowUp />}
        </IconButton>
      )}
    </div>
  );
}

/** What the handoff shows, small. The chat opens them. One size, so a card keeps its height as they load. */
function Pictures({ files }: { files: BoardCard['pictures'] }) {
  return (
    <div className="flex gap-1.5">
      {files.map((file) => (
        // eslint-disable-next-line @next/next/no-img-element -- served from the attachment store with auth
        <img key={file.fileName} src={attachmentUrl(file.fileName)} alt={file.originalName} loading="lazy"
          className="aspect-[8/5] h-16 min-w-0 shrink rounded border border-border bg-muted object-cover object-top" />
      ))}
    </div>
  );
}

const CHECKS: Record<string, string> = { SUCCESS: 'checks passed', FAILURE: 'checks failing', ERROR: 'checks failing', PENDING: 'checks running', EXPECTED: 'checks running' };

/** The pull requests an ask is about, each with its checks, or merged or closed. Its repository shows when there's more than one. */
function Pulls({ pulls }: Pick<AskPulls, 'pulls'>) {
  const several = new Set(pulls.map((pull) => pull.repo)).size > 1;
  return pulls.map(({ repo, number, url, state, checks }) => {
    const stands = state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' : checks && CHECKS[checks];
    return (
      <a key={`${repo}#${number}`} href={url} target="_blank" rel="noopener noreferrer" className="relative z-10 flex min-w-0 max-w-full items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline">
        {state === 'MERGED' ? <GitMerge className="size-3.5 shrink-0" /> : <GitPullRequest className="size-3.5 shrink-0" />}
        <span className="truncate">{several && repo.split('/')[1]}#{number}{stands && ` · ${stands}`}</span>
      </a>
    );
  });
}

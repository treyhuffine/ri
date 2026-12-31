'use client';

import { useEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, ArrowRight, ArrowUp, Check, GitMerge, GitPullRequest, Loader2, Reply, SkipForward, X } from 'lucide-react';
import { AgentIcon } from '@/components/agents/agent-icon';
import { PendingInputArea } from '@/components/chat-ui/pending-input-area';
import { Button } from '@/components/system/button';
import { Card } from '@/components/system/card';
import { IconButton } from '@/components/system/icon-button';
import { InlineAction } from '@/components/system/inline-action';
import { Meta, MetaItem } from '@/components/system/meta';
import { TextArea } from '@/components/system/text-area';
import { Tip } from '@/components/ui/tip';
import { matchesSendKey } from '@/constants/commands';
import { AnswerPlaceProvider, type AnswerPlace } from '@/contexts/answered-context';
import { useAskPulls, useBoardCard, useCardDraft, useCardReply } from '@/hooks/use-board-card';
import { stillWaiting, usePendingInput } from '@/hooks/use-execution';
import { useTouchFirst } from '@/hooks/use-touch-first';
import type { AskPulls, BoardCard } from '@/lib/api/sessions';
import { chatTitle, placeholderTitleClass } from '@/lib/sessions/chat-title';
import type { SentFrom } from '@/lib/sessions/sent-from';
import { asksOnlyToMerge } from '@/lib/sessions/turn-status';
import { askedAt, askSize, type AskSize, type BoardColumnId, type WorkItem } from '@/lib/sessions/work-board';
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

/** How much of you an ask takes, as one word: the column already says it's for you. */
const SIZE_LABEL: Record<Exclude<AskSize, 'unsized'>, string> = { blocked: 'Paused', quick: 'Quick', minutes: 'Few min', block: 'Long' };

/**
 * Pointing at a card, or tabbing into it, swaps the word at its right for its
 * controls. They keep their place in the tab order at no width, and only the
 * agent's name gives them room, so nothing else on the card moves.
 */
const GIVES_WAY = 'pointer-fine:group-hover/card:hidden pointer-fine:group-has-[:focus-visible]/card:hidden';
const CONTROLS = 'relative z-10 -mr-1.5 flex w-0 shrink-0 items-center overflow-hidden opacity-0 group-hover/card:w-auto group-hover/card:opacity-100 group-has-[:focus-visible]/card:w-auto group-has-[:focus-visible]/card:opacity-100 pointer-coarse:hidden';
/** On the deck they sit where a task's do, beside the words. */
const DECK_CONTROLS = 'absolute -top-1 right-0 z-10 flex items-center opacity-0 group-hover/card:opacity-100 group-has-[:focus-visible]/card:opacity-100 pointer-coarse:hidden';

/**
 * For what takes a card away: the next one slides under the pointer, and the
 * second click of a double-click would take that one too.
 */
export const onceClicked = (run: () => void) => (e: MouseEvent) => { if (e.detail < 2) run(); };

/**
 * One chat on Home's Board (docs/home-tabs.md). At rest it's three lines to
 * read: whose it is and how big, what it asks or says, and one line of why. A
 * click opens the chat over the board. Reply, Done and Archive show when you
 * point at it, and Reply opens the answer here, on this card alone. On the
 * deck it's a row laid out like the tasks around it instead: the words, whose
 * it is and how big, and the deck's reason for it.
 */
export function WorkCard({ item, column, open, replying, sent, deck, onOpen, onReplying, onSent, onSettle, onRead, onArchive }: {
  item: WorkItem;
  column: BoardColumnId;
  /** Its chat is open over the board. */
  open: boolean;
  /** Its answer is open on the card. One card at a time has it. */
  replying: boolean;
  /** Answered, and its agent hasn't started on it yet. */
  sent: boolean;
  /** Set on the deck (docs/deck-chats.md): why it's there today, and taking it off. */
  deck?: { why: string | null; onNotToday: () => void };
  onOpen: () => void;
  onReplying: (on: boolean) => void;
  /** Its reply was sent from here. */
  onSent: () => void;
  onSettle: () => void;
  onRead: () => void;
  onArchive: (() => void) | null;
}) {
  const { agent, icon, title, titleKind, at, waitingOn } = workItemIdentity(item);
  const { turnStatus, pending, chatId } = item;
  const idle = column !== 'working';
  const { data } = useBoardCard(item, idle);
  const sentFrom = deck ? 'deck_card' : 'board_card';
  const reply = useCardReply(sentFrom);
  const controls = idle && !sent && !replying;
  const send = async (text: string) => {
    await reply.mutateAsync({ chatId, text, to: askedAt(item) });
    onSent();
  };

  const asks = column === 'needsYou' && !pending;
  const { data: pulls } = useAskPulls(item, asks);
  const line = pending ? waitingOn : turnStatus?.line ?? null;
  const size = column === 'needsYou' ? askSize(item) : 'unsized';
  const age = waitedDays(pending ? at : turnStatus?.at ?? at);
  const why = sent ? "Sent. It's on it."
    : pending ? line && title
    : asks ? (pulls?.over ? inWords(pulls.pulls) : deck?.why ? deck.why : turnStatus?.unblocks ? `Unblocks: ${turnStatus.unblocks}` : data?.lastReply)
    // What finished says it in its line. Without one, its reply does.
    : idle && !line ? data?.lastReply : null;

  const controlRow = controls && (
    <div className={deck ? DECK_CONTROLS : CONTROLS}>
      <IconButton type="button" size="sm" label={pending ? 'Answer' : 'Reply'} onClick={onceClicked(() => onReplying(true))}><Reply /></IconButton>
      {asks && <IconButton type="button" size="sm" label="Done" tooltip="Done already. Takes it off Needs you without a reply" onClick={onceClicked(onSettle)}><Check /></IconButton>}
      {column === 'finished' && <IconButton type="button" size="sm" label="Mark as read" onClick={onceClicked(onRead)}><Check /></IconButton>}
      {deck && <IconButton type="button" size="sm" label="Not today" tooltip="Not today. It stays on Board" onClick={onceClicked(deck.onNotToday)}><SkipForward /></IconButton>}
      {onArchive && !pending && <IconButton type="button" size="sm" label="Archive" onClick={onceClicked(onArchive)}><Archive /></IconButton>}
    </div>
  );

  return (
    <Card as="article" selected={open} {...(deck && { surface: 'plain', padding: 'none' })} data-board-card={item.key} aria-label={`${agent}: ${title}`} className="group/card relative flex w-full min-w-0 flex-col gap-0.5 wrap-anywhere">
      {/* The words are the button, and it covers the card. The controls sit above it.
          First in the page and second to look at, so Tab gets to the chat before what you can do to it.
          The clamp is on the words inside: on the button, its round corners would cut into them. */}
      <InlineAction type="button" purpose={deck ? 'heading' : 'label'} onClick={onceClicked(onOpen)} aria-pressed={open} data-board-open
        className={cn('w-fit text-left after:absolute after:inset-0', deck && 'mr-28', !line && placeholderTitleClass(titleKind))}>
        <span className="line-clamp-2">{line ?? title}</span>
      </InlineAction>
      {deck ? <>
        <Meta className="mt-1.5 gap-1.5">
          <MetaItem kind="agent" className="min-w-0"><span className="inline-flex min-w-0 items-center gap-1.5"><AgentIcon workspace={icon} size="xs" /><span className="truncate">{agent} asks</span></span></MetaItem>
          {size !== 'unsized' && <MetaItem kind="effort" data-ask-size={size} urgency={size === 'blocked' ? 'today' : undefined}>{SIZE_LABEL[size]}</MetaItem>}
          {age && <MetaItem kind="age">{age}</MetaItem>}
        </Meta>
        {controlRow}
      </> : <div className="relative order-first flex h-5 min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <AgentIcon workspace={icon} size="xs" />
        <span className="min-w-0 flex-1 truncate">{agent}</span>
        {size === 'unsized'
          ? at && <time dateTime={at} className={cn('shrink-0 tabular-nums', controls && GIVES_WAY)}>{formatCompactRelative(at)}</time>
          : <span data-ask-size={size} className={cn('shrink-0', size === 'blocked' && 'font-medium text-amber-700 dark:text-amber-400', controls && GIVES_WAY)}>{SIZE_LABEL[size]}{age && ` · ${age}`}</span>}
        {controlRow}
      </div>}
      {why && !(replying && pulls?.over) && (
        <div className={cn('flex min-w-0 items-center gap-2 text-xs text-muted-foreground', deck && 'mt-1.5')}>
          <p role={sent ? 'status' : undefined} className={cn('min-w-0 flex-1 first-letter:uppercase', deck ? 'line-clamp-2' : 'truncate')}>{why}</p>
          {asks && pulls?.over && !sent && <Button type="button" size="sm" variant="secondary" onClick={onceClicked(onSettle)} className="relative z-10">Done</Button>}
        </div>
      )}
      {replying && (
        <div className="relative z-10 mt-1.5 flex flex-col gap-2">
          {pending ? <Waiting chatId={chatId} sentFrom={sentFrom} onAnswered={onSent} /> : <>
            {asks && !!pulls?.pulls.length && <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1"><Pulls pulls={pulls.pulls} /></div>}
            {data && <Answers card={data} asked={asks && !!line} merged={!!pulls?.over} disabled={reply.isPending} onSend={(text) => void send(text).catch(() => {})} />}
            <ReplyBox key={chatId} chatId={chatId} name={title} pending={reply.isPending} onSend={send} onCancel={() => onReplying(false)} />
          </>}
        </div>
      )}
    </Card>
  );
}

/** How long an ask has waited, once it's been a day. Until then its size says enough. */
function waitedDays(at: string | null): string | null {
  return at && Date.now() - Date.parse(at) >= 24 * 60 * 60_000 ? formatCompactRelative(at) : null;
}

/** "#12 and #14 merged", once everything an ask named is in or closed. */
function inWords(pulls: AskPulls['pulls']): string {
  const names = (state: 'MERGED' | 'CLOSED') => {
    const numbers = pulls.filter((pull) => pull.state === state).map((pull) => `#${pull.number}`);
    return numbers.length ? `${new Intl.ListFormat('en').format(numbers)} ${state.toLowerCase()}` : null;
  };
  return [names('MERGED'), names('CLOSED')].filter(Boolean).join(', ');
}

/** What the agent is stopped on, answered right here with the chat's own card, one question after another. */
function Waiting({ chatId, sentFrom, onAnswered }: { chatId: string; sentFrom: SentFrom; onAnswered: () => void }) {
  const qc = useQueryClient();
  const { data } = usePendingInput(chatId);
  const latest = useRef(onAnswered);
  useEffect(() => { latest.current = onAnswered; });
  const place = useMemo<AnswerPlace>(() => ({
    sentFrom,
    onAnswered: (id) => { if (!stillWaiting(qc, id)) latest.current(); },
  }), [qc, sentFrom]);
  return data?.length ? <AnswerPlaceProvider value={place}><PendingInputArea sessionId={chatId} flush /></AnswerPlaceProvider> : null;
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
function ReplyBox({ chatId, name, pending, onSend, onCancel }: { chatId: string; name: string; pending: boolean; onSend: (text: string) => Promise<void>; onCancel: () => void }) {
  const [text, setText] = useCardDraft(chatId);
  const touchFirst = useTouchFirst();
  const ready = !!text.trim() && !pending;
  const submit = () => {
    if (!ready) return;
    // Cleared once the Home has it, so a send that fails keeps the words.
    onSend(text.trim()).then(() => setText(''), () => {});
  };
  return (
    <div className="flex min-w-0 items-end gap-1">
      <TextArea aria-label={`Reply to ${name}`} placeholder="Reply" rows={1} autoSize maxRows={6} size="sm" value={text} readOnly={pending} autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
          if (!matchesSendKey(e.nativeEvent, touchFirst)) return;
          e.preventDefault();
          submit();
        }}
        className="min-w-0 flex-1" />
      {text.trim() || pending
        ? <IconButton type="button" size="sm" variant="primary" label="Send reply" disabled={!ready} onClick={submit}>{pending ? <Loader2 className="animate-spin" /> : <ArrowUp />}</IconButton>
        : <IconButton type="button" size="sm" label="Cancel" shortcut="Esc" onClick={onCancel}><X /></IconButton>}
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

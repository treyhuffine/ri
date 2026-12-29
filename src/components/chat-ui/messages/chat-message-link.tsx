'use client';

import { HomeLink } from '@/components/home/home-link';
import { ArrowDownLeft, ArrowUpRight, MessageSquare } from 'lucide-react';
import { useOptionalWorkNavigation } from '@/contexts/work-context';
import { useSession } from '@/hooks/use-execution';
import { useWorkspace } from '@/hooks/use-workspaces';
import { useCoordinatorName } from '@/hooks/use-user-state';
import { executionView, viewHref } from '@/lib/client/active-view';
import { apiErrorStatus } from '@/lib/api/error-status';
import { Tip } from '@/components/ui/tip';
import { chatTitle } from '@/lib/sessions/chat-title';
import { cn } from '@/lib/utils';

/** A visible conversation relationship, with native link behavior and dashboard navigation. */
export function ChatMessageLink({ sessionId, eventId, label, title: givenTitle, direction, preview, header = false, compact = false }: {
  sessionId: string;
  eventId?: string;
  label: string;
  /** What to call the linked chat, when its own name wouldn't say what it is here. */
  title?: string;
  direction: 'incoming' | 'outgoing';
  preview?: string;
  header?: boolean;
  compact?: boolean;
}) {
  const navigation = useOptionalWorkNavigation();
  const { data: session, error } = useSession(sessionId);
  const { data: agent } = useWorkspace(session?.workspaceId ?? null);
  const coordinatorName = useCoordinatorName();
  const unavailable = apiErrorStatus(error) === 404;
  const title = givenTitle ?? (unavailable ? 'Deleted chat'
    : session?.type === 'coordinator' ? session.label ?? agent?.name ?? (session.workspaceId ? 'Agent main chat' : coordinatorName)
    : (session ? chatTitle(session, { own: true, untitled: 'Untitled chat' }).text : error ? 'Chat temporarily unavailable' : 'Loading chat…'));
  const context = session?.type === 'coordinator' ? (session.workspaceId ? 'Agent main chat' : session.createdByRunId ? 'Scheduled run' : 'Main chat') : agent?.name ? `${agent.name} agent` : null;
  const view = executionView(sessionId, eventId, true);
  const className = cn(
    'group/chat-link flex min-w-0 text-left transition-colors',
    compact ? 'max-w-full items-center gap-1 text-[11px] @max-[420px]/composer:grid @max-[420px]/composer:grid-cols-[minmax(0,1fr)_auto] @max-[420px]/composer:gap-y-0' : 'items-start gap-2.5 px-3 py-2.5',
    !compact && (header ? 'rounded-t-xl' : 'rounded-lg border border-border bg-muted/15'),
    !unavailable && 'cursor-pointer hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
  );
  const content = compact ? <><span className="shrink-0 text-muted-foreground @max-[420px]/composer:col-span-2">{label}</span><span className="min-w-0 truncate underline underline-offset-2">{title}</span>{!unavailable && <ArrowUpRight size={12} className="shrink-0" aria-hidden />}</> : <>
    <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground" aria-hidden>
      {direction === 'incoming' ? <ArrowDownLeft size={15} /> : <MessageSquare size={14} />}
    </span>
    <span className="min-w-0 flex-1">
      <span className="flex min-w-0 items-center gap-1.5 text-[11px] leading-4 text-muted-foreground">
        <span className="shrink-0">{label}</span>
        {context && <><span aria-hidden>·</span><span className="truncate">{context}</span></>}
      </span>
      <span className={cn('mt-0.5 block break-words text-[12.5px] font-medium leading-5 text-foreground', !unavailable && 'underline decoration-foreground/25 underline-offset-3 group-hover/chat-link:decoration-foreground/70')}>
        {title}
      </span>
      {preview && <span className="mt-1 line-clamp-2 break-words text-[12px] leading-5 text-muted-foreground">{preview}</span>}
    </span>
    {!unavailable && <ArrowUpRight size={15} className="mt-3 shrink-0 text-muted-foreground group-hover/chat-link:text-foreground" aria-hidden />}
  </>;
  if (unavailable) return <div className={className}>{content}</div>;
  return <Tip label="Open the linked chat">
    <HomeLink href={viewHref(view)} prefetch={false} className={className} aria-label={`${label} ${title}${context ? ` in ${context}` : ''}. Open chat`}
      onClick={event => {
        if (!navigation?.openLinkedChat || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        navigation.openLinkedChat(sessionId, eventId);
      }}>{content}</HomeLink>
  </Tip>;
}

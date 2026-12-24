'use client';

import { useState } from 'react';
import { NativeSelect } from '@/components/system/native-select';
import { cn } from '@/lib/utils';

import { Button } from '@/components/system/button';
import { useChatCapabilities } from '@/components/chat-ui/chat-capabilities';
import { Pause, Play, MessagesSquare, ChevronDown } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { Sheet, SheetContent, SheetTitle } from '@/components/system/sheet';
import { StatusShelfPill } from '@/components/chat-ui/mobile-status-shelf';
import { useCoordinationState, useCoordinationHold, useCoordinationPolicy, useCoordinationDecision } from '@/hooks/use-coordination';
import { Tip } from '@/components/ui/tip';
import { ChatMessageLink } from '@/components/chat-ui/messages/chat-message-link';
import { useQuery } from '@tanstack/react-query';
import { trpcClient } from '@/lib/trpc/client';
import type { RouterOutputs } from '@/lib/trpc/router';
import { CoordinationApprovalCard } from './approval-card';

/** Pending approvals stay visible alongside active exchanges and incoming pause. */
export function CoordinationControls({
  sessionId,
  presentation = 'band',
}: {
  sessionId: string;
  /** Phone layout keeps approvals inline inside the box and puts active collaboration on the status pill shelf. */
  presentation?: 'band' | 'pill' | 'approvals-only';
}) {
  const enabled = useChatCapabilities().coordination !== false;
  return enabled ? <AvailableCoordinationControls sessionId={sessionId} presentation={presentation} /> : null;
}
function AvailableCoordinationControls({
  sessionId,
  presentation,
}: {
  sessionId: string;
  presentation: 'band' | 'pill' | 'approvals-only';
}) {
  const { data } = useCoordinationState(sessionId);
  const [sheetOpen, setSheetOpen] = useState(false);
  if (!data) return null;
  const active = !!data.heldAt || data.active.starting || data.active.chatIds.length > 0 || data.pending > 0;
  if (presentation === 'approvals-only') {
    return <PendingCoordinationApprovals sessionId={sessionId} approvals={data.approvals} />;
  }
  if (presentation === 'pill') {
    if (!active) return null;
    const count = data.active.chatIds.length;
    const pillLabel = data.heldAt
      ? (data.pending > 0 ? `Paused · ${data.pending} waiting` : 'Incoming paused')
      : count > 0
        ? (count === 1 ? '1 chat' : `${count} chats`)
        : data.active.starting
          ? 'Starting chat'
          : `${data.pending} waiting`;
    return (
      <>
        <StatusShelfPill
          tone={data.heldAt ? 'warning' : 'neutral'}
          onClick={() => setSheetOpen(true)}
          aria-label={`Chat collaboration: ${pillLabel}`}
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
        >
          {data.heldAt ? <Pause size={12} aria-hidden /> : <MessagesSquare size={12} aria-hidden />}
          <span>{pillLabel}</span>
        </StatusShelfPill>
        <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
          <SheetContent side="bottom" showCloseButton={false} padding="md" className="max-h-[78dvh] flex flex-col gap-3">
            <SheetTitle className="sr-only">Chat collaboration</SheetTitle>
            <div aria-hidden className="mx-auto h-1 w-9 flex-shrink-0 rounded-full bg-muted-foreground/30" />
            <div className="flex flex-shrink-0 items-center justify-between gap-2 border-b border-border pb-2.5">
              <div className="min-w-0">
                <div className="text-[15px] font-semibold text-foreground">Chat collaboration</div>
                {data.heldAt ? (
                  <p role="status" className="text-[12px] text-amber-700 dark:text-amber-400">
                    Incoming agent messages paused{data.pending > 0 ? ` · ${data.pending} waiting` : ''}
                  </p>
                ) : count > 0 ? (
                  <p className="text-[12px] text-muted-foreground">
                    Working with {count === 1 ? '1 other chat' : `${count} other chats`}
                  </p>
                ) : (
                  <p role="status" className="text-[12px] text-muted-foreground">
                    {data.active.starting ? 'Starting another chat' : 'Incoming agent messages waiting'}
                  </p>
                )}
              </div>
              <IncomingPauseButton sessionId={sessionId} />
            </div>
            {data.heldAt && data.assignmentsWaiting > 0 && (
              <p className="text-[12px] text-muted-foreground">
                {data.assignmentsWaiting} assignment{data.assignmentsWaiting === 1 ? '' : 's'} waiting
              </p>
            )}
            {count > 0 && (
              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
                {data.active.chatIds.map((id) => (
                  <ChatMessageLink key={id} sessionId={id} label="Active chat" direction="outgoing" />
                ))}
              </div>
            )}
          </SheetContent>
        </Sheet>
      </>
    );
  }
  return <>
    <PendingCoordinationApprovals sessionId={sessionId} approvals={data.approvals} />
    {active && <div data-slot="composer-band" aria-label="Chat collaboration" className="flex min-w-0 items-center justify-between gap-3">
    <div className="min-w-0 flex-1 space-y-0.5 leading-4">
    {data.heldAt ? <span role="status" className="text-amber-700 dark:text-amber-400">Incoming agent messages paused{data.pending > 0 ? ` · ${data.pending} waiting` : ''}</span>
      : data.active.chatIds.length === 1 ? <ChatMessageLink sessionId={data.active.chatIds[0]} label="Working with" direction="outgoing" compact />
      : data.active.chatIds.length > 1 ? <Popover><PopoverTrigger asChild><Button
        type="button"
        variant="link"
        size="xs"
        className="inline-flex items-center gap-1"
      ><MessagesSquare size={12} />Working with {data.active.chatIds.length} chats<ChevronDown size={11} /></Button></PopoverTrigger><PopoverContent align="start" className="max-h-72 w-80 space-y-2 overflow-y-auto">{data.active.chatIds.map(id => <ChatMessageLink key={id} sessionId={id} label="Active chat" direction="outgoing" />)}</PopoverContent></Popover>
      : <span role="status">{data.active.starting ? 'Starting another chat' : 'Incoming agent messages waiting'}</span>}
    {data.heldAt && data.assignmentsWaiting > 0 && <p>{data.assignmentsWaiting} assignment{data.assignmentsWaiting === 1 ? '' : 's'} waiting</p>}
    </div>
    <IncomingPauseButton sessionId={sessionId} />
  </div>}
  </>;
}

/** Reads pending deliveries, independently of the loaded transcript page. */
function PendingCoordinationApprovals({ sessionId, approvals }: {
  sessionId: string;
  approvals: RouterOutputs['coordination']['state']['approvals'];
}) {
  const decide = useCoordinationDecision(sessionId);
  if (approvals.length === 0) return null;
  return <section aria-label="Pending coordination approvals" className="max-h-64 space-y-2 overflow-y-auto border-b border-border/60 bg-amber-500/5 p-3">
    <p className="text-xs font-medium">{approvals.length === 1 ? 'A send needs your approval' : `${approvals.length} sends need your approval`}</p>
    {approvals.map(delivery => <CoordinationApprovalCard key={delivery.id} compact delivery={delivery} destinationName={delivery.destinationName} launchOptions={delivery.launchOptions ?? undefined} busy={decide.isPending} onDecide={decision => decide.mutate({ deliveryId: delivery.id, decision })} />)}
  </section>;
}

function IncomingPauseButton({ sessionId }: { sessionId: string }) {
  const { data } = useCoordinationState(sessionId);
  const hold = useCoordinationHold(sessionId);
  if (!data) return null;
  return <Tip label="Queues incoming agent messages in this chat. Your messages still run, and work already running continues."><Button
    type="button"
    aria-pressed={!!data.heldAt}
    disabled={hold.isPending}
    onClick={() => hold.mutate(!data.heldAt)}
    variant="ghost"
    size="xs"
    className="inline-flex shrink-0 items-center gap-1"
  >
    {data.heldAt ? <Play size={12} /> : <Pause size={12} />}{data.heldAt ? 'Resume' : 'Pause incoming'}
  </Button></Tip>;
}

/** What each policy scope is called on screen. Code says execution, people say workstream. */
const COORDINATION_SCOPE_NOUNS: Record<string, string> = { agent: 'agent', execution: 'workstream', chat: 'chat' };

/** Standing preferences live in the chat menu, away from everyday input. */
export function CoordinationSettings({ sessionId }: { sessionId: string }) {
  const enabled = useChatCapabilities().coordination !== false;
  return enabled ? <AvailableCoordinationSettings sessionId={sessionId} /> : null;
}
function AvailableCoordinationSettings({ sessionId }: { sessionId: string }) {
  const { data } = useCoordinationState(sessionId);
  const policy = useCoordinationPolicy();
  if (!data) return null;
  return <div className="space-y-3 text-xs">
    <p className="font-medium">Messages to other chats</p>
    {data.unrestricted ? <p className="text-muted-foreground">Manager chats are unrestricted. This chat can message other chats and start new ones without coordination approval. Other chats still follow their saved preferences.</p> : <>
    <p className="text-muted-foreground">{data.policy === 'allow' ? 'Allow automatically' : 'Ask first'}{data.source === 'default' ? ' by default' : `, from ${data.source === 'global' ? 'your default' : `this ${COORDINATION_SCOPE_NOUNS[data.source] ?? data.source}`}`}.</p>
    {data.levels.map(level => {
      if (level.source === 'global') return null;
      const id = data.scopes[level.source];
      if (!id) return null;
      return <NativeSelect
        aria-label={`Coordination for this ${COORDINATION_SCOPE_NOUNS[level.source] ?? level.source}`}
        controlClassName={cn('min-w-0 max-w-40', 'w-auto')}
        value={level.value ?? ''}
        disabled={policy.isPending}
        onChange={(event) =>
          policy.mutate({
            scope: level.source,
            id,
            policy:
              event.target.value === 'ask'
                ? 'ask'
                : event.target.value === 'allow'
                  ? 'allow'
                  : null,
          })
        }
        label={
          <>
            {level.source === 'chat'
              ? 'This chat'
              : level.source === 'execution'
                ? 'All chats in this workstream'
                : 'This agent'}
          </>
        }
        orientation="horizontal"
        className="min-w-0 w-auto"
        key={level.source}
      >
        <option value="">Inherit</option>
        <option value="ask">Ask first</option>
        <option value="allow">Allow automatically</option>
      </NativeSelect>;
    })}
    <p className="text-muted-foreground">Applies to new sends. Approved messages keep their authorization.</p>
    </>}
    <PendingCoordinationApprovals sessionId={sessionId} approvals={data.approvals} />
    <div className="border-t pt-2"><IncomingPauseButton sessionId={sessionId} /><p className="mt-1 text-muted-foreground">Pause queues incoming agent messages in this chat. Your messages still run. Work already running continues.</p></div>
  </div>;
}

export function DefaultCoordinationSetting() {
  const { data } = useQuery({ queryKey: ['coordination', 'defaults'], queryFn: () => trpcClient.coordination.defaults.query() });
  const mutation = useCoordinationPolicy();
  return <div className="space-y-2"><NativeSelect
    aria-label="Default coordination"
    controlClassName="w-auto"
    value={data?.global ?? 'ask'}
    disabled={mutation.isPending}
    onChange={(event) =>
      mutation.mutate({
        scope: 'global',
        id: '1',
        policy: event.target.value === 'allow' ? 'allow' : 'ask',
      })
    }
    label={<>Default coordination</>}
    orientation="horizontal"
    className="w-auto"
  >
    <option value="ask">Ask first</option>
    <option value="allow">Allow automatically</option>
  </NativeSelect><p className="text-xs text-muted-foreground">Agent, workstream and chat overrides take precedence. Agent main chats and Ri&apos;s main chat are unrestricted. Already approved sends keep their authorization.</p></div>;
}

export function IncomingDeliveryStatus({sessionId,deliveryId}:{sessionId:string;deliveryId:string}) {
  const {data}=useCoordinationState(sessionId);
  const status=data?.incoming?.[deliveryId];
  if(!status) return null;
  return <p role="status" className="px-3 pb-2 text-[11px] text-muted-foreground">{status==='delivered' ? data?.heldAt ? 'Waiting for you to resume incoming messages' : 'Queued for an eligible turn' : status==='failed' ? 'Could not supply this message to an agent turn' : 'Cancelled before acceptance'}</p>;
}

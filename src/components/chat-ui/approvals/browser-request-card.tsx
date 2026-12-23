'use client';

import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Check, KeyRound } from 'lucide-react';
import { toast } from 'sonner';
import { BrowserView } from '@/components/browser/browser-view';
import { showBrowser } from '@/components/browser/show-browser';
import { useMySignIn } from '@/components/browser/use-my-sign-in';
import { requestWorkbenchView, takeWorkbenchView } from '@/components/executions/workbench/view-request';
import { Button } from '@/components/system/button';
import { Card } from '@/components/system/card';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/system/sheet';
import { useSession, useSessionEvents } from '@/hooks/use-execution';
import { apiErrorText } from '@/lib/api/client';
import type { ChatEventRecord } from '@/lib/api/dto/records';
import { BROWSER_HANDED_BACK_EVENT, BROWSER_REQUEST_EVENT, browserHandedBackView, browserRequestView } from '@/lib/browser/request-events';
import { trpc } from '@/lib/trpc/client';
import { cn } from '@/lib/utils';

/** How a request ended: they handed the browser back, or they wrote to the agent instead, or it asked again. Null while it's open. */
export function browserRequestEnd(events: ChatEventRecord[] | undefined, eventId: string): 'done' | 'idle' | 'lent' | 'moved-on' | null {
  const at = (events ?? []).findIndex(event => event.id === eventId);
  if (at < 0) return null;
  let movedOn = false;
  for (const event of events!.slice(at + 1)) {
    if (event.source === 'system' && event.content === BROWSER_HANDED_BACK_EVENT) {
      const { requestId, how } = browserHandedBackView(event.raw);
      if (requestId === eventId) return how;
    }
    const askedAgain = event.source === 'system' && event.content === BROWSER_REQUEST_EVENT
      && browserRequestView(event.raw)?.profile === browserRequestView(events![at].raw)?.profile;
    if (event.source === 'user' || askedAgain) movedOn = true;
  }
  return movedOn ? 'moved-on' : null;
}

const ENDS = { done: 'You handed it back', lent: 'You let it use your sign-in', idle: 'Handed back after a few minutes', 'moved-on': 'No longer waiting' } as const;

/**
 * An agent needs the person in its browser, usually to sign in. Opening it
 * shows the page beside the chat where there's room for tools, or over it.
 */
export function BrowserRequestCard({ event, sessionId }: { event: ChatEventRecord; sessionId?: string }) {
  const view = browserRequestView(event.raw);
  const { data: events } = useSessionEvents(sessionId ?? null);
  const { data: session } = useSession(sessionId ?? null);
  const end = useMemo(() => browserRequestEnd(events, event.id), [events, event.id]);
  const [over, setOver] = useState(false);
  const ask = useMutation(trpc.browserView.openRequest.mutationOptions());
  const mine = useMySignIn(view?.site && !end ? event.id : null, 'md');
  if (!view) return null;

  const show = () => {
    // Whichever view has tools here opens its Browser right away. One that doesn't leaves the ask behind.
    const beside = session?.workspaceId ?? null;
    const places = session ? [session.id, beside ? `agent:${beside}` : 'home'] : [];
    if (session) showBrowser(beside, view.profile);
    const taken = places.some(place => { requestWorkbenchView(place, 'browser'); return !takeWorkbenchView(place); });
    if (!taken) setOver(true);
  };
  const open = () => {
    if (end) return show();
    ask.mutate({ eventId: event.id }, { onSuccess: show, onError: error => { toast.error(apiErrorText(error)); } });
  };
  return (
    <>
      <Card padding="sm" dimmed={!!end} className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
        <span className="shrink-0 text-muted-foreground">{end === 'done' || end === 'lent' ? <Check size={16} aria-hidden /> : <KeyRound size={16} aria-hidden />}</span>
        <div className={cn('flex-1', mine ? 'min-w-56' : 'min-w-36')}>
          <p className="text-sm font-medium text-balance">{view.reason}</p>
          <p className="text-xs text-pretty break-words text-muted-foreground">{end ? ENDS[end] : view.site ? `On ${view.site}. Hand it back when you're done.` : 'Hand the browser back when you\'re done.'}</p>
        </div>
        {/* On a row of their own where both don't fit beside the words. */}
        <div className="ml-auto flex min-w-0 flex-wrap justify-end gap-2">
          {mine}
          <Button variant={end ? 'ghost' : mine ? 'secondary' : 'primary'} size="md" disabled={ask.isPending} onClick={open}>Open browser</Button>
        </div>
      </Card>
      <Sheet open={over} onOpenChange={setOver}>
        <SheetContent side="bottom" safeArea aria-describedby={undefined} onOpenAutoFocus={event => event.preventDefault()}>
          <SheetHeader divider><SheetTitle>Browser</SheetTitle></SheetHeader>
          <div className="h-[80dvh]"><BrowserView profile={view.profile} /></div>
        </SheetContent>
      </Sheet>
    </>
  );
}

/** Where someone who had taken over gave it back. A request's own card says so itself. */
export function BrowserHandedBack({ raw }: { raw: unknown }) {
  const { requestId, how } = browserHandedBackView(raw);
  if (requestId) return null;
  return <p className="text-center text-[11px] text-muted-foreground">{how === 'done' ? 'You handed the browser back' : 'The browser went back to the agent after a few minutes'}</p>;
}

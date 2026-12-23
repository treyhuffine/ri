'use client';

import { Bot, Hand, KeyRound, Loader2, RotateCw, WifiOff, X } from 'lucide-react';
import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import type { BrowserViewCommand, BrowserViewState } from '@/lib/browser/viewer-contract';
import { needsYou } from '@/lib/browser/request-events';
import { cn } from '@/lib/utils';
import { useMySignIn } from './use-my-sign-in';

/**
 * The one thing worth saying over the page, or nothing. Who has it and what
 * to do about it, and only when it isn't simply the person's.
 */
export function BrowserNotice({ state, lost, nudge, run }: {
  state: BrowserViewState | null;
  /** The connection dropped and the picture is old. */
  lost: boolean;
  /** Changes each time they click a page an agent has. */
  nudge: number;
  run: (command: BrowserViewCommand) => void;
}) {
  const mine = useMySignIn(!lost && state?.control.state === 'asked' ? state.control.requestId : null);
  if (lost) return <Notice icon={<WifiOff size={14} />}>Reconnecting to the browser</Notice>;
  if (!state) return null;
  const { control } = state;
  const name = control.name ?? 'An agent';
  switch (control.state) {
    case 'agent':
      return <Notice key={`agent-${nudge}`} nudge={nudge > 0} icon={<Bot size={15} />} action={<Button onClick={() => run({ kind: 'take-over' })}>Take over</Button>}><Who name={name} /> is using this page</Notice>;
    case 'asked':
      return (
        <Notice icon={<KeyRound size={14} />} roomy={!!mine} action={<>
          {mine}
          <span className="flex items-center gap-0.5">
            <Button variant={mine ? 'secondary' : 'primary'} onClick={() => run({ kind: 'take-over' })}>Take over</Button>
            <IconButton label="Not now" onClick={() => run({ kind: 'dismiss-request', request: control.requestId! })}><X /></IconButton>
          </span>
        </>}><Who name={name} /> {needsYou(control.reason ?? 'Take a look')}</Notice>
      );
    case 'taking':
      return <Notice icon={<Loader2 size={14} className="animate-spin motion-reduce:animate-none" />}>Taking over once {name} finishes this step</Notice>;
    case 'person':
      return (
        <Notice icon={<Hand size={14} />} action={<Button variant={control.waiting ? 'primary' : 'secondary'} onClick={() => run({ kind: 'hand-back', request: control.requestId })}>Hand back</Button>}>
          {control.waiting ? <>{control.reason ?? 'You have this page'}. <span className="text-muted-foreground">{name} is waiting</span></> : 'You have this page'}
        </Notice>
      );
  }
  if (state.page === 'busy' && !state.dialog) {
    return <Notice icon={<RotateCw size={14} />} action={<Button onClick={() => run({ kind: 'reload' })}>Reload</Button>}>This page isn&apos;t responding</Notice>;
  }
  return null;
}

const Who = ({ name }: { name: string }) => <span className="font-medium">{name}</span>;

function Notice({ icon, children, action, nudge, roomy }: {
  icon: React.ReactNode; children: React.ReactNode; action?: React.ReactNode; nudge?: boolean;
  /** Its buttons are too much for one line in a narrow panel, so they get their own there. */
  roomy?: boolean;
}) {
  return (
    <div role="status" className={cn('ri-browser-notice', nudge && 'ri-browser-notice--nudge', roomy && 'ri-browser-notice--roomy')}>
      <span className="flex shrink-0 items-center text-muted-foreground">{icon}</span>
      <span className={cn('line-clamp-2 min-w-0', !action && 'mr-2')}>{children}</span>
      {action && <span className="ri-browser-notice__action">{action}</span>}
    </div>
  );
}

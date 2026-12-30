'use client';

import { Bot, Hand, KeyRound, Loader2, RotateCw, WifiOff, X } from 'lucide-react';
import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import type { BrowserViewCommand, BrowserViewState } from '@/lib/browser/viewer-contract';
import { needsYou } from '@/lib/browser/request-events';
import { cn } from '@/lib/utils';

/**
 * The one thing worth saying over the page, or nothing. Who has it and what
 * to do about it, and only when it isn't simply the person's.
 */
export function BrowserNotice({ state, lost, nudge, passkey, run }: {
  state: BrowserViewState | null;
  /** The connection dropped and the picture is old. */
  lost: boolean;
  /** Changes each time they click a page an agent has. */
  nudge: number;
  /** The page asked for a passkey. Null once they've closed the note. */
  passkey: { onImport: (() => void) | null; onClose: () => void } | null;
  run: (command: BrowserViewCommand) => void;
}) {
  if (lost) return <Notice icon={<WifiOff size={14} />}>Reconnecting to the browser</Notice>;
  if (!state) return null;
  const { control } = state;
  const name = control.name ?? 'An agent';
  const importing = passkey?.onImport && <Button onClick={passkey.onImport}>Import</Button>;
  const noPasskeys = <>Passkeys don&apos;t work here yet. Sign in another way{importing && <span className="ri-browser-notice__more">, or import your sign-in from another browser</span>}.</>;
  switch (control.state) {
    case 'agent':
      return <Notice key={`agent-${nudge}`} nudge={nudge > 0} icon={<Bot size={15} />} action={<Button onClick={() => run({ kind: 'take-over' })}>Take over</Button>}><Who name={name} /> is using this page</Notice>;
    case 'asked':
      return (
        <Notice icon={<KeyRound size={14} />} action={<>
          <Button variant="primary" onClick={() => run({ kind: 'take-over' })}>Take over</Button>
          <IconButton label="Not now" onClick={() => run({ kind: 'dismiss-request', request: control.requestId! })}><X /></IconButton>
        </>}><Who name={name} /> {needsYou(control.reason ?? 'Take a look')}</Notice>
      );
    case 'taking':
      return <Notice icon={<Loader2 size={14} className="animate-spin motion-reduce:animate-none" />}>Taking over once {name} finishes this step</Notice>;
    case 'person': {
      const handBack = <Button variant={control.waiting ? 'primary' : 'secondary'} onClick={() => run({ kind: 'hand-back', tabId: state.activeTabId!, request: control.requestId })}>Hand back</Button>;
      if (passkey) return <Notice icon={<KeyRound size={14} />} action={<>{importing}{handBack}</>}>{noPasskeys}</Notice>;
      return (
        <Notice icon={<Hand size={14} />} action={handBack}>
          {control.waiting ? <>{control.reason ?? 'You have this page'}. <span className="text-muted-foreground">{name} is waiting</span></> : 'You have this page'}
        </Notice>
      );
    }
  }
  if (state.page === 'busy' && !state.dialog) {
    return <Notice icon={<RotateCw size={14} />} action={<Button onClick={() => run({ kind: 'reload' })}>Reload</Button>}>This page isn&apos;t responding</Notice>;
  }
  if (passkey) {
    return (
      <Notice icon={<KeyRound size={14} />} action={<>
        {importing}
        <IconButton label="Close" onClick={passkey.onClose}><X /></IconButton>
      </>}>{noPasskeys}</Notice>
    );
  }
  return null;
}

const Who = ({ name }: { name: string }) => <span className="font-medium">{name}</span>;

export function Notice({ icon, children, action, nudge }: {
  icon: React.ReactNode; children: React.ReactNode; action?: React.ReactNode; nudge?: boolean }) {
  return (
    <div role="status" className={cn('ri-browser-notice', nudge && 'ri-browser-notice--nudge')}>
      <span className="flex shrink-0 items-center text-muted-foreground">{icon}</span>
      <span className={cn('line-clamp-2 min-w-0', !action && 'mr-2')}>{children}</span>
      {action && <span className="ri-browser-notice__action">{action}</span>}
    </div>
  );
}

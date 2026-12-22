'use client';

import { ArrowRight } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/system/dialog';
import { ChoiceRow } from '@/components/system/choice-row';
import { HARNESS_IDS } from '@/lib/harness/registry';
import { findProvider, type ProviderId } from '@/lib/harness/options';
import { HarnessIcon, ConnectionBadge } from '@/components/settings/harness-connection-ui';
import { useSettingsLink } from '@/components/settings/settings-destination';
import { useHarnessConnection } from '@/hooks/use-harness-connection';
import { useHostInfo } from '@/hooks/use-host-info';
import type { ReactNode } from 'react';

/** Provider setup has one owner. This entry opens its exact sign-in controls. */
export function ModelProviderSetup({ open, onOpenChange, onChoose }: {
  open: boolean; onOpenChange: (open: boolean) => void; onChoose: () => void;
}) {
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-w-xl" aria-describedby="provider-setup-description">
      <DialogHeader><DialogTitle>Add provider</DialogTitle>
        <DialogDescription id="provider-setup-description">Use another account or subscription for your chats.</DialogDescription>
      </DialogHeader>
      <ProviderChoices onChoose={() => { onOpenChange(false); onChoose(); }} />
    </DialogContent>
  </Dialog>;
}
function ProviderChoices({ onChoose }: { onChoose: () => void }) {
  const host = useHostInfo();
  return <div className="space-y-3">
    <p className="text-xs text-muted-foreground">Connect on {host.data?.hostname ?? 'the computer running Ri'}. Your phone uses that same connection.</p>
    <div className="grid gap-2 sm:grid-cols-2">{HARNESS_IDS.map(harness => <ProviderChoice key={harness} harness={harness} onChoose={onChoose} />)}</div>
  </div>;
}
function ProviderChoice({ harness, onChoose }: { harness: ProviderId; onChoose: () => void }) {
  const destination = useSettingsLink('models', { anchor: harness });
  const { connection } = useHarnessConnection(harness);
  return <ModelProviderChoice harness={harness} disabled={!destination} onChoose={() => { onChoose(); destination?.(); }}
    status={<ConnectionBadge harness={harness} />} action={connection.connected ? 'Manage connection' : connection.status === 'not_installed' ? 'Install and sign in' : 'Connect account'} />;
}

export function ModelProviderChoice({ harness, onChoose, disabled, status, action }: {
  harness: ProviderId; onChoose: () => void; disabled?: boolean; status: ReactNode; action: string;
}) {
  const provider = findProvider(harness)!;
  return <ChoiceRow type="button" density="comfortable" disabled={disabled} onClick={onChoose} className="min-h-24 justify-start gap-3 text-left">
    <HarnessIcon id={harness} size={22} />
    <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{provider.name}</span>{status}<span className="mt-1 block text-xs text-muted-foreground">{action}</span></span>
    <ArrowRight size={15} className="shrink-0 text-muted-foreground" />
  </ChoiceRow>;
}

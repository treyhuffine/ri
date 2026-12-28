'use client';

/**
 * "Same computer as…" (docs/multi-device-spec.md, item 2). An entry nothing
 * signs in with any more can still hold agents and chats: an import of a
 * computer's earlier Ri, or a pairing that gave the computer a new entry.
 * When it's the same computer as one that runs agents, they move there and
 * the old entry leaves the list. What was still waiting for the old entry is
 * cancelled, never sent. What it was sent and never confirmed may have run,
 * so that's said apart. Both are said before anything happens.
 */

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/system/button';
import { ChoiceRow } from '@/components/system/choice-row';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/system/dialog';
import { apiErrorText } from '@/lib/api/client';
import { devicesApi, type DeviceView } from '@/lib/api/devices';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "14 agents and 213 chats, 10 of them open": what an entry holds, for a sentence. */
export function holdingsPhrase(holdings: DeviceView['holdings']): string {
  const parts = [];
  if (holdings.agents) parts.push(plural(holdings.agents, 'agent'));
  if (holdings.chats) parts.push(`${plural(holdings.chats, 'chat')}${holdings.openChats ? `, ${holdings.openChats} of them open` : ''}`);
  return parts.join(' and ');
}

/** What was sent and never confirmed may have run: never called cancelled, so nobody repeats it blindly. */
export function unconfirmedLine(n: number, name: string): string {
  return `${name} was sent ${plural(n, 'instruction')} it never confirmed. ${n === 1 ? 'It' : 'They'} may have run, so check before doing ${n === 1 ? 'it' : 'them'} again.`;
}

export function FoldDeviceDialog({
  device,
  targets,
  open,
  onOpenChange,
  onDone,
}: {
  device: DeviceView;
  /** Computers that run agents, other than the one running Ri. */
  targets: DeviceView[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const [into, setInto] = useState(targets[0]?.id ?? '');
  const target = targets.find((t) => t.id === into) ?? null;
  const preview = useQuery({
    enabled: open && !!into,
    queryKey: ['devices', device.id, 'fold', into],
    queryFn: () => devicesApi.foldPreview(device.id, into),
    staleTime: 0,
    retry: false,
  });
  const fold = useMutation({
    mutationFn: () => devicesApi.fold(device.id, into),
    onSuccess: (result) => {
      toast.success(`${device.name}'s agents and chats are on ${target?.name ?? 'that computer'} now`, {
        description: [
          result.cancelled ? `${plural(result.cancelled, 'old instruction')} for ${device.name} ${result.cancelled === 1 ? 'was' : 'were'} cancelled, not sent.` : null,
          result.unconfirmed ? unconfirmedLine(result.unconfirmed, device.name) : null,
        ].filter(Boolean).join(' ') || undefined,
      });
      onOpenChange(false);
      onDone();
    },
    onError: (err) => toast.error(apiErrorText(err)),
  });
  const p = preview.data;

  return (
    <Dialog open={open} onOpenChange={(next) => !fold.isPending && onOpenChange(next)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Is {device.name} the same computer as {targets.length === 1 ? targets[0]!.name : 'one of these'}?</DialogTitle>
          <DialogDescription>
            Nothing signs in as {device.name} any more, but it still holds {holdingsPhrase(device.holdings) || 'some of your work'}. If it&apos;s the same
            computer, they move there and {device.name} leaves the list.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          {targets.length > 1 && (
            <div className="space-y-1" role="radiogroup" aria-label="Which computer is it?">
              {targets.map((t) => (
                <ChoiceRow key={t.id} selected={t.id === into} type="button" role="radio" aria-checked={t.id === into} onClick={() => setInto(t.id)} className="flex w-full items-center justify-between text-left">
                  <span>{t.name}</span>
                  {t.id === into && <Check size={14} aria-hidden />}
                </ChoiceRow>
              ))}
            </div>
          )}
          {preview.isLoading && (
            <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
              <Loader2 size={14} className="animate-spin" /> Checking what moves…
            </p>
          )}
          {p && (
            <ul className="space-y-1 text-[13px] text-muted-foreground" data-fold-preview>
              {holdingsPhrase(p.holdings) && <li>Moving to {p.into.name}: {holdingsPhrase(p.holdings)}.</li>}
              {p.bothHave > 0 && <li>{plural(p.bothHave, 'agent is', 'agents are')} set up on both: {p.into.name}&apos;s folders are kept.</li>}
              {p.holdings.waiting > 0 && (
                <li>
                  {plural(p.holdings.waiting, 'instruction')} that never reached {p.from.name} {p.holdings.waiting === 1 ? 'is' : 'are'} cancelled, not sent to {p.into.name}.
                </li>
              )}
              {p.holdings.unconfirmed > 0 && <li>{unconfirmedLine(p.holdings.unconfirmed, p.from.name)}</li>}
            </ul>
          )}
          {p?.problem && <p className="text-[13px] text-destructive">{p.problem}</p>}
          {preview.error && <p className="text-[13px] text-destructive">{apiErrorText(preview.error)}</p>}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)} disabled={fold.isPending}>
            Cancel
          </Button>
          <Button type="button" variant="primary" size="sm" onClick={() => fold.mutate()} disabled={!p || !!p.problem || fold.isPending}>
            {fold.isPending ? <Loader2 size={12} className="animate-spin" /> : null}
            Move to {target?.name ?? 'it'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

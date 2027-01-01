'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FolderPlus, Loader2, X } from 'lucide-react';
import { toast } from 'sonner';
import { displayPath } from '@/components/skills/location-copy';
import { Button } from '@/components/system/button';
import { Card } from '@/components/system/card';
import { IconButton } from '@/components/system/icon-button';
import { MenuAction } from '@/components/system/menu-action';
import { StatusBadge } from '@/components/system/status-badge';
import { FolderPickerDialog } from '@/components/workspaces/folder-picker-dialog';
import { apiErrorText } from '@/lib/api/client';
import { chosenInterface, INTERFACE_ANCHOR } from '@/lib/client/interface-choice';
import { trpc, trpcClient } from '@/lib/trpc/client';
import { useSettingsStore } from './settings-store';

/** The Home sets the cookie, since a browser keeps one a page sets for only a week (Safari). Then the same page again, on the new interface. */
async function choose(id: string) {
  const answer = await fetch('/interface', { method: 'POST', body: new URLSearchParams({ use: id }), redirect: 'manual' });
  if (answer.type !== 'opaqueredirect') throw new Error('Ri couldn’t change the interface. Try again.');
  window.location.reload();
}

/** Which of Ri's interfaces this browser shows, and versions of the person's own (docs/vite-interface.md). */
export function InterfaceSetting() {
  const list = useQuery(trpc.interfaces.list.queryOptions());
  const { anchor, requestId } = useSettingsStore();
  const section = useRef<HTMLElement>(null);
  const [picking, setPicking] = useState(false);
  const [changing, setChanging] = useState(false);
  const now = chosenInterface();
  const ready = list.data !== undefined;
  useEffect(() => { if (anchor === INTERFACE_ANCHOR && ready) section.current?.scrollIntoView({ block: 'start' }); }, [anchor, requestId, ready]);
  if (!list.data) return null;
  const { trial, own } = list.data;

  const change = async (pick: () => Promise<string>) => {
    setChanging(true);
    try { await choose(await pick()); } catch (error) { toast.error(apiErrorText(error)); } finally { setChanging(false); }
  };
  const use = (id: string) => void change(async () => id);
  const add = (folder: string) => void change(async () => (await trpcClient.interfaces.add.mutate({ folder })).id);
  const remove = async (id: string) => {
    try { await trpcClient.interfaces.remove.mutate({ id }); } catch (error) { toast.error(apiErrorText(error)); }
    void list.refetch();
  };

  return (
    <section ref={section} className="scroll-mt-4 space-y-2">
      <h3 className="text-[12px] font-medium text-foreground">Interface</h3>
      <p className="text-[11px] text-muted-foreground/85">
        Ri’s screens are yours to change. Ask an agent to make your own version, then pick its folder here. The choice is for this browser or app only.
      </p>
      <Card as="ul" padding="none" className="overflow-hidden">
        <Row id="standard" now={now} onUse={use} name="Standard">Ri’s own screens.</Row>
        {trial && <Row id="vite" now={now} onUse={use} name="Trial">The same screens, built a new way.</Row>}
        {own.map(({ id, name, folder, about }) => (
          <Row key={id} id={id} now={now} onUse={use} name={name} onRemove={() => void remove(id)}>
            <span className="block truncate font-mono">{displayPath(folder)}</span>
            {about}
          </Row>
        ))}
        <li>
          <MenuAction type="button" onClick={() => setPicking(true)} disabled={changing} className="flex w-full items-center gap-2.5 text-left">
            {changing ? <Loader2 size={15} className="shrink-0 animate-spin" /> : <FolderPlus size={15} className="shrink-0" />}
            Add your own version
          </MenuAction>
        </li>
      </Card>
      <FolderPickerDialog open={picking} onOpenChange={setPicking} onChoose={add} />
    </section>
  );
}

function Row({ id, now, name, children, onUse, onRemove }: { id: string; now: string; name: string; children: ReactNode; onUse: (id: string) => void; onRemove?: () => void }) {
  return (
    <li className="flex items-center gap-2.5 border-b border-border px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-foreground">{name}</p>
        <div className="mt-0.5 text-[11px] text-muted-foreground">{children}</div>
      </div>
      {id === now
        ? <StatusBadge>In use</StatusBadge>
        : <>
          <Button variant="secondary" size="sm" aria-label={`Use ${name}`} onClick={() => onUse(id)}>Use</Button>
          {onRemove && <IconButton type="button" variant="ghost" size="sm" label={`Remove ${name}`} onClick={onRemove}><X /></IconButton>}
        </>}
    </li>
  );
}

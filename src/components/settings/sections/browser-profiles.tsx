'use client';

import { useState } from 'react';
import { Import, Pencil, Plus, Trash2, UserRound } from 'lucide-react';
import { ImportDialog } from '@/components/browser/import-dialog';
import { ProfileNameDialog } from '@/components/browser/profile-name-dialog';
import { Button } from '@/components/system/button';
import { Card } from '@/components/system/card';
import { useConfirm } from '@/components/system/confirm-dialog';
import { IconButton } from '@/components/system/icon-button';
import { useClientLocation } from '@/hooks/use-client-location';
import { useBrowserProfiles, useBrowsers } from '@/hooks/use-browser-profiles';
import { canImportInto } from '@/hooks/use-import-sign-ins';
import { HERE, hasNativeProfiles, hereOn } from '@/hooks/use-native-browser';
import { useSignInSharing } from '@/hooks/use-sign-in-sharing';
import { useWorkspaces } from '@/hooks/use-workspaces';

const list = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });

/** The person's browser profiles: which there are, who uses them, and making, naming and deleting them. */
export function BrowserProfiles() {
  const { data: browsers } = useBrowsers();
  const { data: agents = [] } = useWorkspaces({ status: 'active' });
  const { remove } = useBrowserProfiles();
  const confirm = useConfirm();
  const [naming, setNaming] = useState<{ id: string; name: string } | 'new' | null>(null);
  const [importing, setImporting] = useState<string | null>(null);
  // The app's own has the same sign-ins when Ri runs on this computer or shares them with it, and there it can ask as Ri.
  const { state: sharing } = useSignInSharing();
  const isOwn = (useClientLocation().kind === 'host' || sharing === 'on') && hasNativeProfiles();
  const into = (profile: string, isDefault: boolean) => (!isOwn ? profile : isDefault ? HERE : hereOn(profile));
  const on = (id: string) => agents.filter(agent => agent.browserProfileId === id).map(agent => agent.name);

  const askToDelete = async (id: string, name: string) => {
    const using = on(id);
    const sure = await confirm({
      title: `Delete ${name}?`,
      description: `Its tabs close and its sign-ins are forgotten.${using.length ? ` ${list.format(using)} will use your browser instead.` : ''}`,
      confirmLabel: 'Delete', tone: 'destructive',
    });
    if (sure) remove.mutate(id);
  };

  return (
    <Card padding="md">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">Profiles</p>
          <p className="mt-0.5 text-[11px] text-pretty text-muted-foreground/60">Each has its own tabs and sign-ins, for using more than one account. Choose an agent&apos;s profile in its Setup.</p>
        </div>
        <Button size="md" className="shrink-0" onClick={() => setNaming('new')}><Plus size={13} />New profile</Button>
      </div>
      <ul className="mt-2 divide-y divide-border">
        {browsers?.filter(({ kind }) => kind === 'default' || kind === 'profile').map(({ kind, profile, name }) => {
          const using = on(profile);
          return (
            <li key={profile} className="flex min-h-11 items-center gap-2.5 py-1.5">
              <UserRound size={14} className="shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] text-foreground">{name}</p>
                <p className="truncate text-[11px] text-muted-foreground/60">{kind === 'default' ? 'You and your agents, unless you choose another' : using.length ? `Used by ${list.format(using)}` : 'No agent uses it yet'}</p>
              </div>
              {canImportInto(into(profile, kind === 'default')) && <IconButton label={`Import sign-ins into ${name}`} tooltip="Import sign-ins" onClick={() => setImporting(into(profile, kind === 'default'))}><Import /></IconButton>}
              {kind === 'profile' && <>
                <IconButton label={`Rename ${name}`} tooltip="Rename" onClick={() => setNaming({ id: profile, name })}><Pencil /></IconButton>
                <IconButton label={`Delete ${name}`} tooltip="Delete" disabled={remove.isPending} onClick={() => void askToDelete(profile, name)}><Trash2 /></IconButton>
              </>}
            </li>
          );
        })}
      </ul>
      <ImportDialog browser={importing} open={importing !== null} onOpenChange={open => { if (!open) setImporting(null); }} />
      <ProfileNameDialog open={naming !== null} onOpenChange={open => { if (!open) setNaming(null); }} profile={naming === 'new' || naming === null ? undefined : naming} />
    </Card>
  );
}

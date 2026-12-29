'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/system/button';
import { Callout } from '@/components/system/callout';
import { ChoiceGroup, ChoiceRow } from '@/components/system/choice-row';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/system/dialog';
import { useClientLocation } from '@/hooks/use-client-location';
import { openDiskAccess, useImportSignIns, useImportSources } from '@/hooks/use-import-sign-ins';
import { profileHere } from '@/hooks/use-native-browser';
import { apiErrorText } from '@/lib/api/client';
import type { ImportSource } from '@/lib/browser/import/sources';

const EVERYWHERE = 'every-site';
const nameOf = ({ browser, profile }: ImportSource) => (profile ? `${browser}, ${profile}` : browser);

/**
 * Bring in the sign-ins of another browser on the same computer, so nobody
 * starts by signing in to everything again.
 */
export function ImportDialog({ browser, open, onOpenChange, site = null, onDone }: {
  /** The one they come into, as the Browser knows it. */
  browser: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The site they're on, which may be all they want it for. */
  site?: string | null;
  onDone?: () => void;
}) {
  const bringIn = useImportSignIns(browser);
  const start = (source: ImportSource, only: string | null) => bringIn.mutate({ source, site: only ?? undefined }, {
    onSuccess: () => {
      toast.success(only ? `You're signed in to ${only} the way you are in ${source.browser}.` : `Your sign-ins from ${source.browser} are here.`);
      onOpenChange(false);
      onDone?.();
    },
  });
  const close = () => { bringIn.reset(); onOpenChange(false); };
  return (
    <Dialog open={open} onOpenChange={next => (next ? onOpenChange(true) : close())}>
      <DialogContent size="sm">
        {open && browser && <Choices browser={browser} site={site} busy={bringIn.isPending} error={bringIn.error ? apiErrorText(bringIn.error) : null} onStart={start} onCancel={close} />}
      </DialogContent>
    </Dialog>
  );
}

function Choices({ browser, site, busy, error, onStart, onCancel }: { browser: string; site: string | null; busy: boolean; error: string | null; onStart: (source: ImportSource, only: string | null) => void; onCancel: () => void }) {
  const { data: sources, error: unknown } = useImportSources(browser);
  const [picked, setPicked] = useState<string | null>(null);
  const [reach, setReach] = useState(EVERYWHERE);
  // One in the desktop app is on this computer, and so may the Home be.
  const isHere = useClientLocation().kind === 'host' || profileHere(browser) !== undefined;
  const source = sources?.find(({ id }) => id === picked) ?? sources?.find(({ blocked }) => blocked !== 'locked');
  const settings = openDiskAccess(browser);
  const needsAccess = source?.blocked === 'disk-access';
  const readable = sources?.some(({ blocked }) => blocked !== 'locked');
  return (
    <>
      <DialogHeader>
        <DialogTitle>Import sign-ins</DialogTitle>
        <DialogDescription>{isHere ? 'Be signed in here wherever you are in another browser on this computer.' : 'Be signed in here wherever you are in another browser on the computer your Ri runs on.'}</DialogDescription>
      </DialogHeader>
      {unknown ? <Callout tone="error" padding="sm">{apiErrorText(unknown)}</Callout>
        : sources?.length === 0 ? <p className="text-sm text-muted-foreground">Ri didn&apos;t find another browser there.</p>
          : !!sources && (
            <div className="space-y-4">
              <ChoiceGroup aria-label="From" value={source?.id ?? ''} onValueChange={setPicked} disabled={busy} className="max-h-56 gap-1.5 overflow-y-auto">
                {sources.map(each => (
                  <ChoiceRow key={each.id} selection="radio" value={each.id} density="compact" selected={each.id === source?.id} disabled={each.blocked === 'locked'} title={nameOf(each)}
                    description={each.blocked === 'locked' ? 'Windows doesn\'t let other apps read its sign-ins' : undefined} />
                ))}
              </ChoiceGroup>
              {source && !needsAccess && site && (
                <ChoiceGroup aria-label="Sites" value={reach} onValueChange={setReach} disabled={busy} className="gap-1.5">
                  <ChoiceRow selection="radio" value={EVERYWHERE} density="compact" selected={reach === EVERYWHERE} title="Every site" />
                  <ChoiceRow selection="radio" value={site} density="compact" selected={reach === site} title={`Only ${site}`} />
                </ChoiceGroup>
              )}
              {needsAccess
                ? <p className="text-sm text-pretty text-muted-foreground">macOS only lets an app read Safari&apos;s sign-ins if you give it Full Disk Access. {isHere ? 'In System Settings' : 'On that Mac, in System Settings'}, choose Privacy &amp; Security, then Full Disk Access, and turn on Ri. Then {profileHere(browser) !== undefined ? 'open Ri again' : 'restart Ri'} and come back here.</p>
                : readable && <p className="text-xs text-pretty text-muted-foreground">
                  {source?.asks && <>{isHere ? 'macOS' : 'That Mac'} will say that &ldquo;security&rdquo; wants to use {source.browser} Safe Storage. That&apos;s Ri. Enter {isHere ? 'your Mac\'s' : 'its'} password{isHere ? '' : ' there'} and choose Allow. </>}
                  Sites you&apos;re already signed in to here change to that account. A few may still ask you to sign in.
                </p>}
              {error && <Callout tone="error" padding="sm">{error}</Callout>}
            </div>
          )}
      <DialogFooter>
        <Button size="md" onClick={onCancel}>{source ? 'Cancel' : 'Close'}</Button>
        {source && (needsAccess
          ? settings && <Button size="md" variant="primary" onClick={settings}>Open System Settings</Button>
          : <Button size="md" variant="primary" disabled={busy} onClick={() => onStart(source, reach === EVERYWHERE ? null : reach)}>{busy ? 'Importing…' : 'Import'}</Button>)}
      </DialogFooter>
    </>
  );
}

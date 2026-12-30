'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/system/button';
import { Callout } from '@/components/system/callout';
import { ChoiceGroup, ChoiceRow } from '@/components/system/choice-row';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/system/dialog';
import { useClientLocation } from '@/hooks/use-client-location';
import { openDiskAccess, stopImport, useImportSignIns, useImportSources } from '@/hooks/use-import-sign-ins';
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
  // Only known once they've picked that browser: which profiles it has, and that macOS keeps it from Ri.
  const [profiles, setProfiles] = useState<ImportSource[] | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const start = (source: ImportSource, only: string | null) => bringIn.mutate({ source, site: only ?? undefined }, {
    onSuccess: answer => {
      if ('choose' in answer) return setProfiles(answer.choose);
      if ('needsAccess' in answer) return setRefused(source.id);
      toast.success(only ? `You're signed in to ${only} the way you are in ${source.browser}.` : `Your sign-ins from ${source.browser} are here.`);
      close();
      onDone?.();
    },
  });
  const close = () => { bringIn.reset(); setProfiles(null); setRefused(null); onOpenChange(false); };
  const cancel = () => { if (browser && bringIn.isPending) stopImport(browser); close(); };
  return (
    <Dialog open={open} onOpenChange={next => (next ? onOpenChange(true) : cancel())}>
      <DialogContent size="sm">
        {open && browser && <Choices browser={browser} site={site} profiles={profiles} refused={refused} busy={bringIn.isPending} error={bringIn.error ? apiErrorText(bringIn.error) : null} onStart={start} onCancel={cancel} />}
      </DialogContent>
    </Dialog>
  );
}

function Choices({ browser, site, profiles, refused, busy, error, onStart, onCancel }: { browser: string; site: string | null; profiles: ImportSource[] | null; refused: string | null; busy: boolean; error: string | null; onStart: (source: ImportSource, only: string | null) => void; onCancel: () => void }) {
  const { data: browsers, error: unknown } = useImportSources(browser);
  const sources = profiles ?? browsers;
  const [picked, setPicked] = useState<string | null>(null);
  const [reach, setReach] = useState(EVERYWHERE);
  const inApp = profileHere(browser) !== undefined;
  // One in the desktop app is on this computer, and so may the Home be.
  const isHere = useClientLocation().kind === 'host' || inApp;
  const source = sources?.find(({ id }) => id === picked) ?? sources?.find(({ locked }) => !locked);
  const settings = openDiskAccess(browser);
  const needsAccess = !!source && refused === source.id;
  // Whatever they answer, only System Settings opens Safari's.
  const canRetry = source?.asks !== 'settings';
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
              {profiles && <p className="text-sm text-pretty">{profiles[0].browser} has more than one profile. Which one do you want?</p>}
              <ChoiceGroup aria-label="From" value={source?.id ?? ''} onValueChange={setPicked} disabled={busy} className="max-h-56 gap-1.5 overflow-y-auto">
                {sources.map(each => (
                  <ChoiceRow key={each.id} selection="radio" value={each.id} density="compact" selected={each.id === source?.id} disabled={each.locked} title={profiles ? each.profile ?? each.browser : nameOf(each)}
                    description={each.locked ? 'Windows doesn\'t let other apps read its sign-ins' : undefined} />
                ))}
              </ChoiceGroup>
              {source && !needsAccess && site && (
                <ChoiceGroup aria-label="Sites" value={reach} onValueChange={setReach} disabled={busy} className="gap-1.5">
                  <ChoiceRow selection="radio" value={EVERYWHERE} density="compact" selected={reach === EVERYWHERE} title="Every site" />
                  <ChoiceRow selection="radio" value={site} density="compact" selected={reach === site} title={`Only ${site}`} />
                </ChoiceGroup>
              )}
              {source && !source.locked && (needsAccess
                ? <p className="text-sm text-pretty text-muted-foreground">
                  {canRetry ? <>macOS didn&apos;t let Ri use {source.browser}&apos;s data. Try again and choose Allow. If it doesn&apos;t ask, give Ri Full Disk Access. </> : <>macOS only lets an app read {source.browser}&apos;s sign-ins if you give it Full Disk Access. </>}
                  {isHere ? 'In System Settings' : 'On that Mac, in System Settings'}, choose Privacy &amp; Security, then Full Disk Access, and turn on Ri{inApp ? '' : <> (or &ldquo;node&rdquo;, which it runs on)</>}. Then {inApp ? 'open Ri again' : 'restart Ri'} and come back here.
                </p>
                : <p className="text-xs text-pretty text-muted-foreground">
                  <WhatMacAsks source={source} isHere={isHere} inApp={inApp} />
                  Sites you&apos;re already signed in to here change to that account. A few may still ask you to sign in.
                </p>)}
              {error && <Callout tone="error" padding="sm">{error}</Callout>}
            </div>
          )}
      <DialogFooter>
        <Button size="md" onClick={onCancel}>{source ? 'Cancel' : 'Close'}</Button>
        {needsAccess && settings && <Button size="md" variant={canRetry ? undefined : 'primary'} onClick={settings}>Open System Settings</Button>}
        {source && !(needsAccess && !canRetry) && <Button size="md" variant="primary" disabled={busy} onClick={() => onStart(source, reach === EVERYWHERE ? null : reach)}>{busy ? 'Importing…' : needsAccess ? 'Try again' : 'Import'}</Button>}
      </DialogFooter>
    </>
  );
}

/** Said before it happens. A question from "security" or "node" doesn't look like it's Ri's. */
function WhatMacAsks({ source: { browser, asks }, isHere, inApp }: { source: ImportSource; isHere: boolean; inApp: boolean }) {
  if (!asks) return null;
  if (asks === 'settings') return <>{browser}&apos;s sign-ins need Full Disk Access, which you give Ri in System Settings. </>;
  const mac = isHere ? 'macOS' : 'That Mac';
  const files = <>if {inApp ? 'Ri' : <>&ldquo;node&rdquo;</>} can use {browser}&apos;s data</>;
  if (asks === 'files') return <>{mac} may ask {files}. {inApp ? '' : 'That\'s Ri. '}Choose Allow{isHere ? '' : ' there'}. </>;
  return <>{mac} may ask two things: {files}, and if &ldquo;security&rdquo; can use {browser} Safe Storage. Both are Ri. Choose Allow{isHere ? '' : ' there'} both times, with {isHere ? 'your Mac\'s' : 'its'} password for the second. </>;
}

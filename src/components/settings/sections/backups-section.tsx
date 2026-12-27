'use client';

import { useId, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Cloud, Folder, FolderOpen, Laptop, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/system/button';
import { Callout } from '@/components/system/callout';
import { ChoiceGroup, ChoiceRow } from '@/components/system/choice-row';
import { Field } from '@/components/system/field';
import { InlineAction } from '@/components/system/inline-action';
import { Select, SelectContent, SelectItem, SelectValue } from '@/components/system/select';
import { SelectField } from '@/components/system/select-field';
import { Tip } from '@/components/ui/tip';
import { DOCS_URL } from '@/constants/app';
import { apiErrorText } from '@/lib/api/client';
import { clientIsHost } from '@/lib/api/fs';
import type { PlaceSuggestion } from '@/lib/backups/places';
import type { BackupOverview, PlaceOverview } from '@/lib/backups/schedule';
import { detectClientPlatform, revealLabel } from '@/lib/client/deep-links';
import { rpcOptions } from '@/lib/trpc/request-options';
import { trpc, trpcClient } from '@/lib/trpc/client';
import { cn } from '@/lib/utils';
import {
  backupCount,
  backupSize,
  backupStatusLine,
  backupWhen,
  backupWhenTitle,
  cloudRemote,
  keepChoices,
  placeStatusLine,
  unaddedSuggestions,
  type BackupTone,
} from './backups-presentation';

const OTHER = 'other';
const CLOUD = 'cloud';
const CLOUD_GUIDE = `${DOCS_URL}/guides/cloud-backups`;
/** How long to keep looking quickly after starting a run, before its process has marked itself running. */
const STARTING_MS = 15_000;

type Started = { at: number; kind: 'backup' | 'check' };
type PlacesData = { suggestions: PlaceSuggestion[]; rclone: { installed: boolean; remotes: string[] }; problem?: string };

/**
 * A run this page started whose process hasn't marked itself running yet,
 * nor finished. A small Home can finish between two looks, so a newer
 * attempt or check also ends it.
 */
function stillStarting(started: Started | null, data: BackupOverview | undefined, now = Date.now()): boolean {
  if (!started || !data || data.running || now - started.at > STARTING_MS) return false;
  const since = started.at - 2000;
  if (started.kind === 'backup') return !(data.lastAttempt && Date.parse(data.lastAttempt.startedAt) >= since);
  return !data.places.some((p) => p.backups.some((b) => b.check && Date.parse(b.check.at) >= since));
}

const TONE_TEXT: Record<BackupTone, string> = {
  neutral: 'text-foreground',
  success: 'text-foreground',
  warning: 'text-foreground',
  danger: 'text-destructive',
};

const PLACE_TONE: Record<BackupTone, string> = {
  neutral: 'text-muted-foreground',
  success: 'text-muted-foreground',
  warning: 'text-muted-foreground',
  danger: 'text-destructive',
};

/**
 * Settings, Backups (docs/backups.md): whether backups are working, every
 * place they go (folders and cloud storage) with each one's own result and
 * backups, and how many each keeps. A folder's backups each have a check
 * that proves it would restore. The runs happen in their own process on the
 * computer running Ri, so this only reads and starts them.
 */
export function BackupsSection() {
  const client = useQueryClient();
  const [started, setStarted] = useState<Started | null>(null);
  const overviewKey = trpc.backups.overview.queryKey();
  const overview = useQuery(trpc.backups.overview.queryOptions(undefined, {
    // Quick while something runs (or was just started), so the line and the lists follow it.
    refetchInterval: (query) => (query.state.data?.running || stillStarting(started, query.state.data) ? 2000 : 30_000),
  }));
  const places = useQuery(trpc.backups.places.queryOptions(undefined, { staleTime: 60_000 }));
  const data = overview.data;
  if (!data) return <p className="text-sm text-muted-foreground">{overview.error ? apiErrorText(overview.error) : 'Checking backups…'}</p>;

  const saved = (next: BackupOverview) => client.setQueryData(overviewKey, next);
  const kicked = (kind: Started['kind']) => {
    setStarted({ at: Date.now(), kind });
    void client.invalidateQueries({ queryKey: overviewKey });
  };
  const starting = stillStarting(started, data) ? started!.kind : null;

  return (
    <div className="@container space-y-7 text-sm">
      <BackupStatus overview={data} starting={starting} onStarted={() => kicked('backup')} onSaved={saved} />
      <Places overview={data} places={places.data} starting={starting} onSaved={saved} onStarted={() => kicked('check')} />
      <KeepSetting overview={data} onSaved={saved} />
    </div>
  );
}

function BackupStatus({ overview, starting, onStarted, onSaved }: {
  overview: BackupOverview;
  starting: Started['kind'] | null;
  onStarted: () => void;
  onSaved: (next: BackupOverview) => void;
}) {
  const [busy, setBusy] = useState(false);
  const line = backupStatusLine(overview);
  const running = !!overview.running || !!starting;

  const backUpNow = async () => {
    setBusy(true);
    try {
      await trpcClient.backups.backUpNow.mutate();
      onStarted();
    } catch (error) {
      toast.error(apiErrorText(error));
    } finally {
      setBusy(false);
    }
  };
  const keepHere = async () => {
    setBusy(true);
    try {
      onSaved(await trpcClient.backups.confirmPlaces.mutate());
    } catch (error) {
      toast.error(apiErrorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <p role="status" className={cn('leading-relaxed', TONE_TEXT[line.tone])}>{starting === 'backup' ? 'Starting a backup.' : starting === 'check' ? 'Starting the check.' : line.text}</p>
      {overview.onlyThisComputer && (
        <Callout tone="warning" padding="md" className="space-y-2">
          <p>Your backups stay on this computer. If its disk dies, they go with it. Add a place below, like a cloud drive or an external drive.</p>
          {!overview.placeChosen && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void keepHere()}>Keep them on this computer</Button>
          )}
        </Callout>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" disabled={busy || running} onClick={() => void backUpNow()}>
          {overview.running?.kind === 'backup' || starting === 'backup' ? 'Backing up…' : 'Back up now'}
        </Button>
      </div>
    </div>
  );
}

/** Opens a folder place, or one backup there, in the file manager of the computer running Ri. */
function RevealButton({ placeId, name, label, compact }: { placeId: string; name?: string; label: string; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const reveal = async () => {
    setBusy(true);
    try {
      await trpcClient.backups.reveal.mutate(name ? { placeId, name } : { placeId }, rpcOptions({ headers: { 'x-ri-host': '1' } }));
    } catch (error) {
      toast.error(apiErrorText(error));
    } finally {
      setBusy(false);
    }
  };
  if (compact) {
    return (
      <Tip label={label}>
        <Button variant="ghost" size="sm" aria-label={label} disabled={busy} onClick={() => void reveal()}>
          <FolderOpen aria-hidden />
        </Button>
      </Tip>
    );
  }
  return (
    <Button variant="secondary" size="sm" disabled={busy} onClick={() => void reveal()}>
      <FolderOpen aria-hidden />
      {label}
    </Button>
  );
}

function SectionTitle({ id, title, children }: { id?: string; title: string; children?: ReactNode }) {
  return (
    <div className="space-y-1">
      <h3 id={id} className="text-sm font-medium">{title}</h3>
      {children && <p className="text-xs leading-relaxed text-muted-foreground">{children}</p>}
    </div>
  );
}

function Places({ overview, places, starting, onSaved, onStarted }: {
  overview: BackupOverview;
  places: PlacesData | undefined;
  starting: Started['kind'] | null;
  onSaved: (next: BackupOverview) => void;
  onStarted: () => void;
}) {
  const id = useId();
  const [adding, setAdding] = useState(false);
  return (
    <section className="space-y-3" aria-labelledby={`${id}-title`}>
      <SectionTitle id={`${id}-title`} title="Where backups go">
        Every backup goes to each place here. Somewhere other than this computer survives it dying: a cloud drive, another drive, a network share or cloud storage. A backup is a full copy, with your sign-ins, so choose places only you can open.
      </SectionTitle>
      <ul aria-labelledby={`${id}-title`} className="divide-y rounded-lg border">
        {overview.places.map((place) => (
          <PlaceRow key={place.id} place={place} overview={overview} starting={starting} onSaved={onSaved} onStarted={onStarted} />
        ))}
      </ul>
      {adding ? (
        <AddPlace overview={overview} places={places} onSaved={onSaved} onDone={() => setAdding(false)} />
      ) : (
        <Button variant="secondary" size="sm" onClick={() => setAdding(true)}>
          <Plus aria-hidden />
          Add a place
        </Button>
      )}
    </section>
  );
}

function PlaceIcon({ place }: { place: PlaceOverview }) {
  const Icon = place.kind === 'cloud' ? Cloud : place.isThisComputer ? Laptop : Folder;
  const label = place.kind === 'cloud' ? 'Cloud storage' : place.isThisComputer ? 'This computer' : 'Folder';
  return <Icon aria-label={label} role="img" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />;
}

function PlaceRow({ place, overview, starting, onSaved, onStarted }: {
  place: PlaceOverview;
  overview: BackupOverview;
  starting: Started['kind'] | null;
  onSaved: (next: BackupOverview) => void;
  onStarted: () => void;
}) {
  const id = useId();
  const host = clientIsHost();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const line = placeStatusLine(place);
  const only = overview.places.length === 1;
  const reveal = revealLabel(detectClientPlatform());

  const remove = async () => {
    setBusy(true);
    try {
      onSaved(await trpcClient.backups.removePlace.mutate({ id: place.id }));
      toast.success(`Backups no longer go to ${place.label}. The ones already there stay.`);
    } catch (error) {
      toast.error(apiErrorText(error));
    } finally {
      setBusy(false);
    }
  };

  const removeButton = (
    <Button variant="ghost" size="sm" disabled={busy || only} aria-label={`Remove ${place.label}`} onClick={() => void remove()}>
      Remove
    </Button>
  );

  return (
    <li className="space-y-2 px-3 py-2.5" aria-label={place.label}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-1 gap-2.5">
          <PlaceIcon place={place} />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-medium">{place.label}</p>
            <p className="text-xs text-muted-foreground">
              <span className="break-all">{place.location}</span>
              {place.isThisComputer && ", on this computer's own disk"}
            </p>
            <p className={cn('text-xs', PLACE_TONE[line.tone])}>{line.text}</p>
            <PlaceKeep place={place} overview={overview} onSaved={onSaved} />
          </div>
        </div>
        <div className="flex items-center gap-1">
          {host && place.kind === 'folder' && place.backups.length > 0 && <RevealButton placeId={place.id} label={reveal} compact />}
          {only ? <Tip label="Backups need somewhere to go. Add another place first.">{removeButton}</Tip> : removeButton}
        </div>
      </div>
      {place.backups.length > 0 && (
        <div className="space-y-2 pl-6.5">
          <InlineAction
            type="button"
            purpose="caption"
            className="flex items-center gap-1.5"
            aria-expanded={open}
            aria-controls={`${id}-backups`}
            onClick={() => setOpen((v) => !v)}
          >
            <ChevronRight aria-hidden className={cn('size-3.5 text-muted-foreground transition-transform', open && 'rotate-90')} />
            {open ? 'Hide backups' : `Show ${backupCount(place.backups.length)}`}
          </InlineAction>
          {open && <BackupList id={`${id}-backups`} place={place} overview={overview} starting={starting} onStarted={onStarted} />}
        </div>
      )}
    </li>
  );
}

/**
 * How many this place keeps: the same as the others, or its own number, for
 * a cloud plan with little room or a big drive that can hold a month.
 */
function PlaceKeep({ place, overview, onSaved }: {
  place: PlaceOverview;
  overview: BackupOverview;
  onSaved: (next: BackupOverview) => void;
}) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const SAME = 'same';
  const change = async (value: string) => {
    setBusy(true);
    try {
      onSaved(await trpcClient.backups.setPlaceKeep.mutate({ id: place.id, keep: value === SAME ? null : Number(value) }));
    } catch (error) {
      toast.error(apiErrorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center gap-2 pt-1">
      <label htmlFor={`${id}-keep`} className="text-xs text-muted-foreground">Keeps</label>
      <Select value={place.ownKeep ? String(place.keep) : SAME} onValueChange={(value) => void change(value)} disabled={busy}>
        <SelectField id={`${id}-keep`} className="w-fit" aria-label={`How many backups ${place.label} keeps`}>
          <SelectValue />
        </SelectField>
        <SelectContent>
          <SelectItem value={SAME}>{`${overview.keep}, like the others`}</SelectItem>
          {keepChoices(place.ownKeep ? place.keep : overview.keep).map((n) => <SelectItem key={n} value={String(n)}>{`${n} here`}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

function BackupList({ id, place, overview, starting, onStarted }: {
  id: string;
  place: PlaceOverview;
  overview: BackupOverview;
  starting: Started['kind'] | null;
  onStarted: () => void;
}) {
  const host = clientIsHost();
  const [busy, setBusy] = useState<string | null>(null);
  const reveal = revealLabel(detectClientPlatform());
  const check = async (name: string) => {
    setBusy(name);
    try {
      await trpcClient.backups.check.mutate({ placeId: place.id, name });
      onStarted();
    } catch (error) {
      toast.error(apiErrorText(error));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div id={id} className="space-y-1.5">
      <p className="text-xs text-muted-foreground">
        {place.kind === 'folder'
          ? 'Check reads a backup back and proves it would restore, without changing anything.'
          : 'Checking reads a whole backup back, so it works on folders. Download one to check it here.'}
      </p>
      <ul className="divide-y rounded-md border" aria-label={`Backups in ${place.label}`}>
        {place.backups.map((backup) => {
          const checking = overview.running?.kind === 'check' && overview.running.target === `${place.id}/${backup.name}`;
          return (
            <li key={backup.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{backupWhenTitle(backup.createdAt)}</p>
                <p className="text-xs text-muted-foreground">
                  {backupSize(backup.totalBytes)}
                  {backup.check && (backup.check.ok
                    ? <span className="text-foreground"> · Checked {backupWhen(backup.check.at)}, it would restore</span>
                    : <span className="text-destructive"> · Check found a problem: {backup.check.problems[0]}</span>)}
                </p>
              </div>
              {place.kind === 'folder' && (
                <div className="flex items-center gap-1">
                  {host && <RevealButton placeId={place.id} name={backup.name} label={reveal} compact />}
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!!overview.running || !!starting || busy !== null}
                    onClick={() => void check(backup.name)}
                  >
                    {checking ? 'Checking…' : 'Check'}
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function AddPlace({ overview, places, onSaved, onDone }: {
  overview: BackupOverview;
  places: PlacesData | undefined;
  onSaved: (next: BackupOverview) => void;
  onDone: () => void;
}) {
  const id = useId();
  const [choice, setChoice] = useState<string | null>(null);
  const [folder, setFolder] = useState('');
  const [remote, setRemote] = useState<string | null>(null);
  const [cloudPath, setCloudPath] = useState('');
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const offered = unaddedSuggestions(places?.suggestions, overview.places);
  const rclone = places?.rclone;
  const pickedRemote = remote ?? rclone?.remotes[0] ?? null;

  const add = async (run: () => Promise<BackupOverview>, name: string) => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await run());
      toast.success(`Backups go to ${name} too`);
      onDone();
    } catch (e) {
      setError(apiErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  const choose = (value: string) => {
    setChoice(value);
    setError(null);
    if (value === OTHER || value === CLOUD) return;
    const place = offered.find((p) => p.path === value);
    if (!place) return;
    const thisComputer = place.kind === 'this-computer';
    void add(() => trpcClient.backups.addFolder.mutate({ folder: thisComputer ? null : place.path }), thisComputer ? 'this computer' : place.label);
  };

  return (
    <div className="space-y-3 rounded-lg border p-3" role="group" aria-labelledby={`${id}-title`}>
      <div className="flex items-center justify-between gap-2">
        <h4 id={`${id}-title`} className="text-sm font-medium">Add a place</h4>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onDone}>Cancel</Button>
      </div>
      {!places && <p className="text-xs text-muted-foreground">Looking for places…</p>}
      {places?.problem && <p className="text-xs text-muted-foreground">{places.problem}</p>}
      {busy && choice !== null && <p className="text-xs text-muted-foreground" role="status">Checking the folder…</p>}
      {places && (
        <ChoiceGroup asChild name="backup-add-place" value={choice ?? ''} disabled={busy} onValueChange={choose}>
          <div role="radiogroup" aria-labelledby={`${id}-title`} className="-mx-2 space-y-0.5">
            {offered.map((place) => (
              <ChoiceRow
                key={place.path}
                selection="radio"
                density="compact"
                surface="plain"
                value={place.path}
                selected={choice === place.path}
                title={place.label}
                description={place.offComputer ? <span className="break-all">{place.path}</span> : "On this computer's own disk. It won't survive this computer dying."}
              />
            ))}
            <ChoiceRow selection="radio" density="compact" surface="plain" value={OTHER} selected={choice === OTHER} title="Another folder" description="A folder you choose, like a network share." />
            <ChoiceRow selection="radio" density="compact" surface="plain" value={CLOUD} selected={choice === CLOUD} title="Cloud storage" description="Backblaze, Cloudflare R2, Amazon S3 or another computer, through rclone." />
          </div>
        </ChoiceGroup>
      )}

      {choice === OTHER && (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            const next = folder.trim();
            if (!next) {
              setError('Give the full path to a folder.');
              return;
            }
            void add(() => trpcClient.backups.addFolder.mutate({ folder: next }), next);
          }}
        >
          <Field
            value={folder}
            onChange={(event) => {
              setFolder(event.target.value);
              setError(null);
            }}
            purpose="code"
            label="Folder"
            placeholder="/Volumes/Backup/Ri Backups"
            description="The full path to a folder on the computer running Ri. Ri makes it if its parent is there."
            error={error ?? undefined}
          />
          <Button type="submit" variant="secondary" size="sm" disabled={busy || !folder.trim()}>Add</Button>
        </form>
      )}

      {choice === CLOUD && rclone && !rclone.installed && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          Cloud storage goes through rclone, a free tool that isn&apos;t on this computer yet.{' '}
          <a href={CLOUD_GUIDE} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-2">Send backups to cloud storage</a> walks through it step by step, or ask your agent to set it up.
        </p>
      )}
      {choice === CLOUD && rclone?.installed && rclone.remotes.length === 0 && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          rclone is here but has no storage set up yet.{' '}
          <a href={CLOUD_GUIDE} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-2">Send backups to cloud storage</a> shows how, or ask your agent to set it up.
        </p>
      )}
      {choice === CLOUD && rclone?.installed && pickedRemote && (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            const target = cloudRemote(pickedRemote, cloudPath);
            void add(() => trpcClient.backups.addCloud.mutate({ remote: target, ...(label.trim() ? { label: label.trim() } : {}) }), label.trim() || target);
          }}
        >
          <p className="text-xs leading-relaxed text-muted-foreground">
            Storage you set up in rclone. <a href={CLOUD_GUIDE} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-2">Send backups to cloud storage</a> covers adding more.
          </p>
          <div className="grid gap-2 @md:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]">
            <div className="space-y-1">
              <label htmlFor={`${id}-remote`} className="text-xs font-medium">Storage</label>
              <Select value={pickedRemote} onValueChange={(value) => { setRemote(value); setError(null); }} disabled={busy}>
                <SelectField id={`${id}-remote`} className="w-full">
                  <SelectValue />
                </SelectField>
                <SelectContent>
                  {rclone.remotes.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <Field
              value={cloudPath}
              onChange={(event) => {
                setCloudPath(event.target.value);
                setError(null);
              }}
              purpose="code"
              label="Bucket or folder"
              placeholder="my-ri-backups"
            />
          </div>
          <Field
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            label="Name (optional)"
            placeholder="Backblaze"
          />
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          <Button type="submit" variant="secondary" size="sm" disabled={busy || !cloudPath.trim()}>Add</Button>
        </form>
      )}
      {choice !== OTHER && choice !== CLOUD && error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

function KeepSetting({ overview, onSaved }: { overview: BackupOverview; onSaved: (next: BackupOverview) => void }) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const change = async (value: string) => {
    setBusy(true);
    try {
      onSaved(await trpcClient.backups.setKeep.mutate({ keep: Number(value) }));
    } catch (error) {
      toast.error(apiErrorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <h3 className="text-sm font-medium"><label htmlFor={`${id}-keep`}>Keep</label></h3>
        <p id={`${id}-keep-help`} className="text-xs text-muted-foreground">Ri makes one a night, and each place removes its oldest past this many, unless you set its own number on it above.</p>
      </div>
      <Select value={String(overview.keep)} onValueChange={(value) => void change(value)} disabled={busy}>
        <SelectField id={`${id}-keep`} aria-describedby={`${id}-keep-help`} className="w-fit">
          <SelectValue />
        </SelectField>
        <SelectContent>
          {keepChoices(overview.keep).map((n) => <SelectItem key={n} value={String(n)}>{n} backups</SelectItem>)}
        </SelectContent>
      </Select>
    </section>
  );
}

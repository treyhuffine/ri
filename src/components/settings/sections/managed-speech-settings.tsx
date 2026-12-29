'use client';
import { Button } from '@/components/system/button';
import { Callout } from '@/components/system/callout';
import { StatusBadge } from '@/components/system/status-badge';
import { Switch } from '@/components/ui/switch';
import { VOICE_MODEL_MAP } from '@/constants/voice-models';
import type { ManagedSpeechStatus, SpeechModelStatus } from '@/lib/stt/managed/manager';
import { trpcClient } from '@/lib/trpc/client';
import type { RouterInputs } from '@/lib/trpc/router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { VoiceSpellings } from './voice-spellings';

type Action = RouterInputs['service']['speechPost']['body'];
const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;
const CREDITS: Record<SpeechModelStatus['id'], { href: string; license: string }> = {
  'local/parakeet-unified-en-0.6b': { href: 'https://huggingface.co/nvidia/parakeet-unified-en-0.6b', license: 'NVIDIA Open Model License' },
  'local/parakeet-tdt-0.6b-v3': { href: 'https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3', license: 'CC BY 4.0' },
};

/** What the engine is doing, when it's worth saying. */
function engineState({ phase, enabled }: ManagedSpeechStatus): string | null {
  if (phase === 'starting') return 'Loading the model';
  if (phase === 'transcribing') return 'Transcribing now';
  if (phase === 'ready') return 'Loaded and ready';
  if (phase === 'installed') return enabled ? 'Loads when you speak' : 'Turned off';
  return null;
}

/** The speech models that run on this computer: downloading, choosing and removing them. */
export function ManagedSpeechSettings({ selected, onSelect }: { selected: string; onSelect: (model: string) => void }) {
  const client = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['managed-speech'], queryFn: () => trpcClient.service.speechGet.query({}), refetchInterval: 2000, retry: false });
  const [pending, setPending] = useState(false);
  const [removing, setRemoving] = useState<SpeechModelStatus['id'] | null>(null);
  const providerState = data ? [data.models.map((model) => `${model.installed}${model.error ?? ''}`), data.enabled, data.helperAvailable, data.cloudFallback].join(':') : '';
  useEffect(() => { if (providerState) window.dispatchEvent(new Event('ri:voice-providers-changed')); }, [providerState]);
  async function action(value: Action) {
    setPending(true);
    try { client.setQueryData(['managed-speech'], await trpcClient.service.speechPost.mutate({ body: value })); return true; }
    catch (cause) { toast.error(cause instanceof Error ? cause.message : 'Local speech could not be changed'); return false; }
    finally { setPending(false); }
  }
  if (error) return <p className="text-xs text-muted-foreground">Speech models are managed by the owner of the computer running Ri.</p>;
  if (!data) return <p className="text-xs text-muted-foreground">Checking local speech…</p>;
  const downloading = data.phase === 'downloading' || data.phase === 'verifying';
  const busy = pending || data.phase === 'transcribing' || data.phase === 'starting';
  const anyInstalled = data.models.some((model) => model.installed);
  const state = engineState(data);

  return <>
    <section className="ri-managed-speech-settings-frame space-y-3 rounded-lg border border-border p-3" aria-label="Speech on this computer">
      <div>
        <p className="text-sm font-medium">Speech on this computer</p>
        <p className="text-xs text-muted-foreground">A model on the computer running Ri turns your speech into text, and the sound stays there. When you speak on your phone, it goes to that computer and no further.</p>
      </div>
      {data.oldModel && <Callout tone={data.needsNewModel ? 'warning' : 'neutral'} className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 basis-60">{data.needsNewModel
          ? 'Ri has a new speech engine that shows words as you speak, and your model was made for the old one. Download one below to go on speaking. The old one is removed once the new one is in place.'
          : 'A model for the speech engine Ri used before is still here, and nothing uses it.'}</span>
        <Button disabled={busy || downloading} onClick={() => void action({ action: 'remove-old' })} variant="secondary" size="sm">Remove the old model</Button>
      </Callout>}
      {!data.helperAvailable && <p className="text-xs text-muted-foreground">{data.unavailable ?? 'This build does not include the local speech engine.'} You can use your own speech service, set up under Runtime setup, or let Groq transcribe below.</p>}
      {data.helperAvailable && <ul className="divide-y divide-border rounded-md border border-border">
        {data.models.map((model) => {
          const active = downloading && data.downloading === model.id;
          const problem = !downloading && data.downloading === model.id && data.downloadError || model.error;
          const inUse = model.installed && data.enabled && selected === model.id;
          return <li key={model.id} className="space-y-2 p-3" aria-label={model.label}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1 basis-52">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">{model.label}
                  {inUse ? <StatusBadge>In use</StatusBadge> : model.installed ? <StatusBadge>Downloaded</StatusBadge> : null}
                </p>
                <p className="text-xs text-muted-foreground">{VOICE_MODEL_MAP.get(model.id)?.description}. {megabytes(model.bytes)}.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {active ? <Button disabled={pending} onClick={() => void action({ action: 'cancel' })} variant="secondary" size="sm">Pause</Button>
                  : !model.installed ? <>
                    <Button disabled={busy || downloading} onClick={() => void action({ action: 'install', model: model.id })} variant={anyInstalled ? 'secondary' : 'primary'} size="sm">{model.partial ? 'Resume download' : 'Download'}</Button>
                    {model.partial && <Button disabled={busy || downloading} onClick={() => void action({ action: 'uninstall', model: model.id })} variant="secondary" size="sm">Discard</Button>}
                  </>
                  : <>
                    {!inUse && data.enabled && !model.error && <Button disabled={pending} onClick={() => onSelect(model.id)} variant="primary" size="sm">Use</Button>}
                    <Button disabled={busy || downloading} onClick={() => void action({ action: 'install', model: model.id })} variant="secondary" size="sm">Check and repair</Button>
                    <Button disabled={busy || downloading} onClick={() => setRemoving(model.id)} variant="secondary" size="sm">Remove</Button>
                  </>}
              </div>
            </div>
            {active && <div className="space-y-1">
              <progress className="h-2 w-full" value={data.downloadedBytes} max={data.totalBytes} aria-label={`${model.label} download`} />
              <p role="status" className="text-xs text-muted-foreground">{data.phase === 'verifying' ? 'Checking the download' : `${megabytes(data.downloadedBytes)} of ${megabytes(data.totalBytes)}`}</p>
            </div>}
            {problem && <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-amber-600 dark:text-amber-500">
              <span className="min-w-0 flex-1">{problem}</span>
              {model.error && data.enabled && <Button disabled={busy || downloading} onClick={() => void action({ action: 'configure', enabled: true })} variant="secondary" size="sm">Try again</Button>}
            </div>}
            {removing === model.id && <div className="space-y-2 text-xs">
              <p>Remove {model.label} from this computer? Your recordings, notes and tasks are kept, and you can download it again.</p>
              <div className="flex gap-2">
                <Button disabled={busy} onClick={() => void action({ action: 'uninstall', model: model.id }).then((done) => { if (done) setRemoving(null); })} variant="destructive" size="sm">Remove</Button>
                <Button onClick={() => setRemoving(null)} variant="secondary" size="sm">Keep</Button>
              </div>
            </div>}
          </li>;
        })}
      </ul>}
      {(anyInstalled || data.enabled) && <label className="flex items-center justify-between gap-3 text-xs"><span>Use speech on this computer{state && <span role="status" className="mt-1 block text-muted-foreground">{state}. It gives its memory back after five quiet minutes.</span>}</span><Switch checked={data.enabled} disabled={busy || downloading} onCheckedChange={(enabled) => void action({ action: 'configure', enabled })} /></label>}
      <label className="flex items-center justify-between gap-3 text-xs"><span>Allow automatic Groq fallback<span className="mt-1 block text-muted-foreground">When you haven’t chosen a model and this computer can’t transcribe, send the sound to Groq if its key is set up. A model you chose never switches to another.</span></span><Switch checked={data.cloudFallback} disabled={busy || downloading} onCheckedChange={(cloudFallback) => void action({ action: 'configure', cloudFallback })} /></label>
      <p className="text-xs text-muted-foreground">Models by NVIDIA: {data.models.map((model, index) => <span key={model.id}>{index > 0 && ', '}<a className="underline" href={CREDITS[model.id].href} target="_blank" rel="noreferrer">{model.label}</a> ({CREDITS[model.id].license})</span>)}. Run by transcribe.cpp.</p>
    </section>
    <VoiceSpellings saved={data.spellings} disabled={pending} onSave={(spellings) => action({ action: 'configure', spellings })} />
  </>;
}

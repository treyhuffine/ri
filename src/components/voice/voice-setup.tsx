'use client';

import { useEffect, useRef, useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/system/button';
import { ProgressBar } from '@/components/system/progress-bar';
import { openSettings } from '@/components/settings/settings-store';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { isDownloading, useManagedSpeech } from '@/hooks/use-managed-speech';
import { useUpdateUserState } from '@/hooks/use-user-state';
import type { SpeechModelStatus } from '@/lib/stt/managed/manager';
import { megabytes } from '@/lib/stt/managed/model';

/** Each model as what a person picks between: what they speak, and when they see it. */
const CHOICES: Record<SpeechModelStatus['id'], { speak: string; words: string }> = {
  'local/parakeet-unified-en-0.6b': { speak: 'English', words: 'Your words appear as you speak.' },
  'local/parakeet-tdt-0.6b-v3': { speak: 'European languages', words: '25 of them, including English. Your words appear when you stop.' },
};
/** English first for someone whose browser is in English, and otherwise the one that may know their language. */
const byLanguage = (models: SpeechModelStatus[]) => {
  const english = navigator.language.toLowerCase().startsWith('en');
  return [...models].sort((a, b) => Number(b.live === english) - Number(a.live === english));
};

/**
 * Where a microphone would be, before there's a speech model: the same button,
 * opening a card that downloads one. Then the microphone takes its place.
 * `trigger` gets how far a download is, from 0 to 1, or null.
 */
export function VoiceSetup({ trigger, onSettings }: { trigger: (progress: number | null) => ReactElement; onSettings?: () => void }) {
  const [open, setOpen] = useState(false);
  const speech = useManagedSpeech({ watch: open });
  const { data, refresh } = speech;
  const downloading = isDownloading(data) ? data!.downloading : undefined;

  // It may have been downloaded on their phone while this page stood open.
  useEffect(() => {
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);

  // They may be doing something else by the time it's here.
  const missing = useRef<SpeechModelStatus['id'][]>([]);
  useEffect(() => {
    if (!data) return;
    const absent = data.models.filter((model) => !model.installed || model.error).map((model) => model.id);
    const ready = missing.current.some((id) => !absent.includes(id));
    missing.current = absent;
    // One of these is behind every message box on the page.
    if (ready) toast.success('Voice is ready. Use the microphone to speak.', { id: 'voice-ready' });
  }, [data]);

  return <Popover open={open} onOpenChange={(next) => { setOpen(next); if (next) refresh(); }}>
    <PopoverTrigger asChild>{trigger(downloading ? data!.downloadedBytes / data!.totalBytes : null)}</PopoverTrigger>
    <PopoverContent side="top" align="end" padding="md" aria-label="Set up voice" className="w-80 max-w-[calc(100vw-1.5rem)]">
      <VoiceSetupCard {...speech} onSettings={() => { setOpen(false); onSettings?.(); openSettings('voice'); }} />
    </PopoverContent>
  </Popover>;
}

function VoiceSetupCard({ data, error, pending, run, onSettings }: ReturnType<typeof useManagedSpeech> & { onSettings: () => void }) {
  const update = useUpdateUserState();
  const downloading = isDownloading(data);
  const settings = (label: string) => <Button type="button" variant="link" size="sm" onClick={onSettings}>{label}</Button>;

  if (error && !data) return <div className="space-y-2">
    <p className="text-sm font-semibold">Voice isn’t set up yet</p>
    <p className="text-xs text-muted-foreground">Ri couldn’t check which speech models are here. Try again in a moment.</p>
    {settings('Voice settings')}
  </div>;
  if (!data) return <p role="status" className="text-xs text-muted-foreground">Checking which speech models are here…</p>;

  const active = downloading && data.models.find((model) => model.id === data.downloading);
  if (active) return <div className="space-y-2.5">
    <div className="space-y-1">
      <p className="text-sm font-semibold">Getting voice ready</p>
      <p className="text-xs text-muted-foreground">You can close this and keep working. The microphone turns on when it’s done.</p>
    </div>
    <ProgressBar value={data.downloadedBytes} max={data.totalBytes} aria-label="Speech model download" />
    <div className="flex items-center justify-between gap-2">
      <p role="status" className="text-xs tabular-nums text-muted-foreground">{data.phase === 'verifying' ? 'Checking the download' : `${megabytes(data.downloadedBytes)} of ${megabytes(data.totalBytes)}`}</p>
      <Button type="button" variant="secondary" size="sm" disabled={pending} onClick={() => void run({ action: 'cancel' })}>Pause</Button>
    </div>
  </div>;

  const anyHere = data.models.some((model) => model.installed);
  return <div className="space-y-3">
    <div className="space-y-1">
      <p className="text-sm font-semibold">Talk instead of typing</p>
      <p className="text-xs text-muted-foreground">{data.needsNewModel
        ? 'Ri has a new speech engine, so it needs a new model. What do you speak?'
        : anyHere && !data.enabled
          ? 'Speech on this computer is turned off. Pick what you speak to turn it on.'
        : anyHere
          ? 'The speech model you chose isn’t here. Download it, or use the one that is.'
          : 'Download a speech model once, and the computer that runs Ri turns what you say into text. The sound stays there. What do you speak?'}</p>
    </div>
    <ul className="divide-y divide-border rounded-md border border-border">
      {byLanguage(data.models).map((model, index) => {
        const { speak, words } = CHOICES[model.id];
        const problem = data.downloading === model.id ? data.downloadError : model.error;
        // Picking what they speak is the choice of model. There's no second step.
        const usable = model.installed && !model.error;
        const pick = () => {
          update.mutate({ voiceModel: model.id });
          if (!usable) void run({ action: 'install', model: model.id });
          else if (!data.enabled) void run({ action: 'configure', enabled: true });
        };
        const verb = usable ? 'Use' : model.partial ? 'Resume' : model.error ? 'Repair' : 'Download';
        return <li key={model.id} className="flex items-center justify-between gap-3 p-2.5">
          <div className="min-w-0">
            <p className="text-[13px] leading-snug font-medium">{speak}</p>
            <p className="text-xs text-muted-foreground">{words}{verb !== 'Use' && ` ${megabytes(model.bytes)}.`}</p>
            {problem && <p role="alert" className="mt-1 text-xs text-amber-600 dark:text-amber-500">{problem}</p>}
          </div>
          <Button type="button" size="sm" className="shrink-0" variant={index === 0 ? 'primary' : 'secondary'} disabled={pending} aria-label={`${verb} ${speak}`} onClick={pick}>{verb}</Button>
        </li>;
      })}
    </ul>
    <p className="text-xs text-muted-foreground">Another language? {settings('See other ways')}</p>
  </div>;
}

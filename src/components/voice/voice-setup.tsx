'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { openSettings } from '@/components/settings/settings-store';
import { Button } from '@/components/system/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { ProgressBar } from '@/components/system/progress-bar';
import { PARAKEET_V3_LANGUAGES } from '@/constants/voice-models';
import { useSpeechAction } from '@/hooks/use-managed-speech';
import { useUpdateUserState } from '@/hooks/use-user-state';
import { checkVoice, checkVoiceChoice, isDownloading, useVoiceProviders } from '@/hooks/use-voice-providers';
import type { SpeechModelStatus } from '@/lib/stt/managed/manager';
import { megabytes } from '@/lib/stt/managed/model';
import type { SpeechSetup } from '@/lib/stt/transcribe';

/** Each model as what a person picks between: what they can speak, and when they see it. */
const CHOICES: Record<SpeechModelStatus['id'], { speak: string; words: string }> = {
  'local/parakeet-unified-en-0.6b': { speak: 'English', words: 'Your words appear as you speak.' },
  'local/parakeet-tdt-0.6b-v3': { speak: `${PARAKEET_V3_LANGUAGES.length} languages`, words: 'Your words appear when you stop.' },
};
/** English first, unless their browser is in another language the bigger list has. */
const byLanguage = (models: SpeechModelStatus[]) => {
  const theirs = navigator.language.toLowerCase().split('-')[0];
  const english = theirs === 'en' || !PARAKEET_V3_LANGUAGES.some((code) => code === theirs);
  return [...models].sort((a, b) => Number(b.live === english) - Number(a.live === english));
};
const languageNames = () => {
  const names = new Intl.DisplayNames('en', { type: 'language' });
  return PARAKEET_V3_LANGUAGES.map((code) => names.of(code) ?? code).sort().join(', ');
};

/**
 * Where a microphone would be, before there's a speech model: the same button,
 * opening a card that downloads one. Then the microphone takes its place.
 * `trigger` gets how far a download is, from 0 to 1, or null.
 */
export function VoiceSetup({ trigger, onSettings }: { trigger: (progress: number | null) => ReactElement; onSettings?: () => void }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const speech = useVoiceProviders({ watch: open }).data?.providers.local.setup;

  // A model that came from another device was chosen there too.
  const here = speech?.models.filter((model) => model.installed).length;
  const had = useRef(here);
  useEffect(() => {
    if (had.current !== here) checkVoiceChoice(client);
    had.current = here;
  }, [here, client]);

  return <Popover open={open} onOpenChange={(next) => { setOpen(next); if (next) checkVoice(client); }}>
    <PopoverTrigger asChild>{trigger(speech && isDownloading(speech) ? speech.downloadedBytes / speech.totalBytes : null)}</PopoverTrigger>
    <PopoverContent side="top" align="end" padding="md" aria-label="Set up voice" className="w-80 max-w-[calc(100vw-1.5rem)]">
      {speech && <VoiceSetupCard speech={speech} onSettings={() => { setOpen(false); onSettings?.(); openSettings('voice'); }} />}
    </PopoverContent>
  </Popover>;
}

function VoiceSetupCard({ speech, onSettings }: { speech: SpeechSetup; onSettings: () => void }) {
  const { pending, run } = useSpeechAction();
  const update = useUpdateUserState();
  const [listed, setListed] = useState(false);

  if (isDownloading(speech)) return <div className="space-y-2.5">
    <div className="space-y-1">
      <p className="text-sm font-semibold">Getting voice ready</p>
      <p className="text-xs text-muted-foreground">You can close this and keep working. When it’s done, use the microphone to speak.</p>
    </div>
    <ProgressBar value={speech.downloadedBytes} max={speech.totalBytes} aria-label="Speech model download" />
    <div className="flex items-center justify-between gap-2">
      <p role="status" className="text-xs tabular-nums text-muted-foreground">{speech.phase === 'verifying' ? 'Checking the download' : `${megabytes(speech.downloadedBytes)} of ${megabytes(speech.totalBytes)}`}</p>
      <Button type="button" variant="secondary" size="sm" disabled={pending} onClick={() => void run({ action: 'cancel' })}>Pause</Button>
    </div>
  </div>;

  const anyHere = speech.models.some((model) => model.installed);
  return <div className="space-y-3">
    <div className="space-y-1">
      <p className="text-sm font-semibold">Set up voice</p>
      <p className="text-xs text-muted-foreground">{speech.needsNewModel
        ? 'Ri has a new speech engine, so it needs a new model.'
        : anyHere && !speech.enabled
          ? 'Speech on the computer that runs Ri is turned off. Pick a model to turn it on.'
        : anyHere
          ? 'The speech model you chose isn’t here. Download it, or use the one that is.'
          : 'Download a speech model once, and the computer that runs Ri turns what you say into text. The sound stays there.'}</p>
    </div>
    <ul className="divide-y divide-border rounded-md border border-border">
      {byLanguage(speech.models).map((model, index) => {
        const { speak, words } = CHOICES[model.id];
        const problem = speech.downloading === model.id ? speech.downloadError : model.error;
        // Picking what they speak is the choice of model. There's no second step.
        const usable = model.installed && !model.error;
        const choose = () => update.mutate({ voiceModel: model.id });
        const pick = async () => {
          if (usable && speech.enabled) choose();
          // Only once it's on its way. Another device may be downloading the other one.
          else if (await run(usable ? { action: 'configure', enabled: true } : { action: 'install', model: model.id })) choose();
        };
        const verb = usable ? 'Use' : model.partial ? 'Resume' : model.error ? 'Repair' : 'Download';
        return <li key={model.id} className="flex items-center justify-between gap-3 p-2.5">
          <div className="min-w-0 text-xs text-muted-foreground">
            <p className="text-[13px] leading-snug font-medium text-foreground">{speak}</p>
            {!model.live && <p>{listed ? `${languageNames()}.` : <>English, Spanish, French, German and more. <Button type="button" variant="link" size="sm" onClick={() => setListed(true)}>See all</Button></>}</p>}
            <p>{words}{verb !== 'Use' && ` ${megabytes(model.bytes)}.`}</p>
            {problem && <p role="alert" className="mt-1 text-amber-600 dark:text-amber-500">{problem}</p>}
          </div>
          <Button type="button" size="sm" className="shrink-0" variant={index === 0 ? 'primary' : 'secondary'} disabled={pending} aria-label={`${verb} ${speak}`} onClick={() => void pick()}>{verb}</Button>
        </li>;
      })}
    </ul>
    <p className="text-xs text-muted-foreground">Another language? <Button type="button" variant="link" size="sm" onClick={onSettings}>See other ways</Button></p>
  </div>;
}

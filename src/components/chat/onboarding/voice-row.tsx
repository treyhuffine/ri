'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Loader2, Mic } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { openSettings } from '@/components/settings/settings-store';
import { Button } from '@/components/system/button';
import { ChoiceGroup, ChoiceRow } from '@/components/system/choice-row';
import { ProgressBar } from '@/components/system/progress-bar';
import { useVoiceModels, voiceProgress } from '@/components/voice/voice-models';
import { useVoiceAccess } from '@/hooks/use-voice-input';
import { checkVoice, isDownloading, useVoiceProviders } from '@/hooks/use-voice-providers';
import type { SpeechSetup } from '@/lib/stt/transcribe';
import { SetupRow, Small } from './setup-row';
import { setSetup, useSetup } from './setup-store';

/** Talking to Ri. The model downloads in the background once they pick one, never before. */
export function VoiceRow() {
  const client = useQueryClient();
  const access = useVoiceAccess();
  const { open } = useSetup();
  const speech = useVoiceProviders({ watch: open === 'voice' }).data?.providers.local.setup;
  const downloading = !!speech && isDownloading(speech);

  // Finished, or chosen from another device: the line says ready and closes.
  const ready = !!access?.ready;
  const wasReady = useRef(ready);
  useEffect(() => {
    if (ready && !wasReady.current && open === 'voice') setSetup({ open: null });
    wasReady.current = ready;
  }, [ready, open]);

  if (ready) return <SetupRow id="voice" label="Voice" mark="done" hint="Ready. Tap the microphone and talk." />;
  if (downloading) {
    return (
      <SetupRow id="voice" label="Voice" mark="busy" hint={`Downloading, ${voiceProgress(speech)}`} action="Show" body={() => <Downloading speech={speech} />} />
    );
  }
  // A model can't help where the browser has no microphone to give, such as a page opened over plain http.
  if (access && !access.needsModel && typeof window !== 'undefined' && !window.isSecureContext) {
    return <SetupRow id="voice" label="Voice" mark={Mic} hint="The microphone needs your https address" action="Settings" onAction={() => openSettings('voice')} />;
  }
  return speech
    ? <SetupRow id="voice" label="Voice" mark={Mic} hint={open === 'voice' ? 'Pick what you speak' : 'Talk instead of typing'} action="Set up" body={() => <PickVoice speech={speech} />} />
    : <SetupRow id="voice" label="Voice" mark={Mic} hint="Talk instead of typing" action="Set up" onAction={() => { checkVoice(client); openSettings('voice'); }} />;
}

function PickVoice({ speech }: { speech: SpeechSetup }) {
  const { models, pending, pick } = useVoiceModels(speech);
  const [chosen, setChosen] = useState<string | null>(null);
  const current = models.find((model) => model.id === chosen) ?? models[0];
  if (!current) return null;
  return (
    <div className="flex flex-col gap-2.5">
      <ChoiceGroup value={current.id} onValueChange={setChosen} aria-label="What you speak" className="grid grid-cols-1 gap-2 @min-[440px]:grid-cols-2">
        {models.map((model) => (
          <ChoiceRow
            key={model.id}
            selection="radio"
            value={model.id}
            selected={model.id === current.id}
            title={model.speak}
            description={`${model.words} ${model.verb === 'Use' ? 'Already here.' : `${model.size}.`}`}
            className="text-left"
          />
        ))}
      </ChoiceGroup>
      {current.problem && <p role="alert" className="text-[11.5px] text-amber-600 dark:text-amber-500">{current.problem}</p>}
      <div className="flex items-center justify-between gap-3">
        <Small>It stays on the computer that runs Ri, and so does what you say.</Small>
        <Button type="button" variant="primary" size="sm" disabled={pending} onClick={() => void pick(current.id)}>
          {pending && <Loader2 size={12} className="animate-spin" />}
          {current.verb}
        </Button>
      </div>
      <Small>
        Another language?{' '}
        <Button type="button" variant="link" size="sm" onClick={() => openSettings('voice')}>See other ways</Button>
      </Small>
    </div>
  );
}

function Downloading({ speech }: { speech: SpeechSetup }) {
  const { pending, pause } = useVoiceModels(speech);
  return (
    <div className="flex flex-col gap-2">
      <ProgressBar value={speech.downloadedBytes} max={speech.totalBytes} aria-label="Speech model download" />
      <div className="flex items-center justify-between gap-3">
        <Small>It carries on while you do other things.</Small>
        <Button type="button" variant="secondary" size="sm" disabled={pending} onClick={() => void pause()}>Pause</Button>
      </div>
    </div>
  );
}

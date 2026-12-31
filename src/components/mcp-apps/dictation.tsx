'use client';

import { useEffect, useEffectEvent, useRef } from 'react';
import { Loader2, Mic, X } from 'lucide-react';
import { Button } from '@/components/system/button';
import { OverlaySurface } from '@/components/system/overlay';
import { LiveWaveform } from '@/components/ui/live-waveform';
import { VoiceSetup } from '@/components/voice/voice-setup';
import { useVoiceInput } from '@/hooks/use-voice-input';

/** An app waiting for what the person says. `finish` takes the words, or null when they canceled. */
export interface PendingDictation {
  id: string;
  /** The person just tapped in the app, so Ri listens at once. */
  tapped: boolean;
  /** `notice`: something about the recording the person should know, shown over the app. */
  finish: (text: string | null, notice?: string) => void;
}

/**
 * Speaking to an app (`ri/dictate`). It's Ri's own panel over the bottom of the
 * view, so the person always sees that the microphone is on and turns it off
 * here, whatever the app draws. The words go to the app when they press Done.
 * `covered` is how much of the view a phone's keyboard hides, so the panel stays above it.
 */
export function DictationCard({ app, pending, covered = 0 }: { app: string; pending: PendingDictation; covered?: number }) {
  const voice = useVoiceInput();
  const { captureMode, transcript, error, failed, isRecording, isTranscribing } = voice;
  const start = useEffectEvent(() => voice.startRecording());
  const finish = useEffectEvent((text: string | null, notice?: string) => pending.finish(text, notice));

  // What can be spoken to is known a moment after this opens.
  // Only their tap turns the microphone on by itself, never a download that finishes minutes after it.
  const begun = useRef(!pending.tapped);
  const { needsModel } = voice;
  useEffect(() => {
    if (needsModel) begun.current = true;
    if (begun.current || !captureMode) return;
    begun.current = true;
    start();
  }, [captureMode, needsModel]);
  // `error` beside a transcript says why it ended without them. The words still go to the app.
  useEffect(() => { if (transcript) finish(transcript, error ?? undefined); }, [transcript, error]);

  const active = isRecording || isTranscribing;
  const unavailable = !captureMode && !voice.needsModel ? voice.unsupportedReason : null;
  const checking = pending.tapped && !active && !captureMode && !voice.needsModel && !unavailable;
  return <OverlaySurface kind="popover" padding="md" role="region" aria-label={`Talk to ${app}`} data-dictation style={{ bottom: covered + 8 }} className="absolute inset-x-2 z-20 mx-auto max-w-xl space-y-2">
    {active && voice.liveText && <p data-voice-words className="scrolls-down max-h-40 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{voice.liveText}</p>}
    {voice.wordsLater && <p role="status" className="text-xs text-muted-foreground">{voice.wordsLater}</p>}
    {voice.nearLimit && isRecording && <p role="status" className="text-xs text-amber-600 dark:text-amber-500">The recording ends by itself in less than a minute.</p>}
    {failed && <p role="alert" className="text-sm">Your recording is kept, but it isn’t text yet. {failed}</p>}
    {!active && !failed && (error
      ? <p role="alert" className="text-sm">{error}</p>
      : unavailable ? <p role="alert" className="text-sm">{unavailable}</p>
      : voice.needsModel ? <p className="text-sm">Ri needs a speech model before it can listen.</p>
      : !checking && <p className="text-sm"><span className="font-medium">{app}</span> wants to listen to what you say.</p>)}
    <div className="flex min-h-9 items-center gap-2">
      {isTranscribing || checking
        ? <p role="status" className="flex min-w-0 flex-1 items-center gap-2 text-sm"><Loader2 size={15} aria-hidden className="shrink-0 animate-spin text-muted-foreground" />{checking ? 'Starting the microphone…' : 'Transcribing…'}</p>
        : isRecording ? voice.stream
          ? <LiveWaveform stream={voice.stream} active height={28} barColor="currentColor" className="min-w-0 flex-1 text-foreground" />
          : <p role="status" className="min-w-0 flex-1 text-sm text-muted-foreground">{voice.isStarting ? 'Starting the microphone…' : 'Listening…'}</p>
        : <span className="flex-1" />}
      <Button type="button" onClick={() => { voice.cancelRecording(); pending.finish(null); }} variant="ghost" size="md"><X size={14} aria-hidden />{active || checking ? 'Cancel' : 'Close'}</Button>
      {isRecording && <Button type="button" onClick={voice.stopRecording} variant="primary" size="md">Done</Button>}
      {failed && <Button type="button" onClick={voice.retryRecording} variant="primary" size="md">Try again</Button>}
      {!active && !failed && captureMode && !checking && <Button type="button" onClick={voice.startRecording} variant="primary" size="md"><Mic size={14} aria-hidden />{error ? 'Try again' : 'Start talking'}</Button>}
      {!active && voice.needsModel && <VoiceSetup trigger={(progress) => <Button type="button" variant="primary" size="md"><Mic size={14} aria-hidden />{progress === null ? 'Set up voice' : `Getting voice ready, ${Math.floor(progress * 100)}%`}</Button>} />}
    </div>
  </OverlaySurface>;
}

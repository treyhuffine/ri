'use client';

import { useState } from 'react';
import { Download, Loader2, Mic, MicOff, Square, X } from 'lucide-react';
import { openSettings } from '@/components/settings/settings-store';
import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { LiveWaveform } from '@/components/ui/live-waveform';
import { Switch } from '@/components/ui/switch';
import { Tip } from '@/components/ui/tip';
import type { UseVoiceInputReturn } from '@/hooks/use-voice-input';
import { VoiceSetup } from './voice-setup';

/**
 * Speaking a message, as every message box shows it: a chat's and New chat's.
 * The boxes place these in their own rows. What the words do in the draft is
 * `use-spoken-draft.ts`.
 */

/** What an empty box says while someone speaks into it. */
export function spokenPlaceholder(voice: UseVoiceInputReturn): string {
  return voice.live === null ? 'Your words appear here' : voice.live ? 'Your words appear here as you speak' : 'Your words appear here when you stop';
}

/** What someone recording should know, beyond that they are. */
export function recordingNote(voice: UseVoiceInputReturn): string | null {
  return voice.isStarting ? 'Starting the microphone…' : voice.nearLimit ? 'Recording, and it ends by itself in less than a minute' : voice.wordsLater;
}

/** The microphone. Before there's a speech model it sets one up, and where voice can't work it says why. */
export function SpeakButton({ voice, touch, disabled, onSettings }: {
  voice: UseVoiceInputReturn;
  touch: boolean;
  disabled?: boolean;
  /** Voice settings are about to open. */
  onSettings?: () => void;
}) {
  const active = voice.isRecording || voice.isTranscribing;
  // While recording it's how to stop, whatever has become of the provider since.
  if (voice.isSupported || active) return (
    <IconButton
      type="button"
      data-voice-control=""
      onClick={voice.toggleRecording}
      onPointerEnter={voice.prepare}
      // A kept recording is tried again or discarded before the next.
      disabled={voice.isTranscribing || !!voice.failed || disabled}
      label={voice.isRecording ? 'Stop recording' : voice.isTranscribing ? 'Recording stopped' : 'Voice input'}
      tooltip={voice.isRecording
        ? 'Stop recording (transcribe)'
        : voice.isTranscribing
          ? 'Transcribing what you said'
          : `Voice input${voice.provider === 'local' ? ' (Parakeet)' : ''}`}
      variant={voice.isRecording ? 'destructive' : 'ghost'}
      pressed={voice.isRecording}
      size={touch ? 'touch' : 'sm'}
      tone={voice.isRecording ? 'danger' : 'neutral'}
    >
      {active ? <Square size={11} className="fill-current" /> : <Mic size={13} />}
    </IconButton>
  );
  if (voice.needsModel) return (
    <VoiceSetup onSettings={onSettings} trigger={(progress) => (
      <IconButton
        type="button"
        disabled={disabled}
        label={progress === null ? 'Set up voice' : `Getting voice ready, ${Math.floor(progress * 100)}%`}
        variant="ghost"
        size={touch ? 'touch' : 'sm'}
      >
        {progress === null ? <Mic size={13} /> : <Download size={13} className="animate-pulse" />}
      </IconButton>
    )} />
  );
  return voice.unsupportedReason
    ? <VoiceUnavailableButton reason={voice.unsupportedReason} touch={touch} disabled={disabled} onSettings={onSettings} />
    : null;
}

/**
 * Quiet muted mic button shown when voice can't be used here, and downloading a
 * model wouldn't change that (`VoiceSetup` is for when it would). Opening it
 * explains why and links to Voice settings, without taxing every message box
 * with permanent warning copy underneath.
 */
function VoiceUnavailableButton({ reason, touch, disabled, onSettings }: {
  reason: string;
  touch: boolean;
  disabled?: boolean;
  onSettings?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconButton
          type="button"
          disabled={disabled}
          label="Voice unavailable"
          tooltip="Voice unavailable"
          variant="ghost"
          size={touch ? 'touch' : 'sm'}
        >
          <MicOff size={13} className="opacity-60" />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" padding="md" className="w-72 max-w-[calc(100vw-1.5rem)] space-y-2.5">
        <div className="space-y-1">
          <div className="text-[12.5px] font-semibold text-foreground">Voice unavailable</div>
          <p className="text-[12px] leading-snug text-muted-foreground">{reason}</p>
        </div>
        <div className="flex justify-end">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              setOpen(false);
              onSettings?.();
              openSettings('voice');
            }}
          >
            Voice settings
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * From the mic until the words are in: what the microphone is doing, then
 * Auto-send and Cancel, filling the row up to `SpeakButton`. Cancel never
 * moves, since after Stop its neighbor only goes quiet. A phone has room for
 * the picture but not its label.
 */
export function SpeakingControls({ voice, autoSend, onDiscard, touch }: {
  voice: UseVoiceInputReturn;
  autoSend: { on: boolean; toggle: () => void; disabled?: boolean };
  onDiscard: () => void;
  touch: boolean;
}) {
  return <>
    <div className="@container flex min-w-0 flex-1 items-center px-1.5 text-[13px]">
      {voice.isTranscribing ? (
        <span role="status" data-voice-transcribing className="flex items-center gap-2 text-foreground">
          <Loader2 size={14} className="flex-shrink-0 animate-spin text-muted-foreground" aria-hidden />
          <span className="sr-only">Transcribing…</span>
          {voice.liveText && <span aria-hidden className="hidden @min-[100px]:inline">Finishing…</span>}
        </span>
      ) : voice.stream ? (
        <LiveWaveform
          active
          height={24}
          barWidth={2}
          barGap={1}
          barRadius={1}
          sensitivity={1.2}
          mode="static"
          fadeEdges
          className="min-w-0 flex-1 text-destructive"
          stream={voice.stream}
        />
      ) : (
        // Browser speech has no audio of its own to draw.
        <span role="status" className="flex items-center gap-2 text-muted-foreground">
          <Mic size={14} className="flex-shrink-0 animate-pulse text-destructive" aria-hidden />
          <span className="sr-only">{voice.isStarting ? 'Starting the microphone…' : 'Listening…'}</span>
          <span aria-hidden className="hidden @min-[100px]:inline">{voice.isStarting ? 'Starting…' : 'Listening…'}</span>
        </span>
      )}
    </div>
    {/* Shown while recording, so it's clear what Stop will do and easy to change. */}
    <Tip label={autoSend.on ? 'Auto-send voice transcripts (click to turn off)' : 'Hold transcripts in the textarea (click to auto-send)'}>
      <label data-voice-control="" className="inline-flex items-center gap-2 text-[10.5px] text-t3">
        <Switch checked={autoSend.on} onCheckedChange={autoSend.toggle} disabled={autoSend.disabled} aria-label="Auto-send" />
        <span>Auto-send</span>
      </label>
    </Tip>
    <Tip label={voice.isTranscribing ? 'Stop transcribing and discard it' : 'Discard this recording'}>
      <Button type="button" onClick={onDiscard} variant="ghost" size={touch ? 'touch' : 'sm'} data-voice-cancel>
        <X size={13} />
        Cancel
      </Button>
    </Tip>
  </>;
}

/** What was said is kept until it's transcribed or let go. The caller draws the row it's in. */
export function KeptRecording({ voice }: { voice: UseVoiceInputReturn }) {
  return <>
    <MicOff size={13} aria-hidden className="shrink-0" />
    <span className="min-w-0 flex-1">{voice.failedPartly ? 'The rest of your recording is kept, but it isn’t text yet.' : 'Your recording is kept, but it isn’t text yet.'} {voice.failed}</span>
    <Button type="button" size="xs" variant="secondary" onClick={voice.retryRecording}>Try again</Button>
    <Button type="button" size="xs" variant="ghost" onClick={voice.cancelRecording}>{voice.failedPartly ? 'Discard the rest' : 'Discard'}</Button>
  </>;
}

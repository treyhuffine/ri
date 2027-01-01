'use client';

import { useEffect, useEffectEvent, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import type { ChatInputEditorHandle } from '@/components/chat/editor/chat-input-editor';
import type { UseVoiceInputReturn } from '@/hooks/use-voice-input';

/** How a spoken message goes: as its box sends, or now, ahead of a queue. */
export type SpokenSend = 'auto' | 'now';

interface SpokenDraftOptions {
  voice: UseVoiceInputReturn;
  editorRef: RefObject<ChatInputEditorHandle | null>;
  /** Whose draft is in the box. It changes as the box moves from one to another. */
  box: string | null | undefined;
  /** Send once the words are in, without being asked. */
  autoSend: boolean;
  hasPendingUploads: boolean;
  /**
   * A message that couldn't be sent is back in the box. Until the person sends
   * it, nothing spoken takes it along by itself. Whoever sends sets it.
   */
  cameBackRef: RefObject<boolean>;
  /** What was said is in the draft. */
  onWords: () => void;
  send: (mode: SpokenSend) => void;
}

/**
 * Voice → the draft of a message box (docs/voice.md). The words go in as they
 * come, at the caret's place, to be corrected or typed around while the person
 * speaks on. The finished text settles what they left alone. Then the box is
 * sent as it stands when auto-send is on or Enter asked for it, but never when
 * the recording ended without the person. A canceled one never arrives. With a
 * file still on its way up, it goes once that's there. Someone who takes the
 * box back while it waits, for the words or for a file, may be halfway through
 * a correction, so the sending is theirs. So it is when a file fails, and for a
 * message that came back.
 */
export function useSpokenDraft({ voice, editorRef, box, autoSend, hasPendingUploads, cameBackRef, onWords, send }: SpokenDraftOptions) {
  const active = voice.isRecording || voice.isTranscribing;
  const sendWhenSpoken = useRef<SpokenSend | null>(null);
  const takenBack = useRef(false);
  const sendWhenUploaded = useRef<SpokenSend | null>(null);
  const failedUploads = useRef(0);
  const { transcript, transcriptComplete, clearTranscript, cancelRecording, failed, liveText, wordsSince } = voice;
  const sendNow = useEffectEvent(send);
  const wordsAreIn = useEffectEvent(onWords);

  useLayoutEffect(() => {
    if (!voice.isRecording) return;
    sendWhenSpoken.current = null;
    takenBack.current = false;
    sendWhenUploaded.current = null;
    if (editorRef.current?.isEmpty()) cameBackRef.current = false;
    failedUploads.current = editorRef.current?.failedUploads() ?? 0;
    editorRef.current?.dictation.start();
  }, [voice.isRecording, editorRef, cameBackRef]);
  useLayoutEffect(() => { if (active && liveText) editorRef.current?.dictation.show(liveText, wordsSince); }, [active, liveText, wordsSince, editorRef]);
  // With no words there yet, their place says they're coming.
  const note = voice.isTranscribing && !liveText ? 'Transcribing…' : '';
  useLayoutEffect(() => { if (active || failed) editorRef.current?.dictation.note(note); }, [active, failed, note, editorRef]);
  useLayoutEffect(() => {
    if (!transcript || active) return;
    clearTranscript();
    const editor = editorRef.current;
    if (!editor?.dictation.finish(transcript, wordsSince)) return;
    wordsAreIn();
    const mode = sendWhenSpoken.current ?? (autoSend ? 'auto' : null);
    if (!transcriptComplete || !mode || takenBack.current || cameBackRef.current || editor.failedUploads() !== failedUploads.current) return;
    if (editor.hasPendingUploads()) sendWhenUploaded.current = mode;
    else sendNow(mode);
  }, [transcript, wordsSince, transcriptComplete, clearTranscript, active, autoSend, editorRef, cameBackRef]);
  useEffect(() => {
    const editor = editorRef.current;
    const mode = sendWhenUploaded.current;
    if (!mode || hasPendingUploads || !editor || editor.hasPendingUploads()) return;
    sendWhenUploaded.current = null;
    if (!cameBackRef.current && editor.failedUploads() === failedUploads.current) sendNow(mode);
  }, [hasPendingUploads, editorRef, cameBackRef]);
  useEffect(() => () => { sendWhenUploaded.current = null; }, [box]);
  // Over. After a failure its place is kept for the next try.
  useLayoutEffect(() => { if (!active && !failed && !transcript) editorRef.current?.dictation.end(); }, [active, failed, transcript, editorRef]);

  return {
    /** From the mic until the words are in, fail or are let go. */
    active,
    /** The person is in the box, so it's theirs to send. */
    engage: () => { takenBack.current = voice.isTranscribing; sendWhenUploaded.current = null; },
    /** End the recording and send once its words are in. */
    sendOnceSpoken: (mode: SpokenSend) => {
      sendWhenSpoken.current = mode;
      // They've seen it, and said to send it.
      cameBackRef.current = false;
      takenBack.current = false;
      if (voice.isRecording) voice.stopRecording();
    },
    /** Cancel takes what was said out of the box. Letting go of a recording that failed (`cancelRecording`) keeps the words that are there. */
    discard: () => { editorRef.current?.dictation.discard(); cancelRecording(); },
  };
}

/** Keys that change the box or move in it without any input, since the editor handles them itself. */
const editsByKey = ({ key, shiftKey, metaKey, ctrlKey }: KeyboardEvent) =>
  /^(Backspace|Delete|Home|End|Arrow\w+)$/.test(key) || (key === 'Enter' && shiftKey) || ((metaKey || ctrlKey) && /^[zy]$/i.test(key));

/** Handlers for the element around a message box, for when the person goes into it: a tap, a key that edits or moves, a paste. */
export const onEngage = (engage: () => void) => ({
  onPointerDown: engage,
  onKeyDown: (event: KeyboardEvent) => { if (editsByKey(event)) engage(); },
  onInput: engage,
  onPaste: engage,
  onCut: engage,
});

'use client';

import { usePersonalServices } from '@/components/home/use-personal-services';
import { currentSpaceId, spaceApiBase } from '@/lib/spaces/document';
import { voiceTRPCClient } from '@/lib/trpc/client';

import { effectiveVoiceModel, getVoiceProvider, VOICE_MODEL_MAP } from '@/constants/voice-models';
import { useUserState } from '@/hooks/use-user-state';
import { checkVoice, useVoiceProviders, VOICE_PROVIDERS_KEY } from '@/hooks/use-voice-providers';
import { api, apiErrorText } from '@/lib/api/client';
import { retainActiveInput } from '@/lib/client/active-input';
import type { ProviderStatus } from '@/lib/stt/transcribe';
import { canCapture, loadCapture, microphoneProblem, startCapture, type Capture } from '@/lib/voice/capture';
import { MAX_RECORDING_SECONDS } from '@/lib/voice/contract';
import { wordsAfter } from '@/lib/voice/spoken-draft';
import { Recording } from '@/lib/voice/recording';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';

type VoiceProvider = 'local' | 'groq' | 'web' | null;

/**
 * How the browser will capture audio:
 *   - live:           sound goes to a model in Ri as it's made (src/lib/voice/recording.ts)
 *   - media-recorder: recorded here, and sent when it's over (secure contexts only)
 *   - web-speech:     browser's built-in SpeechRecognition (no server round-trip)
 *   - null:           nothing works; see `unsupportedReason` for why
 */
export type CaptureMode = 'live' | 'media-recorder' | 'web-speech' | null;

// ─── State machine ──────────────────────────────────────────────
// Single source of truth for the recording lifecycle.
//   idle → starting → recording → transcribing → idle, or → failed
// `transcribing` starts at Stop, while the microphone hands over its last
// sound or the browser finishes recognition, so nothing looks idle between
// Stop and the transcript. `failed` holds the recording until the person
// tries it again or discards it. Cancel works from every state and ends in
// idle with nothing published.
type VoiceStatus = 'idle' | 'starting' | 'recording' | 'transcribing' | 'failed';

export interface UseVoiceInputReturn {
  /** Currently recording audio, or about to */
  isRecording: boolean;
  /** The microphone isn't on yet: the browser may be asking whether it can be. Nothing said now is heard. */
  isStarting: boolean;
  /**
   * Stopped and waiting for the words: from Stop (the recorder's last audio,
   * or the browser finishing recognition) until the transcript arrives,
   * fails or is canceled.
   */
  isTranscribing: boolean;
  /**
   * The transcribed text ready to use. Set once per recording, when it is
   * complete: browser speech holds its results until recognition ends, so
   * auto-send never sends half a sentence.
   */
  transcript: string;
  /**
   * The person ended this transcript's recording themselves. False when it
   * ended without them (the microphone went away, or it reached the longest
   * a recording can be), so nothing is sent that they weren't done saying.
   */
  transcriptComplete: boolean;
  /** The words so far, while a model that streams is listening. The transcript takes their place. */
  liveText: string;
  /** The newest words, of `liveText` or the transcript, were said after this (by the clock). */
  wordsSince: number;
  /** Whether this recording's words come while the person speaks. Null until that's known. */
  live: boolean | null;
  /** While recording: words aren't coming, or have stopped coming, until the person stops. Says so, or null. */
  wordsLater: string | null;
  /** Under a minute is left of the longest a recording can be. */
  nearLimit: boolean;
  /** Why the last recording couldn't be transcribed. It's kept until `retryRecording` or `cancelRecording`. */
  failed: string | null;
  /** The words that came while it was being recorded are there already. It's the rest of it that failed. */
  failedPartly: boolean;
  /** Transcribe the kept recording again */
  retryRecording: () => void;
  /** Someone is about to speak: get the model ready */
  prepare: () => void;
  /** Clear the current transcript. What `error` says about it stays. */
  clearTranscript: () => void;
  /** What `error` said has been read, or is about something that's over */
  clearError: () => void;
  /** Update transcript text (for inline editing) */
  setTranscript: (text: string) => void;
  /** Which STT provider is active */
  provider: VoiceProvider;
  /** Voice input is available (at least one provider + one capture mechanism) */
  isSupported: boolean;
  /** How audio will be captured — drives UI affordance (live mic vs. native picker) */
  captureMode: CaptureMode;
  /** Human-readable reason when voice is unavailable (captureMode === null) */
  unsupportedReason: string | null;
  /** All that's missing is a speech model, which the person can download right where they are */
  needsModel: boolean;
  /** Start recording */
  startRecording: () => void;
  /** Stop recording and begin transcription */
  stopRecording: () => void;
  /** Toggle recording on/off */
  toggleRecording: () => void;
  /** Discard a recording, a transcription under way, or a failed one that was kept */
  cancelRecording: () => void;
  /** The active MediaStream (for passing to LiveWaveform visualization) */
  stream: MediaStream | null;
  /** Error message if something went wrong */
  error: string | null;
  /** What can be spoken to, once that's known */
  providerStatus: ProviderStatus | null;
}

const RECORDING_LIMIT_MS = MAX_RECORDING_SECONDS * 1000;
const LAST_MINUTE_MS = RECORDING_LIMIT_MS - 60_000;
const ELSEWHERE = 'You started speaking somewhere else. What you said here until then is kept.';
const CUT_SHORT = 'The end of that recording may be missing. Check the words before you send them.';
const LONGEST = `That’s ${MAX_RECORDING_SECONDS / 60} minutes, the longest a recording can be. Start another to say more.`;
/** How often getting the model ready is worth asking for. It stays ready for five minutes. */
const PREPARE_EVERY_MS = 60_000;
let preparedAt = 0;

/** Why a recording couldn't be transcribed, for the person. */
const problemText = (problem: unknown) => problem instanceof TypeError ? 'Ri couldn’t be reached.' : apiErrorText(problem);

/** What a recording said. `ending`: why it ended, when the person didn't end it. `since`: its last words were said after this. */
interface Said { text: string; ending?: string; since?: number }
/** A recording that's over, until it's text. One attempt at a time, whoever is waiting for it. */
class Finished {
  /** Why it isn't text, once it's been tried. */
  problem: string | null = null;
  /** The person ended it, and hasn't left since. Otherwise its words are theirs to read before they're sent. */
  complete = true;
  /** What of it was in the draft when the person left it there. Only the rest is still to come. */
  placed = '';
  private attempt: Promise<Said> | null;

  /** `seen`: the words that came while it was being recorded. */
  constructor(first: Promise<Said>, private readonly again: () => Promise<Said>, readonly drop: () => void, readonly seen = () => '') { this.attempt = this.watch(first); }

  /** The attempt under way, or another. */
  words(): Promise<Said> { return this.attempt ??= this.watch(this.again()); }

  private watch(attempt: Promise<Said>): Promise<Said> {
    this.problem = null;
    const watched = attempt.catch((error) => { this.attempt = null; this.problem = problemText(error); throw error; });
    watched.catch(() => {}); // Nobody may be there to hear it.
    return watched;
  }
}
/** The ones said in chats that aren't on screen. Like any recording, they live as long as the page. */
const kept = new Map<string, Finished>();
const forget = (chat: string) => { kept.delete(chat); retainActiveInput(kept, kept.size > 0, false); };
/** Its words go in the chat's draft as soon as they're there. */
function keep(chat: string, finished: Finished, save: SaveWords): void {
  finished.complete = false;
  kept.set(chat, finished);
  retainActiveInput(kept, true, false);
  if (finished.problem) return;
  finished.words().then(({ text }) => {
    const rest = wordsAfter(finished.placed, text);
    if (kept.get(chat) === finished && (!rest || save(chat, rest))) forget(chat);
  }, () => {
    // Nothing on screen would say so until they're back in that chat.
    if (kept.get(chat) === finished) toast.error('What you said in another chat isn’t text yet', { description: 'The recording is kept there. Open that chat to try again.' });
  });
}
/** The box someone is speaking into. There's one microphone on this page, and one place its words go. */
let speaking: { end: () => void } | null = null;
/** Stops listening, and to it. */
function dropRecognition(recognition: SpeechRecognition): void {
  recognition.onstart = recognition.onresult = recognition.onend = recognition.onerror = null;
  recognition.abort();
}
/** Puts words in the draft of a chat that isn't on screen. False when they couldn't be saved. */
type SaveWords = (chat: string, text: string) => boolean;

async function uploadRecording(sound: Blob, name: string, voiceModel: string, signal: AbortSignal): Promise<string> {
  const form = new FormData();
  form.append('file', sound, name);
  form.append('voiceModel', voiceModel);
  form.append('spoken', '1');
  const space = currentSpaceId();
  const answer = await api.upload<{ text?: string; error?: string }>(space ? `${spaceApiBase(space).replace(/^\/api/, '')}/transcribe` : '/transcribe', form, { signal });
  if (answer.error) throw new Error(answer.error);
  return answer.text ?? '';
}

interface Access { provider: VoiceProvider; mode: CaptureMode; reason: string | null; needsModel?: boolean }
const UNKNOWN: Access = { provider: null, mode: null, reason: null };
const NONE = { available: false, configured: false };

const hasWebSpeech = () => !!(window.SpeechRecognition || window.webkitSpeechRecognition);
/** What this browser can do, whatever the home offers. Recording needs a secure context (HTTPS or localhost). */
const canRecord = () => typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof window.MediaRecorder !== 'undefined';
const never = () => () => {};

/** What can be spoken to here, in this browser. `known`: there's an answer, or there won't be one. */
export function useProviderStatus({ watch }: { watch?: boolean } = {}): { status: ProviderStatus | null; known: boolean } {
  const serverSpeech = usePersonalServices();
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  const { data, isError } = useVoiceProviders({ enabled: serverSpeech, watch });
  const status = useMemo(() => {
    if (!inBrowser || (serverSpeech && !data)) return null;
    const web = { available: hasWebSpeech(), configured: hasWebSpeech() };
    return { local: NONE, groq: NONE, ...(serverSpeech ? data?.providers : {}), web };
  }, [inBrowser, serverSpeech, data]);
  return { status, known: !!status || (inBrowser && isError) };
}

/** How speech gets from this browser to a model, or why it can't. */
function accessTo(model: string, status: ProviderStatus | null, serverSpeech: boolean): Access {
  // Provider choice is a privacy boundary. A local choice must never start
  // browser/cloud recognition because the local service is unavailable.
  const selected = getVoiceProvider(model) as VoiceProvider;
  const insecure = 'Voice requires HTTPS. Access this site over https:// (e.g. via Tailscale Serve) to enable the mic.';
  if (selected === 'local' || selected === 'groq') {
    const no = (reason: string, needsModel = false): Access => ({ provider: selected, mode: null, reason, needsModel });
    // First what no model would change: this page can't use a microphone.
    if (!canRecord() && !canCapture()) return no(window.isSecureContext ? 'This browser does not support audio recording.' : insecure);
    const downloaded = selected === 'local' ? status?.local.managedModels : undefined;
    const needsModel = selected === 'local' && !!status?.local.setup;
    if (downloaded?.length && !downloaded.includes(model)) return no(`${VOICE_MODEL_MAP.get(model)?.label ?? 'That model'} isn’t downloaded. Download it in Voice settings, or choose a model you have.`, needsModel);
    const problem = selected === 'local' ? status?.local.modelProblems?.[model] : undefined;
    if (problem) return no(problem);
    if (!status?.[selected].available) return selected === 'local'
      ? no(status?.local.reason ?? 'Local speech is unavailable. Download a model or repair it in Voice settings, or choose another provider there.', needsModel)
      : no('Groq is unavailable. Configure its API key or choose another provider in Voice settings.');
    // Ri runs this model itself, so the sound can go to it as it's made.
    if (downloaded?.length && canCapture()) return { provider: selected, mode: 'live', reason: null };
    return canRecord() ? { provider: selected, mode: 'media-recorder', reason: null } : no('This browser does not support audio recording.');
  }
  if (selected === 'web' && hasWebSpeech()) return { provider: 'web', mode: 'web-speech', reason: null };
  // Nothing works, so say what to change.
  return { provider: null, mode: null, reason: !window.isSecureContext ? insecure
    : selected !== 'web' ? 'Choose an available speech provider in Voice settings.'
    : serverSpeech ? 'This browser does not support browser speech recognition. Choose another provider in Voice settings.'
    : 'This browser does not support speech recognition. Open this Team in a browser with speech recognition support.' };
}

/**
 * Whether this browser can be spoken to with what's set up now, for the
 * places that offer to set voice up. Null until that's known.
 */
export function useVoiceAccess(): { ready: boolean; reason: string | null; needsModel: boolean } | null {
  const serverSpeech = usePersonalServices();
  const { data: userState } = useUserState();
  const { status, known } = useProviderStatus();
  if (!known || userState === undefined) return null;
  const model = serverSpeech ? effectiveVoiceModel(userState.voiceModel, status?.local.managedModels) : 'web/speech-recognition';
  const { mode, reason, needsModel = false } = accessTo(model, status, serverSpeech);
  return { ready: mode !== null, reason, needsModel };
}

/**
 * `chat`: whose box this is. What's said in it stays with it. When the box
 * moves on before the words are there, `save` puts them in that chat's draft.
 * `leave` is called as it moves on, and says which are in the draft already.
 */
export function useVoiceInput(voiceModelOverride?: string, chat?: string, save?: SaveWords, leave?: () => string): UseVoiceInputReturn {
  const serverSpeech = usePersonalServices();
  const queryClient = useQueryClient();
  const { data: userState } = useUserState();
  const { status: providerStatus, known: answered } = useProviderStatus();
  // Also what they chose: the model, and whether what they say is sent by itself.
  const known = answered && userState !== undefined;
  const voiceModel = serverSpeech ? voiceModelOverride ?? effectiveVoiceModel(userState?.voiceModel, providerStatus?.local.managedModels) : 'web/speech-recognition';

  // Status lives in a ref (source of truth for async callbacks) AND state
  // (triggers re-renders). `setVoiceStatus` is the ONLY way to update —
  // the raw state setter is deliberately hidden via destructure rename.
  const statusRef = useRef<VoiceStatus>('idle');
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const [status, _unsafeSetStatus] = useState<VoiceStatus>('idle');
  const setVoiceStatus = useCallback((next: VoiceStatus) => {
    if (!mountedRef.current) return;
    retainActiveInput(statusRef, !['idle', 'error'].includes(next));
    statusRef.current = next;
    _unsafeSetStatus(next);
  }, []);

  const [said, setSaid] = useState<{ chat?: string; text: string }>({ text: '' });
  // Words that arrive as the box moves on aren't for the chat it moved to.
  const transcript = said.chat === chat ? said.text : '';
  const saveRef = useRef(save);
  const leaveRef = useRef(leave);
  const { provider, mode: captureMode, reason: unsupportedReason, needsModel = false } = useMemo(
    () => known ? accessTo(voiceModel, providerStatus, serverSpeech) : UNKNOWN, [known, voiceModel, providerStatus, serverSpeech]);
  const [error, setError] = useState<string | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [transcriptComplete, setTranscriptComplete] = useState(true);
  const [liveText, setLiveText] = useState('');
  const [wordsSince, setWordsSince] = useState(0);
  const [live, setLive] = useState<boolean | null>(null);
  const [nearLimit, setNearLimit] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [failedPartly, setFailedPartly] = useState(false);
  const isSupported = captureMode !== null;

  const captureRef = useRef<Pick<Capture, 'stop' | 'cancel'> | null>(null);
  const recordingRef = useRef<Recording | null>(null);
  const finishedRef = useRef<Finished | null>(null);
  const limitTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  /** Ends the recording under way, as Stop does. */
  const endRef = useRef<((ending?: string) => void) | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const voiceModelRef = useRef(voiceModel);
  useLayoutEffect(() => { saveRef.current = save; leaveRef.current = leave; voiceModelRef.current = voiceModel; });

  // Web Speech API refs (fallback)
  const recognitionRef = useRef<SpeechRecognition | null>(null);

  // Derived booleans — public API stays the same
  const isRecording = status === 'starting' || status === 'recording';
  const isTranscribing = status === 'transcribing';

  // Something may have been downloaded, or started, on another device.
  useEffect(() => {
    if (!serverSpeech) return;
    const onFocus = () => { if (needsModel) checkVoice(queryClient); else void queryClient.refetchQueries({ queryKey: VOICE_PROVIDERS_KEY, stale: true }); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [serverSpeech, needsModel, queryClient]);

  // A download takes minutes, and they may be doing something else by the end of it. Said once it's true.
  const lacked = useRef(false);
  useEffect(() => {
    if (lacked.current && provider === 'local' && captureMode) toast.success('Voice is ready. Use the microphone to speak.', { id: 'voice-ready' });
    lacked.current = needsModel;
  }, [needsModel, provider, captureMode]);

  // ─── Mic lifecycle helpers ──────────────────────────────────
  const stopMic = useCallback(() => {
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
    setStream(null);
  }, []);

  // Helper — reads status without triggering TS control-flow narrowing
  const getStatus = useCallback(() => statusRef.current, []);

  // Detach callbacks before stopping. MediaRecorder dispatches its final data
  // and stop events asynchronously, including after a component unmounts.
  const discardCapture = useCallback(() => {
    generationRef.current += 1;
    endRef.current = null; // It holds on to the recording.
    finishedRef.current?.drop();
    finishedRef.current = null;
    for (const timer of limitTimersRef.current.splice(0)) clearTimeout(timer);
    captureRef.current?.cancel();
    captureRef.current = null;
    recordingRef.current?.cancel();
    recordingRef.current = null;
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder) {
      recorder.onstop = null;
      recorder.ondataavailable = null;
      if (recorder.state !== 'inactive') recorder.stop();
    }
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) dropRecognition(recognition);
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
  }, []);

  // ─── From sound to words ────────────────────────────────────

  /** Waits for a finished recording's words. Keeps the recording if they can't be had. */
  const transcribe = useCallback(async (finished: Finished) => {
    const current = () => mountedRef.current && finishedRef.current === finished;
    finishedRef.current = finished;
    endRef.current = null;
    setVoiceStatus('transcribing');
    setFailed(null);
    try {
      const { text, ending, since = 0 } = await finished.words();
      if (!current()) return;
      finishedRef.current = null;
      setTranscriptComplete(finished.complete && !ending);
      const words = wordsAfter(finished.placed, text);
      setWordsSince(since);
      if (words) setSaid((prev) => ({ chat, text: prev.text && prev.chat === chat ? `${prev.text} ${words}` : words }));
      setError(ending ?? (text ? null : 'No words were heard. Check your microphone and try again.'));
      setLiveText('');
      setVoiceStatus('idle');
    } catch {
      if (!current()) return;
      setFailed(finished.problem);
      setFailedPartly(!!finished.seen());
      setLiveText('');
      setVoiceStatus('failed');
    }
  }, [chat, setVoiceStatus]);

  const retryRecording = useCallback(() => {
    const finished = finishedRef.current;
    if (!finished || getStatus() !== 'failed') return;
    // They chose this one, so its words are theirs to read before they're sent.
    finished.complete = false;
    void transcribe(finished);
  }, [transcribe, getStatus]);

  /** Ends a recording at the longest one can be, and says it's close. */
  const watchLimit = useCallback((end: () => void) => {
    limitTimersRef.current = [setTimeout(() => setNearLimit(true), LAST_MINUTE_MS), setTimeout(end, RECORDING_LIMIT_MS)];
  }, []);
  const unwatchLimit = useCallback(() => {
    for (const timer of limitTimersRef.current.splice(0)) clearTimeout(timer);
    setNearLimit(false);
  }, []);

  // ─── A model in Ri: the sound goes to it as it's made ───────

  /** Stops the microphone, then waits for the words. `ending` says why, when the person didn't stop it. */
  const finishLive = useCallback((ending?: string, problem?: Error) => {
    const capture = captureRef.current;
    const recording = recordingRef.current;
    if (!capture || !recording || getStatus() !== 'recording') return;
    captureRef.current = null;
    recordingRef.current = null;
    unwatchLimit();
    setStream(null);
    if (problem) capture.cancel();
    /** The words they watched appear are better than none, if all of it reads as silence. */
    const heard = (text: string, whole: boolean): Said => ({ text: text || recording.seen, since: recording.since, ending: ending ?? (whole && (text || !recording.seen) ? undefined : CUT_SHORT) });
    const said = async (): Promise<Said> => {
      if (problem) throw problem;
      // Whoever speaks next may already be speaking, into another box.
      const whole = await capture.stop(ending === ELSEWHERE);
      return heard(await recording.finish(), whole);
    };
    void transcribe(new Finished(
      said(),
      () => recording.retry().then((text) => heard(text, true)),
      () => { capture.cancel(); recording.cancel(); },
      () => recording.seen,
    ));
  }, [getStatus, unwatchLimit, transcribe]);

  const startLive = useCallback(async () => {
    if (getStatus() !== 'idle') return;
    const generation = ++generationRef.current;
    const current = () => mountedRef.current && generationRef.current === generation;
    const model = voiceModelRef.current;
    setVoiceStatus('starting');
    setError(null);
    setLiveText('');
    setLive(null);
    const starting = new AbortController();
    captureRef.current = { stop: async () => { starting.abort(); return true; }, cancel: () => starting.abort() };
    let recording: Recording | undefined;
    try {
      const capture = await startCapture({
        signal: starting.signal,
        onSound: (sound) => recording?.add(sound),
        onLost: () => finishLive('The microphone stopped. What you said until then is here.'),
      });
      if (!current()) { capture.cancel(); return; }
      captureRef.current = capture;
      recording = new Recording({
        model,
        client: voiceTRPCClient.voice,
        upload: (sound, signal) => uploadRecording(sound, 'recording.wav', model, signal),
        onText: (text, since) => { if (current()) { setLiveText(text); setWordsSince(since); } },
        onLive: (now) => { if (current()) setLive(now); },
        // Better now than after they've said it all. What they did say is kept.
        onProblem: (problem) => { if (current()) finishLive(undefined, problem); },
      });
      recordingRef.current = recording;
      endRef.current = finishLive;
      setStream(capture.stream);
      setVoiceStatus('recording');
      watchLimit(() => finishLive(LONGEST));
    } catch (problem) {
      if (!current()) return;
      captureRef.current?.cancel();
      captureRef.current = null;
      setVoiceStatus('idle');
      setError(microphoneProblem(problem));
    }
  }, [getStatus, setVoiceStatus, finishLive, watchLimit]);

  // ─── Groq, or a speech service of their own: record, then send it ──
  const startServerTranscription = useCallback(async () => {
    // Guard: only start from idle
    if (getStatus() !== 'idle') return;
    const generation = ++generationRef.current;
    const current = () => mountedRef.current && generationRef.current === generation;
    const selectedModel = voiceModelRef.current;
    setVoiceStatus('starting');
    setError(null);
    setLive(false);

    try {
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });

      // If cancelled/stopped during getUserMedia, clean up and bail
      if (!current() || getStatus() !== 'starting') {
        mic.getTracks().forEach(t => t.stop());
        return;
      }

      streamRef.current = mic;
      setStream(mic);

      const chunks: Blob[] = [];
      const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(mic, mimeType ? { mimeType } : undefined);
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };

      const over = new Promise<void>((resolve) => { recorder.onstop = () => resolve(); });
      const transcription = new AbortController();
      const send = async () => {
        await over;
        transcription.signal.throwIfAborted();
        const sound = new Blob(chunks, { type: recorder.mimeType });
        const extension = recorder.mimeType.includes('mp4') ? 'm4a' : recorder.mimeType.includes('ogg') ? 'ogg' : 'webm';
        return sound.size ? uploadRecording(sound, `recording.${extension}`, selectedModel, transcription.signal) : '';
      };
      /** `ending` says why it's over, when the person didn't stop it. */
      const finish = (ending?: string) => {
        if (!current() || getStatus() !== 'recording') return;
        mediaRecorderRef.current = null;
        streamRef.current = null; // The recorder still needs it for a moment. It's turned off below.
        setStream(null);
        unwatchLimit();
        const stop = () => { if (recorder.state !== 'inactive') recorder.stop(); };
        let flushed: ReturnType<typeof setTimeout> | undefined;
        if (ending === ELSEWHERE) stop();
        else if (recorder.state === 'recording') {
          // Flush buffered audio, then stop once it has come through.
          recorder.requestData();
          flushed = setTimeout(stop, 500);
        }
        void over.then(() => mic.getTracks().forEach((track) => track.stop()));
        void transcribe(new Finished(
          send().then((text) => ({ text, ending })),
          () => send().then((text) => ({ text })),
          () => { transcription.abort(); clearTimeout(flushed); stop(); mic.getTracks().forEach((track) => track.stop()); },
        ));
      };
      endRef.current = finish;
      // Not from Stop: the microphone went away.
      void over.then(() => finish('The recording stopped by itself. What you said until then is here.'));

      recorder.start(250);
      setVoiceStatus('recording');
      watchLimit(() => finish(LONGEST));
    } catch (err) {
      if (!current()) return;
      stopMic();
      setVoiceStatus('idle');
      setError(microphoneProblem(err));
    }
  }, [stopMic, setVoiceStatus, getStatus, transcribe, watchLimit, unwatchLimit]);

  // Cancel both recording and transcription. A late result cannot append to a
  // newer recording or change its lifecycle state.
  // Handles both server-side (MediaRecorder) and Web Speech paths.
  const cancelRecording = useCallback(() => {
    // What it said was about something that's over.
    setError(null);
    if (getStatus() === 'idle') return;
    discardCapture();
    setStream(null);
    setLiveText('');
    setNearLimit(false);
    setFailed(null);
    setVoiceStatus('idle');
  }, [discardCapture, setVoiceStatus, setFailed, getStatus]);

  // ─── Web Speech API fallback ─────────────────────────────

  const startWeb = useCallback(() => {
    if (getStatus() !== 'idle') return;
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) return;
    const generation = ++generationRef.current;
    const current = () => mountedRef.current && generationRef.current === generation;

    setError(null);
    setLive(false);
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = navigator.language || 'en-US';

    // Final results are kept by index (a result can be delivered again as it
    // settles) and published only when recognition ends, so a draft or
    // auto-send gets the whole transcript once, never a piece of it.
    const results: string[] = [];
    recognition.onresult = (event: SpeechRecognitionEvent) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        if (event.results[i].isFinal) results[i] = event.results[i][0].transcript.trim();
      }
    };

    // Ends after Stop, on its own after a long silence, or with a problem.
    // Any way, the words so far are the transcript, but only Stop means the
    // person is done.
    const over = new Promise<string | undefined>((resolve) => {
      recognition.onend = () => resolve(undefined);
      recognition.onerror = (event: Event) => {
        const code = (event as Event & { error?: string }).error;
        console.error('[Voice] Web Speech error:', event);
        resolve(code === 'not-allowed' || code === 'service-not-allowed' ? microphoneProblem(new DOMException('', 'NotAllowedError'))
          : code === 'no-speech' ? 'No words were heard. Check your microphone and try again.'
          : code === 'network' ? 'Your browser couldn’t reach its speech service.'
          : 'Your browser’s speech recognition stopped working.');
      };
    });
    const finish = (byItself: boolean, ending?: string) => {
      if (!current() || !['starting', 'recording'].includes(getStatus())) return;
      recognitionRef.current = null;
      unwatchLimit();
      // The browser's last results arrive before its end.
      if (!byItself) recognition.stop();
      const words = over.then((problem) => {
        const text = results.filter(Boolean).join(' ');
        const why = problem ?? (byItself ? 'Your browser stopped listening.' : undefined);
        return { text, ending: text ? ending ?? (why && `${why} What you said until then is here.`) : problem };
      });
      void transcribe(new Finished(words, () => words, () => dropRecognition(recognition)));
    };
    void over.then(() => finish(true));
    endRef.current = (ending) => finish(false, ending);

    // It may be asking whether it can use the microphone until then.
    recognition.onstart = () => {
      if (!current() || getStatus() !== 'starting') return;
      setVoiceStatus('recording');
      watchLimit(() => finish(false, LONGEST));
    };
    recognitionRef.current = recognition;
    setVoiceStatus('starting');
    try { recognition.start(); }
    catch { recognitionRef.current = null; setError('Could not start browser speech recognition'); setVoiceStatus('idle'); }
  }, [setVoiceStatus, getStatus, transcribe, watchLimit, unwatchLimit]);

  // ─── Unified controls ────────────────────────────────────

  /** How another box ends what's being said in this one. Its words come here, to be read before they're sent. */
  const box = useRef({ end: () => {} });
  useLayoutEffect(() => {
    box.current.end = () => { if (getStatus() === 'starting') cancelRecording(); else if (getStatus() === 'recording') endRef.current?.(ELSEWHERE); };
  }, [getStatus, cancelRecording]);

  const startRecording = useCallback(() => {
    if (!captureMode || getStatus() !== 'idle') return;
    if (speaking !== box.current) speaking?.end();
    speaking = box.current;
    if (provider === 'web') {
      startWeb();
    } else if (captureMode === 'live') {
      void startLive();
    } else if (provider) {
      void startServerTranscription();
    }
  }, [provider, captureMode, getStatus, startServerTranscription, startLive, startWeb]);

  const stopRecording = useCallback(() => {
    // Nothing has been said yet.
    if (getStatus() === 'starting') { cancelRecording(); return; }
    endRef.current?.();
  }, [cancelRecording, getStatus]);

  // Small, and only once for the page.
  useEffect(() => { if (captureMode === 'live') void loadCapture().catch(() => {}); }, [captureMode]);

  const prepare = useCallback(() => {
    if (captureMode !== 'live' || getStatus() !== 'idle' || Date.now() - preparedAt < PREPARE_EVERY_MS) return;
    preparedAt = Date.now();
    // Only a head start. If it can't be had, recording says why.
    void voiceTRPCClient.voice.prepare.mutate({ model: voiceModelRef.current }).catch(() => {});
  }, [captureMode, getStatus]);

  const toggleRecording = useCallback(() => {
    if (isRecording) {
      stopRecording();
    } else {
      startRecording();
    }
  }, [isRecording, startRecording, stopRecording]);

  const setTranscript = useCallback((text: string) => setSaid({ chat, text }), [chat]);
  const clearTranscript = useCallback(() => setTranscript(''), [setTranscript]);
  const clearError = useCallback(() => setError(null), []);

  useLayoutEffect(() => { mountedRef.current = true; }, []);
  // A box moves from chat to chat, and closes with the view it's in. That ends
  // what's being said, as Stop does: a microphone is never on out of sight, and
  // nothing said is lost. The words wait for their chat, in its draft once they
  // are there, and are read before they're sent. The editor swaps drafts in the
  // same step, so no words can arrive in between and be lost.
  useLayoutEffect(() => {
    const waiting = chat && kept.get(chat);
    if (waiting) {
      forget(chat);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- A kept recording comes back to its box in the step the editor swaps drafts.
      if (waiting.problem) { finishedRef.current = waiting; setFailed(waiting.problem); setFailedPartly(!!waiting.seen()); setVoiceStatus('failed'); }
      else void transcribe(waiting);
    }
    return () => {
      if (chat && saveRef.current && getStatus() === 'recording') endRef.current?.();
      const finished = finishedRef.current;
      const placed = leaveRef.current?.();
      if (chat && finished && saveRef.current) {
        finishedRef.current = null; // So it isn't dropped with the rest.
        if (placed && !finished.placed) finished.placed = placed;
        keep(chat, finished, saveRef.current);
      }
      cancelRecording();
    };
  }, [chat, cancelRecording, getStatus, setVoiceStatus, transcribe]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- The words are saved in another chat's draft first, and only then let go.
    if (said.text && said.chat && said.chat !== chat && saveRef.current?.(said.chat, said.text)) setSaid({ text: '' });
  }, [said, chat]);

  // Cleanup on unmount
  useEffect(() => {
    const held = box.current;
    return () => {
      mountedRef.current = false;
      discardCapture();
      if (speaking === held) speaking = null;
      statusRef.current = 'idle';
      retainActiveInput(statusRef, false);
    };
  }, [discardCapture]);

  return {
    isRecording,
    isStarting: status === 'starting',
    isTranscribing,
    transcript,
    transcriptComplete,
    liveText,
    wordsSince,
    live,
    wordsLater: status !== 'recording' || live !== false ? null : liveText ? 'Still recording. The rest of your words come when you stop.' : 'Recording. Your words come when you stop.',
    nearLimit,
    failed,
    failedPartly,
    retryRecording,
    prepare,
    clearTranscript,
    clearError,
    setTranscript,
    provider,
    isSupported,
    captureMode,
    unsupportedReason,
    needsModel,
    startRecording,
    stopRecording,
    toggleRecording,
    cancelRecording,
    stream,
    error,
    providerStatus,
  };
}

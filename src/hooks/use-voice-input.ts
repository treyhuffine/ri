'use client';

import { usePersonalServices } from '@/components/home/use-personal-services';
import { currentSpaceId, spaceApiBase } from '@/lib/spaces/document';
import { trpc, trpcClient, voiceTRPCClient } from '@/lib/trpc/client';

import { effectiveVoiceModel, getVoiceProvider, VOICE_MODEL_MAP } from '@/constants/voice-models';
import { useUserState } from '@/hooks/use-user-state';
import { api, apiErrorText } from '@/lib/api/client';
import { retainActiveInput } from '@/lib/client/active-input';
import { canCapture, loadCapture, microphoneProblem, startCapture, type Capture } from '@/lib/voice/capture';
import { MAX_RECORDING_SECONDS } from '@/lib/voice/contract';
import { Recording } from '@/lib/voice/recording';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';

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
//   idle → starting → recording → stopping → transcribing → idle, or → failed
// `stopping` is the moment after Stop: the microphone handing over its last
// sound, or the browser finishing recognition. It reads as transcribing, so
// nothing looks idle between Stop and the transcript. `failed` holds the
// recording until the person tries it again or discards it. Cancel works
// from every state and ends in idle with nothing published.
type VoiceStatus = 'idle' | 'starting' | 'recording' | 'stopping' | 'transcribing' | 'failed';

export interface ProviderStatus {
  local: { available: boolean; configured: boolean; managedModels?: string[]; modelProblems?: Record<string, string>; reason?: string };
  groq: { available: boolean; configured: boolean };
  web: { available: boolean; configured: boolean };
}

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
  /** Whether this recording's words come while the person speaks. Null until that's known. */
  live: boolean | null;
  /** While recording: words aren't coming, or have stopped coming, until the person stops. Says so, or null. */
  wordsLater: string | null;
  /** Under a minute is left of the longest a recording can be. */
  nearLimit: boolean;
  /** Why the last recording couldn't be transcribed. It's kept until `retryRecording` or `cancelRecording`. */
  failed: string | null;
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
  /** Provider availability status (from GET /api/transcribe) */
  providerStatus: ProviderStatus | null;
}

/**
 * One provider probe for every composer on the page, reused for a minute.
 * Each composer probed on its own, twice as its voice model loaded, and on a
 * plain-HTTP connection those probes queued behind the page's streams
 * (gate B finding).
 */
const PROVIDERS_KEY = trpc.transcribe.status.queryKey({});
const PROVIDERS_FRESH_MS = 60_000;
const RECORDING_LIMIT_MS = MAX_RECORDING_SECONDS * 1000;
const LAST_MINUTE_MS = RECORDING_LIMIT_MS - 60_000;
/** How often getting the model ready is worth asking for. It stays ready for five minutes. */
const PREPARE_EVERY_MS = 60_000;
let preparedAt = 0;

/** A finished recording that isn't text yet. `problem`: why not, once it's been tried. */
interface Kept { again: (signal: AbortSignal) => Promise<string>; recording: Recording | null; problem: string | null }
/** The ones said in chats that aren't on screen. Like any recording, they live as long as the page. */
const kept = new Map<string, Kept>();

/** Why a recording couldn't be transcribed, for the person. */
const problemText = (problem: unknown) => problem instanceof TypeError ? 'Ri couldn’t be reached.' : apiErrorText(problem);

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

/** `chat`: whose box this is. A finished recording stays with its chat until it's text. */
export function useVoiceInput(voiceModelOverride?: string, chat?: string): UseVoiceInputReturn {
  const serverSpeech = usePersonalServices();
  const queryClient = useQueryClient();
  const { data: userState } = useUserState();
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(null);
  const voiceModel = serverSpeech ? voiceModelOverride ?? effectiveVoiceModel(userState?.voiceModel, providerStatus?.local.managedModels) : 'web/speech-recognition';

  // Status lives in a ref (source of truth for async callbacks) AND state
  // (triggers re-renders). `setVoiceStatus` is the ONLY way to update —
  // the raw state setter is deliberately hidden via destructure rename.
  const statusRef = useRef<VoiceStatus>('idle');
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const transcriptionRef = useRef<AbortController | null>(null);
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [status, _unsafeSetStatus] = useState<VoiceStatus>('idle');
  const setVoiceStatus = useCallback((next: VoiceStatus) => {
    if (!mountedRef.current) return;
    retainActiveInput(statusRef, !['idle', 'error'].includes(next));
    statusRef.current = next;
    _unsafeSetStatus(next);
  }, []);

  const [transcript, setTranscript] = useState('');
  const [provider, setProvider] = useState<VoiceProvider>(null);
  const [captureMode, setCaptureMode] = useState<CaptureMode>(null);
  const [unsupportedReason, setUnsupportedReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [transcriptComplete, setTranscriptComplete] = useState(true);
  const [liveText, setLiveText] = useState('');
  const [live, setLive] = useState<boolean | null>(null);
  const [nearLimit, setNearLimit] = useState(false);
  const [failed, showFailed] = useState<string | null>(null);
  const failedRef = useRef<string | null>(null);
  const setFailed = useCallback((problem: string | null) => { failedRef.current = problem; showFailed(problem); }, []);
  const isSupported = captureMode !== null;

  const captureRef = useRef<Pick<Capture, 'stop' | 'cancel'> | null>(null);
  const recordingRef = useRef<Recording | null>(null);
  /** Transcribes the finished recording that's kept, once more. */
  const retryRef = useRef<((signal: AbortSignal) => Promise<string>) | null>(null);
  const limitTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const voiceModelRef = useRef(voiceModel);
  voiceModelRef.current = voiceModel;

  // Web Speech API refs (fallback)
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  /** This recognition's final results by index, published together when it ends. */
  const webResultsRef = useRef<string[]>([]);

  // Derived booleans — public API stays the same
  const isRecording = status === 'starting' || status === 'recording';
  const isTranscribing = status === 'stopping' || status === 'transcribing';

  // Probe provider availability on mount
  useEffect(() => {
    let cancelled = false;
    let probeGeneration = 0;

    // Capability detection — what the *browser* can do, independent of server providers.
    // getUserMedia requires a secure context (HTTPS or localhost). `capture` on a file
    // input does NOT, so it's our fallback for mobile-over-LAN-HTTP.
    const hasMediaRecorder =
      typeof navigator !== 'undefined' &&
      !!navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function' &&
      typeof window.MediaRecorder !== 'undefined';
    const hasWebSpeech =
      typeof window !== 'undefined' &&
      !!(window.SpeechRecognition || window.webkitSpeechRecognition);
    const isInsecureContext =
      typeof window !== 'undefined' && !window.isSecureContext;

    function resolve(status: ProviderStatus | null): {
      provider: VoiceProvider;
      mode: CaptureMode;
      reason: string | null;
    } {
      // Provider choice is a privacy boundary. A local choice must never start
      // browser/cloud recognition because the local service is unavailable.
      const selected = voiceModelRef.current
        ? (getVoiceProvider(voiceModelRef.current) as VoiceProvider)
        : null;
      if (selected === 'local' || selected === 'groq') {
        const downloaded = selected === 'local' ? status?.local.managedModels : undefined;
        if (downloaded?.length && !downloaded.includes(voiceModelRef.current)) return {
          provider: selected, mode: null,
          reason: `${VOICE_MODEL_MAP.get(voiceModelRef.current)?.label ?? 'That model'} isn’t downloaded. Download it in Voice settings, or choose a model you have.`,
        };
        const problem = selected === 'local' ? status?.local.modelProblems?.[voiceModelRef.current] : undefined;
        if (problem) return { provider: selected, mode: null, reason: problem };
        if (!status?.[selected]?.available) return {
          provider: selected, mode: null,
          reason: selected === 'local'
            ? status?.local.reason ?? 'Local speech is unavailable. Download a model or repair it in Voice settings, or choose another provider there.'
            : 'Groq is unavailable. Configure its API key or choose another provider in Voice settings.',
        };
        // Ri runs this model itself, so the sound can go to it as it's made.
        if (downloaded?.length && canCapture()) return { provider: selected, mode: 'live', reason: null };
        if (hasMediaRecorder) {
          return { provider: selected, mode: 'media-recorder', reason: null };
        }
        // Server is ready but the browser can't capture audio (insecure origin).
        return {
          provider: selected,
          mode: null,
          reason: isInsecureContext
            ? 'Voice requires HTTPS. Access this site over https:// (e.g. via Tailscale Serve) to enable the mic.'
            : 'This browser does not support audio recording.',
        };
      }

      if (selected === 'web' && hasWebSpeech) {
        return { provider: 'web', mode: 'web-speech', reason: null };
      }

      // Nothing works — diagnose which constraint to surface.
      if (isInsecureContext) {
        return {
          provider: null,
          mode: null,
          reason:
            'Voice requires HTTPS. Access this site over https:// (e.g. via Tailscale Serve) to enable the mic.',
        };
      }
      return {
        provider: null,
        mode: null,
        reason:
          selected === 'web'
            ? serverSpeech ? 'This browser does not support browser speech recognition. Choose another provider in Voice settings.' : 'This browser does not support speech recognition. Open this Team in a browser with speech recognition support.'
            : 'Choose an available speech provider in Voice settings.',
      };
    }

    async function probe(fresh = false) {
      const generation = ++probeGeneration;
      let status: ProviderStatus | null = null;
      try {
        const data = serverSpeech ? await queryClient.fetchQuery({
          queryKey: PROVIDERS_KEY,
          queryFn: () => trpcClient.transcribe.status.query({}),
          // Cached across mounts, and fresh when the providers just changed.
          staleTime: fresh ? 0 : PROVIDERS_FRESH_MS,
        }) : { providers: { local: { available: false, configured: false }, groq: { available: false, configured: false } } };
        if (cancelled || generation !== probeGeneration) return;
        status = { ...data.providers, web: { available: hasWebSpeech, configured: hasWebSpeech } };
        // Before `resolve` below reads it: without a choice, the model is one that's downloaded.
        if (serverSpeech) voiceModelRef.current = voiceModelOverride ?? effectiveVoiceModel(userState?.voiceModel, status.local.managedModels);
        setProviderStatus(status);
      } catch {
        // Probe failed — fall through with null status; resolve() handles it.
      }
      if (cancelled || generation !== probeGeneration) return;

      const { provider: p, mode, reason } = resolve(status);
      setProvider(p);
      setCaptureMode(mode);
      setUnsupportedReason(reason);
    }

    const onFocus = () => void probe();
    const onProvidersChanged = () => void probe(true);
    void probe();
    window.addEventListener('focus', onFocus);
    window.addEventListener('ri:voice-providers-changed', onProvidersChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('ri:voice-providers-changed', onProvidersChanged);
    };
  }, [voiceModel, voiceModelOverride, userState?.voiceModel, queryClient, serverSpeech]);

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
    transcriptionRef.current?.abort();
    transcriptionRef.current = null;
    for (const timer of limitTimersRef.current.splice(0)) clearTimeout(timer);
    captureRef.current?.cancel();
    captureRef.current = null;
    recordingRef.current?.cancel();
    recordingRef.current = null;
    retryRef.current = null;
    if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
    stopTimerRef.current = null;
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder) {
      recorder.onstop = null;
      recorder.ondataavailable = null;
      if (recorder.state !== 'inactive') recorder.stop();
    }
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      recognition.onresult = null;
      recognition.onend = null;
      recognition.onerror = null;
      recognition.abort();
    }
    webResultsRef.current = [];
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
  }, []);

  // ─── From sound to words ────────────────────────────────────

  /** Waits for a finished recording's words. Keeps the recording if they can't be had. */
  const transcribe = useCallback(async (work: (signal: AbortSignal) => Promise<string>, again: (signal: AbortSignal) => Promise<string>, complete: boolean, ending?: string) => {
    const generation = generationRef.current;
    const current = () => mountedRef.current && generationRef.current === generation;
    setVoiceStatus('transcribing');
    setFailed(null);
    const transcription = new AbortController();
    transcriptionRef.current = transcription;
    retryRef.current = again;
    try {
      const text = await work(transcription.signal);
      if (!current()) return;
      recordingRef.current = null;
      retryRef.current = null;
      setTranscriptComplete(complete);
      if (text) setTranscript(prev => prev ? `${prev} ${text}` : text);
      setError(ending ?? (text ? null : 'No words were heard. Check your microphone and try again.'));
      setVoiceStatus('idle');
    } catch (problem) {
      if (!current()) return;
      setFailed(problemText(problem));
      setVoiceStatus('failed');
    } finally {
      if (transcriptionRef.current === transcription) transcriptionRef.current = null;
      if (current()) setLiveText('');
    }
  }, [setVoiceStatus, setFailed]);

  const retryRecording = useCallback(() => {
    const again = retryRef.current;
    // They chose this one, so its words are theirs to read before they're sent.
    if (again && getStatus() === 'failed') void transcribe(again, again, false);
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
  const finishLive = useCallback(async (ending?: string) => {
    const capture = captureRef.current;
    const recording = recordingRef.current;
    if (!capture || !recording || getStatus() !== 'recording') return;
    const generation = generationRef.current;
    setVoiceStatus('stopping');
    unwatchLimit();
    await capture.stop();
    if (generationRef.current !== generation) return;
    captureRef.current = null;
    setStream(null);
    void transcribe(() => recording.finish(), () => recording.retry(), !ending, ending);
  }, [getStatus, setVoiceStatus, unwatchLimit, transcribe]);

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
    captureRef.current = { stop: async () => starting.abort(), cancel: () => starting.abort() };
    let recording: Recording | undefined;
    try {
      const capture = await startCapture({
        signal: starting.signal,
        onSound: (sound) => recordingRef.current?.add(sound),
        onLost: () => void finishLive('The microphone stopped. What you said until then is here.'),
      });
      if (!current()) { capture.cancel(); return; }
      captureRef.current = capture;
      recording = new Recording({
        model,
        client: voiceTRPCClient.voice,
        upload: (sound, signal) => uploadRecording(sound, 'recording.wav', model, signal),
        onText: (text) => { if (current()) setLiveText(text); },
        onLive: (now) => { if (current()) setLive(now); },
        onProblem: (problem) => {
          // Better now than after they've said it all. What they did say is kept.
          if (!current() || getStatus() !== 'recording') return;
          captureRef.current?.cancel();
          captureRef.current = null;
          unwatchLimit();
          setStream(null);
          setLiveText('');
          retryRef.current = () => recording!.retry();
          setFailed(problemText(problem));
          setVoiceStatus('failed');
        },
      });
      recordingRef.current = recording;
      setStream(capture.stream);
      setVoiceStatus('recording');
      watchLimit(() => void finishLive(`That’s ${MAX_RECORDING_SECONDS / 60} minutes, the longest a recording can be. Start another to say more.`));
    } catch (problem) {
      if (!current()) return;
      captureRef.current?.cancel();
      captureRef.current = null;
      setVoiceStatus('idle');
      setError(microphoneProblem(problem));
    }
  }, [getStatus, setVoiceStatus, setFailed, finishLive, watchLimit, unwatchLimit]);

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

      recorder.ondataavailable = (e) => {
        if (current() && e.data.size > 0) chunks.push(e.data);
      };

      recorder.onstop = () => {
        if (!current()) return;
        const blob = new Blob(chunks, { type: recorder.mimeType });
        chunks.length = 0;
        mediaRecorderRef.current = null;
        if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
        stopTimerRef.current = null;
        unwatchLimit();
        // Not from Stop: the microphone went away, or the time was up.
        const complete = getStatus() === 'stopping';

        // Kill the mic — we own it, not LiveWaveform
        stopMic();

        // stopping → transcribe. A cancel never gets here: it detaches this
        // handler before the recorder stops.
        if (blob.size === 0) {
          setVoiceStatus('idle');
          return;
        }
        const extension = recorder.mimeType.includes('mp4') ? 'm4a' : recorder.mimeType.includes('ogg') ? 'ogg' : 'webm';
        const work = (signal: AbortSignal) => uploadRecording(blob, `recording.${extension}`, selectedModel, signal);
        void transcribe(work, work, complete, complete ? undefined : 'The recording stopped by itself. What you said until then is here.');
      };

      recorder.start(250);
      setVoiceStatus('recording');
      watchLimit(() => { if (recorder.state === 'recording') recorder.stop(); });
    } catch (err) {
      if (!current()) return;
      stopMic();
      setVoiceStatus('idle');
      setError(microphoneProblem(err));
    }
  }, [stopMic, setVoiceStatus, getStatus, transcribe, watchLimit, unwatchLimit]);

  const stopServerTranscription = useCallback(() => {
    if (getStatus() !== 'recording') return;
    setVoiceStatus('stopping');

    const recorder = mediaRecorderRef.current;
    if (recorder?.state === 'recording') {
      // Flush buffered audio, then stop after pipeline drains
      recorder.requestData();
      // Capture this specific recorder — don't use the ref in the timeout,
      // or a quick start→stop→start could stop the wrong recorder
      stopTimerRef.current = setTimeout(() => {
        stopTimerRef.current = null;
        if (recorder.state === 'recording') {
          recorder.stop();
        }
      }, 500);
    } else {
      stopMic();
      setVoiceStatus('idle');
    }
  }, [stopMic, setVoiceStatus, getStatus]);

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
    if (recognitionRef.current) recognitionRef.current.abort();

    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = 'en-US';

    webResultsRef.current = [];

    // Final results are kept by index (a result can be delivered again as it
    // settles) and published only when recognition ends, so a draft or
    // auto-send gets the whole transcript once, never a piece of it.
    recognition.onresult = (event: SpeechRecognitionEvent) => {
      if (!current()) return;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        if (event.results[i].isFinal) webResultsRef.current[i] = event.results[i][0].transcript.trim();
      }
    };

    // Ends after Stop, on its own after a long silence, or with a problem.
    // Any way, the words so far are the transcript, but only Stop means the
    // person is done.
    const end = (problem?: string) => {
      recognition.onresult = null;
      recognition.onend = null;
      recognition.onerror = null;
      recognitionRef.current = null;
      const text = webResultsRef.current.filter(Boolean).join(' ');
      webResultsRef.current = [];
      const complete = !problem && getStatus() === 'stopping';
      setTranscriptComplete(complete);
      if (text) setTranscript(prev => prev ? `${prev} ${text}` : text);
      if (text && !complete) setError(`${problem ?? 'Your browser stopped listening.'} What you said until then is here.`);
      else if (problem) setError(problem);
      setVoiceStatus('idle');
    };
    recognition.onend = () => { if (current()) end(); };

    recognition.onerror = (event: Event) => {
      if (!current()) return;
      // abort() fires an 'aborted' error — that's intentional cancel, not a real error
      const code = (event as Event & { error?: string }).error;
      if (code === 'aborted') return;
      console.error('[Voice] Web Speech error:', event);
      end(code === 'not-allowed' || code === 'service-not-allowed' ? microphoneProblem(new DOMException('', 'NotAllowedError'))
        : code === 'no-speech' ? 'No words were heard. Check your microphone and try again.'
        : code === 'network' ? 'Your browser couldn’t reach its speech service.'
        : 'Your browser’s speech recognition stopped working.');
    };

    recognitionRef.current = recognition;
    try { recognition.start(); setVoiceStatus('recording'); }
    catch { recognitionRef.current = null; setError('Could not start browser speech recognition'); setVoiceStatus('idle'); }
  }, [setVoiceStatus, getStatus]);

  // Stop listening and wait for the browser's last results. They arrive
  // before its end event, which publishes the transcript.
  const stopWeb = useCallback(() => {
    const recognition = recognitionRef.current;
    if (!recognition || getStatus() !== 'recording') return;
    setVoiceStatus('stopping');
    recognition.stop();
  }, [setVoiceStatus, getStatus]);

  // ─── Unified controls ────────────────────────────────────

  const startRecording = useCallback(() => {
    if (!captureMode) return;
    if (provider === 'web') {
      startWeb();
    } else if (captureMode === 'live') {
      void startLive();
    } else if (provider) {
      void startServerTranscription();
    }
  }, [provider, captureMode, startServerTranscription, startLive, startWeb]);

  const stopRecording = useCallback(() => {
    // Nothing has been said yet.
    if (getStatus() === 'starting') { cancelRecording(); return; }
    if (recognitionRef.current) {
      stopWeb();
    } else if (captureRef.current) {
      void finishLive();
    } else {
      stopServerTranscription();
    }
  }, [stopServerTranscription, finishLive, stopWeb, cancelRecording, getStatus]);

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

  const clearTranscript = useCallback(() => setTranscript(''), []);
  const clearError = useCallback(() => setError(null), []);

  useEffect(() => { mountedRef.current = true; }, []);
  // A box moves from chat to chat, and closes with the view it's in. That ends
  // what's being said. What was already finished waits for its chat to come
  // back, and is read before it's sent. Declared before the cleanup below, so
  // it goes first when the box closes.
  useEffect(() => {
    const waiting = chat && kept.get(chat);
    if (waiting) {
      kept.delete(chat);
      recordingRef.current = waiting.recording;
      retryRef.current = waiting.again;
      if (waiting.problem) { setFailed(waiting.problem); setVoiceStatus('failed'); }
      else void transcribe(waiting.again, waiting.again, false);
      retainActiveInput(kept, kept.size > 0);
    }
    return () => {
      const again = retryRef.current;
      if (chat && again && ['transcribing', 'failed'].includes(getStatus())) {
        kept.set(chat, { again, recording: recordingRef.current, problem: failedRef.current });
        recordingRef.current = null; // So it isn't dropped with the rest.
        retainActiveInput(kept, true);
      }
      cancelRecording();
    };
  }, [chat, cancelRecording, getStatus, setFailed, setVoiceStatus, transcribe]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      mountedRef.current = false;
      discardCapture();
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
    live,
    wordsLater: status !== 'recording' || live !== false ? null : liveText ? 'Still recording. The rest of your words come when you stop.' : 'Recording. Your words come when you stop.',
    nearLimit,
    failed,
    retryRecording,
    prepare,
    clearTranscript,
    clearError,
    setTranscript,
    provider,
    isSupported,
    captureMode,
    unsupportedReason,
    startRecording,
    stopRecording,
    toggleRecording,
    cancelRecording,
    stream,
    error,
    providerStatus,
  };
}

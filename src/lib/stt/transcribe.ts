/**
 * Shared speech-to-text transcription logic.
 *
 * Used by both `/api/transcribe` (browser voice input) and
 * `/api/capture` (automation / iOS Shortcuts).
 *
 * Providers: local (a Parakeet model Ri runs itself, or the person's own
 * service) and Groq, plus the browser's own Web Speech API on the client.
 * Live dictation with a local model doesn't come through here but through
 * src/lib/voice/listen.ts.
 */

import { assertPersonalCapability } from '@/lib/home/authority';
import { managedSpeech, speechPreferences, spell, type ManagedSpeechStatus } from './managed/manager';
import { effectiveVoiceModel, getVoiceProvider, getVoiceModelName, isKnownVoiceModel } from '@/constants/voice-models';

const LOCAL_STT_URL = process.env.LOCAL_SPEECH_TO_TEXT_URL ?? 'http://localhost:5092';
const GROQ_API_KEY = process.env.GROQ_API_KEY;

// ─── Provider health ─────────────────────────────────────────

export async function isLocalAvailable(): Promise<boolean> {
  assertPersonalCapability('Speech service discovery');
  return speechPreferences().enabled ? canTranscribe(managedSpeech().status()) : ownServiceAnswers();
}
const canTranscribe = (speech: ManagedSpeechStatus) => speech.helperAvailable && speech.models.some((model) => model.installed && !model.error);
async function ownServiceAnswers(): Promise<boolean> {
  try {
    const res = await fetch(`${LOCAL_STT_URL}/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Speech in Ri, for whoever wants to speak. How the person spells things is for the page that manages it. */
export type SpeechSetup = Omit<ManagedSpeechStatus, 'spellings'>;

export interface ProviderStatus {
  /**
   * `managedModels`: Ri runs local speech itself, with these models downloaded. Absent when it's the person's own
   * service. `modelProblems`: why one of them can't be used. `setup`: a download is all it can take to speak, and
   * this is how far it is. In the same answer as the rest, so a finished download and a working microphone are
   * never two different moments.
   */
  local: { available: boolean; configured: boolean; setup?: SpeechSetup; managedModels?: string[]; modelProblems?: Record<string, string>; reason?: string };
  groq: { available: boolean; configured: boolean };
  web: { available: boolean; configured: boolean };
}

export async function getProviderStatus(): Promise<ProviderStatus> {
  assertPersonalCapability('Speech service discovery');
  const answers = !speechPreferences().enabled && await ownServiceAnswers();
  // One look at speech in Ri, after any waiting.
  const { enabled } = speechPreferences();
  const status = managedSpeech().status();
  const available = enabled ? canTranscribe(status) : answers;
  // Someone who set up their own service wants that one back, not a download.
  const ownService = !enabled && !!process.env.LOCAL_SPEECH_TO_TEXT_URL;
  const reason = available ? undefined : ownService ? 'Your own speech service isn’t answering. Start it, or download a model in Voice settings.' : status.unavailable;
  const setup: SpeechSetup & Partial<ManagedSpeechStatus> = { ...status };
  delete setup.spellings;
  return {
    local: { available, configured: true, ...(status.helperAvailable && !ownService ? { setup } : {}), ...(reason ? { reason } : {}), ...(enabled ? managedStatus(status) : {}) },
    groq: { available: !!GROQ_API_KEY, configured: !!GROQ_API_KEY },
    // Only the client can establish its browser recognition capability.
    web: { available: false, configured: false },
  };
}

function managedStatus(status: ManagedSpeechStatus) {
  const reason = status.needsNewModel ? 'Ri has a new speech engine. Download a model in Voice settings to keep using local speech.' : status.error;
  const here = status.models.filter((model) => model.installed);
  return {
    managedModels: here.map((model) => model.id),
    modelProblems: Object.fromEntries(here.flatMap((model) => (model.error ? [[model.id, model.error]] : []))),
    ...(reason ? { reason } : {}),
  };
}

/**
 * Pick the first available STT provider. Returns a full model ID. For audio
 * that could be in any language, so a downloaded model that knows more of
 * them comes first, and an English one never stands in for it unless it's the
 * one they `chose`. Having chosen anything but Groq, nothing goes to Groq.
 */
export async function pickProvider(chose?: string | null): Promise<string> {
  const managed = speechPreferences().enabled ? managedStatus(managedSpeech().status()) : undefined;
  const model = effectiveVoiceModel(null, managed?.managedModels);
  const problem = managed?.modelProblems[model];
  const local = await isLocalAvailable();
  if (!problem && local) return model;
  if (chose && local && managed?.managedModels.some((id) => id === chose) && !managed.modelProblems[chose]) return chose;
  if (GROQ_API_KEY && speechPreferences().cloudFallback && (!chose || getVoiceProvider(chose) === 'groq')) return 'groq/whisper-large-v3-turbo';
  throw new Error(problem ?? managed?.reason ?? 'No local speech provider available. Choose Groq explicitly or allow automatic Groq fallback in Voice settings.');
}

/**
 * Resolve a preferred voice model to one that is actually usable: unknown
 * or removed ids (e.g. a stored `openai/*` model from before OpenAI STT
 * was removed) fall through to auto-pick. Throws when nothing is
 * available, same as `pickProvider`.
 */
export async function resolveVoiceModel(preferred: string | null | undefined): Promise<string> {
  if (preferred && isKnownVoiceModel(preferred)) return preferred;
  return pickProvider();
}

// ─── Transcription ───────────────────────────────────────────

/**
 * Transcribe an audio blob using the given voice model ID
 * (format: "provider/model-name").
 */
export async function transcribe(
  file: Blob,
  voiceModel: string,
  { signal, spoken }: { signal?: AbortSignal; /** Someone just said it and is waiting for the words. */ spoken?: boolean } = {},
): Promise<string> {
  // A team execution grant does not grant the host's personal speech service
  // or its separately configured cloud transcription credentials.
  assertPersonalCapability('Speech to text');
  const provider = getVoiceProvider(voiceModel);
  const modelName = getVoiceModelName(voiceModel);

  const form = new FormData();
  form.append('file', file);
  form.append('model', modelName);
  form.append('response_format', 'json');

  switch (provider) {
    case 'local': {
      if (speechPreferences().enabled) return managedSpeech().transcribe(file, voiceModel, { signal, spoken });
      const available = await isLocalAvailable();
      if (!available) throw new Error('Local speech recognition is unavailable. Start the configured Parakeet server or choose Groq in Voice settings.');
      const res = await fetch(`${LOCAL_STT_URL}/v1/audio/transcriptions`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(5 * 60_000)]),
      });
      if (!res.ok) throw new Error(`Local STT error ${res.status}: ${await res.text()}`);
      return spell((await res.json()).text ?? '');
    }
    case 'groq': {
      if (!GROQ_API_KEY) throw new Error('GROQ_API_KEY not configured');
      const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${GROQ_API_KEY}` },
        body: form,
        signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(5 * 60_000)]),
      });
      if (!res.ok) throw new Error(`Groq error ${res.status}: ${await res.text()}`);
      // The person's spellings are applied here, to what came back. Groq never sees them.
      return spell((await res.json()).text ?? '');
    }
    case 'web':
      throw new Error('Web speech recognition is handled in the browser');
    case 'openai':
      throw new Error(
        'OpenAI speech-to-text was removed. Pick Parakeet (local) or Groq in Settings → Voice.',
      );
    default:
      throw new Error(`Unknown voice provider: ${provider}`);
  }
}

// ─── Voice model catalog ──────────────────────────────────────
// Format: "provider/model-name"
//   provider determines routing (which API endpoint + env var)
//   model-name is passed through to the provider's API

export interface VoiceModel {
  id: string
  label: string
  description: string
  language: 'english' | 'multilingual'
  provider: 'local' | 'groq' | 'web'
  /** Env var that must be set for this provider to work */
  envKey: string | null
  speed: number   // 1-10 relative
  accuracy: number // 1-10 relative
  /** Words appear while the person is still speaking. */
  live?: boolean
}

/** Extract the provider prefix from a voice model ID */
export function getVoiceProvider(modelId: string): string {
  return modelId.split('/')[0]
}

/** Extract the model name (everything after the first slash) */
export function getVoiceModelName(modelId: string): string {
  return modelId.slice(modelId.indexOf('/') + 1)
}

export const VOICE_MODELS: VoiceModel[] = [
  // ─── Local: the first two run in Ri, the rest on your own service (LOCAL_SPEECH_TO_TEXT_URL) ──
  {
    id: 'local/parakeet-unified-en-0.6b',
    label: 'Parakeet Unified English',
    description: 'English only. Your words appear as you speak',
    language: 'english',
    provider: 'local',
    envKey: null,
    speed: 10,
    accuracy: 9.5,
    live: true,
  },
  {
    id: 'local/parakeet-tdt-0.6b-v3',
    label: 'Parakeet V3',
    description: '25 European languages, English included. Text appears when you stop',
    language: 'multilingual',
    provider: 'local',
    envKey: 'LOCAL_SPEECH_TO_TEXT_URL',
    speed: 9,
    accuracy: 9,
  },
  {
    id: 'local/parakeet-tdt-0.6b-v2',
    label: 'Parakeet V2',
    description: 'NVIDIA English-optimized: slightly better English WER than V3',
    language: 'english',
    provider: 'local',
    envKey: 'LOCAL_SPEECH_TO_TEXT_URL',
    speed: 10,
    accuracy: 9.5,
  },
  {
    id: 'local/parakeet-tdt-0.6b-v3-fp32',
    label: 'Parakeet V3 (FP32)',
    description: 'Full precision V3: same accuracy, slower inference',
    language: 'multilingual',
    provider: 'local',
    envKey: 'LOCAL_SPEECH_TO_TEXT_URL',
    speed: 7,
    accuracy: 9,
  },
  {
    id: 'local/parakeet-tdt-0.6b-v2-fp32',
    label: 'Parakeet V2 (FP32)',
    description: 'Full precision V2 English: same accuracy, slower inference',
    language: 'english',
    provider: 'local',
    envKey: 'LOCAL_SPEECH_TO_TEXT_URL',
    speed: 7,
    accuracy: 9.5,
  },

  // ─── Groq cloud ────────────────────────────────────────────
  {
    id: 'groq/whisper-large-v3-turbo',
    label: 'Whisper Large V3 Turbo (Groq)',
    description: 'Fast cloud transcription via Groq: multilingual',
    language: 'multilingual',
    provider: 'groq',
    envKey: 'GROQ_API_KEY',
    speed: 9,
    accuracy: 9,
  },
  {
    id: 'groq/whisper-large-v3',
    label: 'Whisper Large V3 (Groq)',
    description: 'High-accuracy cloud transcription via Groq: multilingual',
    language: 'multilingual',
    provider: 'groq',
    envKey: 'GROQ_API_KEY',
    speed: 7,
    accuracy: 9.5,
  },
  {
    id: 'groq/distil-whisper-large-v3-en',
    label: 'Distil Whisper (Groq)',
    description: 'Fastest Groq option: English only',
    language: 'english',
    provider: 'groq',
    envKey: 'GROQ_API_KEY',
    speed: 10,
    accuracy: 8.5,
  },

  // ─── Browser fallback ─────────────────────────────────────
  {
    id: 'web/speech-recognition',
    label: 'Browser Speech API',
    description: 'Built-in browser speech recognition: no setup required',
    language: 'multilingual',
    provider: 'web',
    envKey: null,
    speed: 8,
    accuracy: 6,
  },
]

export const VOICE_MODEL_MAP = new Map(VOICE_MODELS.map(m => [m.id, m]))

/** Whether an id names a model in the current catalog. Ids of removed
 *  providers (openai/*) fail this and fall back to auto-pick. */
export function isKnownVoiceModel(modelId: string): boolean {
  return VOICE_MODEL_MAP.has(modelId)
}

export const DEFAULT_VOICE_MODEL = 'local/parakeet-tdt-0.6b-v3'

/**
 * The model voice input uses. What the person chose, always, even when it
 * can't run right now: another one could mean another language, or sending
 * audio somewhere they didn't agree to. Without a choice it's a model
 * downloaded on the computer, the one that knows the most languages first.
 */
export function effectiveVoiceModel(chosen: string | null | undefined, downloaded: readonly string[] = []): string {
  if (chosen) return chosen
  if (downloaded.includes(DEFAULT_VOICE_MODEL)) return DEFAULT_VOICE_MODEL
  return downloaded[0] ?? DEFAULT_VOICE_MODEL
}

/** What Parakeet V3 understands, from its model card. */
export const PARAKEET_V3_LANGUAGES = ['bg', 'cs', 'da', 'de', 'el', 'en', 'es', 'et', 'fi', 'fr', 'hr', 'hu', 'it', 'lt', 'lv', 'mt', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'uk'] as const

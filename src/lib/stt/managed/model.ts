/**
 * The speech models Ri can run on the computer, pinned by revision and hash.
 * Never resolve a mutable Hugging Face branch at runtime.
 *
 * Both run on transcribe.cpp in one helper process (engine.ts). They differ in
 * what they can do, and the app says so: only the English one is a streaming
 * model, and only the other one knows languages besides English.
 */
export interface ModelFile { name: string; size: number; sha256: string }

export const SPEECH_MODEL_IDS = ['local/parakeet-unified-en-0.6b', 'local/parakeet-tdt-0.6b-v3'] as const;
export type SpeechModelId = (typeof SPEECH_MODEL_IDS)[number];

export interface SpeechModel {
  id: SpeechModelId;
  label: string;
  repo: string;
  revision: string;
  file: ModelFile;
  /** A streaming model: words come while the person is still speaking. */
  live: boolean;
  /** It can stop partway and leave speech out, so its text is checked against the sound (missed-speech.ts). */
  skips?: boolean;
}

export const SPEECH_MODELS: Record<SpeechModelId, SpeechModel> = {
  'local/parakeet-unified-en-0.6b': {
    id: 'local/parakeet-unified-en-0.6b',
    label: 'Parakeet Unified English',
    repo: 'handy-computer/parakeet-unified-en-0.6b-gguf',
    revision: '843b1b175ace04f5a89d379c79e2518c0d065b25',
    file: { name: 'parakeet-unified-en-0.6b-Q8_0.gguf', size: 731_357_568, sha256: '4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795' },
    live: true,
  },
  'local/parakeet-tdt-0.6b-v3': {
    id: 'local/parakeet-tdt-0.6b-v3',
    label: 'Parakeet V3',
    repo: 'handy-computer/parakeet-tdt-0.6b-v3-gguf',
    revision: 'd8d8c32cb2017c57e5307767343e97870f8a7f53',
    file: { name: 'parakeet-tdt-0.6b-v3-Q8_0.gguf', size: 739_508_576, sha256: '5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7' },
    live: false,
    skips: true,
  },
};

/** The model folder of the engine Ri used before this one (Parakeet V3 for onnxruntime). It can't be read by this one. */
export const RETIRED_MODEL_REVISION = '8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce';

export function isSpeechModel(id: string): id is SpeechModelId {
  return (SPEECH_MODEL_IDS as readonly string[]).includes(id);
}

export const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

export const speechModelUrl = (model: SpeechModel) => `https://huggingface.co/${model.repo}/resolve/${model.revision}/${model.file.name}`;

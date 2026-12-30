'use client';

import { PARAKEET_V3_LANGUAGES } from '@/constants/voice-models';
import { useSpeechAction } from '@/hooks/use-managed-speech';
import { useUpdateUserState } from '@/hooks/use-user-state';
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

/** "40%", or that it's being checked once it's all here. */
export const voiceProgress = (speech: Pick<SpeechSetup, 'phase' | 'downloadedBytes' | 'totalBytes'>) =>
  speech.phase === 'verifying' ? 'almost done' : `${speech.totalBytes > 0 ? Math.floor((speech.downloadedBytes / speech.totalBytes) * 100) : 0}%`;

/**
 * The speech models someone can pick, and picking one, the same wherever
 * voice is set up: where a microphone would be, and the first-run card.
 */
export function useVoiceModels(speech: SpeechSetup) {
  const { pending, run } = useSpeechAction();
  const update = useUpdateUserState();
  const models = byLanguage(speech.models).map((model) => {
    const usable = model.installed && !model.error;
    return {
      ...model,
      ...CHOICES[model.id],
      size: megabytes(model.bytes),
      usable,
      problem: speech.downloading === model.id ? speech.downloadError : model.error,
      verb: usable ? 'Use' : model.partial ? 'Resume' : model.error ? 'Repair' : 'Download',
    };
  });
  const pick = async (id: string) => {
    const model = models.find((candidate) => candidate.id === id);
    if (!model) return;
    const choose = () => update.mutate({ voiceModel: model.id });
    if (model.usable && speech.enabled) choose();
    // Only once it's on its way. Another device may be downloading the other one.
    else if (await run(model.usable ? { action: 'configure', enabled: true } : { action: 'install', model: model.id })) choose();
  };
  return { models, pending, pick, pause: () => run({ action: 'cancel' }) };
}

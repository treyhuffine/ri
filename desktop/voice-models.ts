/** The speech models the packaged checks run, in RI_SPEECH_MODEL_FIXTURE. They're
 * downloaded there and checked against their pinned hashes when missing, so CI
 * caches them once. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { downloadModelFile } from '../src/lib/stt/managed/download';
import { SPEECH_MODELS, speechModelUrl, type SpeechModelId } from '../src/lib/stt/managed/model';

export async function speechModelFixture(id: SpeechModelId): Promise<string> {
  const model = SPEECH_MODELS[id];
  const directory = path.join(path.resolve(process.env.RI_SPEECH_MODEL_FIXTURE ?? path.join(os.tmpdir(), 'ri-speech-models')), model.revision);
  fs.mkdirSync(directory, { recursive: true });
  // Returns at once when the file is there and matches its hash.
  await downloadModelFile({ directory, spec: model.file, url: speechModelUrl(model), signal: AbortSignal.timeout(30 * 60_000), progress: () => {} });
  return path.join(directory, model.file.name);
}

/** What src/test/fixtures/audio/speech.ogg says. */
export const SPOKEN = 'Her sea-going qualities were excellent, and would have amply sufficed for a circumnavigation of the globe. After an apprenticeship on a merchant ship, he had entered the Imperial Navy, and had already reached the rank of lieutenant when the Count appointed him to the charge of his own private yacht, in which he was accustomed to spend by far the greater part of his time, throughout the winter generally cruising in the Mediterranean, whilst in the summer he visited more northern waters.';

const words = (text: string) => text.toLowerCase().replace(/sea-?\s?going/g, 'seagoing').replace(/[^a-z' ]+/g, ' ').split(' ').filter(Boolean);

/** Words wrong, missing or added, as a share of the words said. */
export function wordErrorRate(said: string, heard: string): number {
  const from = words(said);
  const to = words(heard);
  let row = Array.from({ length: to.length + 1 }, (_, index) => index);
  for (let i = 1; i <= from.length; i++) {
    const next = [i];
    for (let j = 1; j <= to.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (from[i - 1] === to[j - 1] ? 0 : 1));
    row = next;
  }
  return row[to.length] / from.length;
}

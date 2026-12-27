/**
 * What a capture says until its recording or photo has been read. Pure, so
 * the Stream reads the same lines the capture route writes
 * (`src/app/api/capture/route.ts`).
 */
export const VOICE_PENDING = '[Voice memo, pending transcription]';
export const VOICE_FAILED = '[Voice memo, transcription failed]';
export const IMAGES_PENDING = '[Images, extraction pending]';
export const IMAGES_FAILED = '[Images, extraction failed]';

export function isCapturePlaceholder(rawText: string): boolean {
  const head = rawText.trimStart();
  return [VOICE_PENDING, VOICE_FAILED, IMAGES_PENDING, IMAGES_FAILED].some((line) => head.startsWith(line));
}

/** Past this, a capture nobody finished reading was cut off by Ri stopping. */
const READING_MS = 3 * 60_000;

/** Whether Ri is reading it right now. A webhook's audio only waits for Retry. */
export function isBeingRead(item: { rawText: string; source: string; createdAt: string }, now = Date.now()): boolean {
  const head = item.rawText.trimStart();
  return item.source !== 'webhook' && (head.startsWith(VOICE_PENDING) || head.startsWith(IMAGES_PENDING))
    && now - Date.parse(item.createdAt) < READING_MS;
}

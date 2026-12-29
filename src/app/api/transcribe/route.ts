import { isTeamBoundaryError } from '@/lib/home/authority';
import { withCompression } from '@/lib/api/compression';
import { readLimitedFormData, RequestBodyTooLargeError } from '@/lib/api/limited-body';
import { operationContext, operationResponse } from '@/lib/server/operation';
import * as providerStatus from '@/lib/server/operations/transcribe';
import { resolveVoiceModel, transcribe } from '@/lib/stt/transcribe';
import { NextRequest } from 'next/server';

/**
 * POST /api/transcribe
 * Transcribes a finished recording or an audio file with the chosen provider.
 * Expects multipart/form-data with `file` (audio blob), optional `voiceModel`, and
 * `spoken` set to 1 when someone just said it, so it goes ahead of waiting files.
 */
export async function POST(request: NextRequest) {
  try {
    const formData = await readLimitedFormData(request);
    const file = formData.get('file') as Blob | null;
    if (!(file instanceof Blob) || file.size === 0) {
      return Response.json({ error: 'No file provided' }, { status: 400 });
    }

    const voiceModel = (formData.get('voiceModel') as string) || await resolveVoiceModel(null);
    const text = await transcribe(file, voiceModel, { signal: request.signal, spoken: formData.get('spoken') === '1' });

    const provider = voiceModel.split('/')[0];
    return Response.json({ text, provider });
  } catch (err) {
    if (isTeamBoundaryError(err)) return Response.json({ error: 'Team voice uses browser speech recognition.', code: err.code }, { status: 403 });
    if (err instanceof RequestBodyTooLargeError) return Response.json({ error: err.message }, { status: 413 });
    console.error('[POST /api/transcribe]', err);
    const message = err instanceof Error ? err.message : String(err);

    // Surface specific provider errors as 503
    if (message.includes('unavailable') || message.includes('not configured')) {
      return Response.json({ error: message, available: false }, { status: 503 });
    }
    return Response.json({ error: message }, { status: 500 });
  }
}

/**
 * GET /api/transcribe
 * Returns availability status for each provider.
 */
// Compressed when the body is JSON and over ~1KiB; a streamed or
// non-JSON response passes through untouched. See lib/api/compression.ts.
export const GET = withCompression(handleGET);

async function handleGET() {
  return operationResponse(await providerStatus.GET({}, operationContext(new Request('http://localhost/api/transcribe'), {}, '/transcribe')));
}

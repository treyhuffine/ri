/**
 * POST /api/capture
 *
 * Unified quick-capture endpoint for automations (iOS Shortcuts, webhooks,
 * CLI scripts, etc.). Accepts either:
 *
 *   1. Audio file (multipart/form-data with `file` field)
 *      → saves the audio and a stream item with media='voice' that says its
 *        transcription is pending, then transcribes it with the user's saved
 *        voice model. The transcript takes the audio's place.
 *      → if there's no STT provider or it fails, the item keeps the audio:
 *        its rawText embeds `/api/attachments/<fileName>`, and Retry in the
 *        stream transcribes it.
 *
 *   2. Image file (multipart/form-data with `file` field, image/* MIME)
 *      → saves the image and a stream item with media='image', then extracts
 *        its content through the default subscription harness, with an optional
 *        user-provided `text` field. The model decides
 *        whether the user text is additional content to append or an
 *        instruction on how to interpret the image, based on context.
 *
 *   3. Text (JSON `{ text: "..." }` or form field `text`)
 *      → creates a stream item with media='text'
 *
 * A voice note or a photo is saved before the slow part, so Ri stopping
 * meanwhile loses nothing.
 *
 * Returns the created stream item.
 *
 * Auth: Bearer token from `ri pair`.
 */

import { NextRequest } from 'next/server';
import { unlink } from 'node:fs/promises';
import { createStream, getStream, getUserState, streamRawTextIsPlaceholder, updateStream } from '@/lib/db/queries';
import { saveAttachment, attachmentPath } from '@/lib/attachments/save';
import { transcribe, resolveVoiceModel } from '@/lib/stt/transcribe';
import { extractImageContent } from '@/lib/capture/extract-image';
import { IMAGES_FAILED, IMAGES_PENDING, VOICE_FAILED, VOICE_PENDING } from '@/lib/stream-triage/placeholder';
import { onStreamCaptured } from '@/lib/stream-triage/triggers';
import type { Attachment, StreamRecord } from '@/db/types';
import { readLimitedFormData, readLimitedJson, RequestBodyTooLargeError } from '@/lib/api/limited-body';

/** Save an audio blob through the attachments system and build an inline
 *  reference that the stream's `rawText` can carry. */
async function saveVoiceAttachment(file: Blob): Promise<Attachment> {
  const mime = file.type || 'audio/webm';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const ext = mime.split('/')[1]?.split(';')[0] ?? 'webm';
  return saveAttachment({
    data: file,
    originalName: `voice-memo-${stamp}.${ext}`,
    mimeType: mime,
  });
}

async function saveImageAttachment(file: Blob): Promise<Attachment> {
  const mime = file.type || 'image/jpeg';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const ext = mime.split('/')[1]?.split(';')[0] ?? 'jpg';
  const name = (file as unknown as { name?: string }).name;
  return saveAttachment({
    data: file,
    originalName: name && name.trim() ? name : `photo-${stamp}.${ext}`,
    mimeType: mime,
  });
}

/** Put what was read from a capture in place of its placeholder. Null when it isn't waiting any more: read by Retry meanwhile, or gone. */
function fillCapture(id: string, rawText: string): StreamRecord | null {
  const current = getStream(id);
  if (!current || !streamRawTextIsPlaceholder(current.rawText)) return null;
  return updateStream(id, { rawText });
}

export async function POST(request: NextRequest) {
  try {
    const contentType = request.headers.get('content-type') ?? '';

    let rawText: string;
    let source: 'capture' | 'chat' = 'capture';
    let media: 'text' | 'voice' | 'image' = 'text';

    if (contentType.includes('multipart/form-data')) {
      const formData = await readLimitedFormData(request);
      const files = formData.getAll('file').filter(f => f instanceof Blob && f.size > 0) as Blob[];
      const text = formData.get('text') as string | null;

      if (files.length > 0) {
        const isImageBatch = files[0].type.startsWith('image/');
        
        // ── Image path ──
        if (isImageBatch) {
          media = 'image';
          
          const imageAttachments = await Promise.all(files.map(saveImageAttachment));
          const imageRefs = imageAttachments.map(a => `![${a.originalName}](/api/attachments/${a.fileName})`).join('\n\n');
          const userText = (formData.get('text') as string | null) ?? null;
          let row = createStream({
            rawText: `${IMAGES_PENDING}${userText?.trim() ? `\n\n${userText.trim()}` : ''}\n\n${imageRefs}`,
            source,
            media,
            status: 'pending',
            attachments: imageAttachments,
          });

          let extracted: string | null = null;
          try {
            const imageItems = imageAttachments.map((a) => ({
              path: attachmentPath(a.fileName),
              mime: a.mimeType,
            }));
            extracted = await extractImageContent(imageItems, userText);
          } catch (err) {
            console.warn('[POST /api/capture] Image extraction failed, images saved.', err);
          }

          const filled = extracted ? fillCapture(row.id, `${extracted}\n\n${imageRefs}`) : null;
          if (filled) {
            row = filled;
            onStreamCaptured(row.id);
          } else {
            row = fillCapture(row.id, row.rawText.replace(IMAGES_PENDING, IMAGES_FAILED)) ?? row;
          }

          return Response.json(
            {
              item: row,
              extracted: extracted ?? undefined,
              imagesSaved: true,
            },
            { status: 201 },
          );
        }

        // ── Audio path ──
        // (Assuming audio is still sent one at a time via Quick Capture)
        const file = files[0];
        media = 'voice';
        const attachment = await saveVoiceAttachment(file);
        const audioLink = `[${attachment.originalName}](/api/attachments/${attachment.fileName})`;
        // Triage sees it once it can be read: here, or after a Retry.
        let row = createStream({
          rawText: `${VOICE_PENDING}\n\n${audioLink}`,
          source,
          media,
          status: 'pending',
          attachments: [attachment],
        });

        // Voice model priority: explicit param → user preference → auto-pick.
        // resolveVoiceModel drops removed/unknown ids (e.g. a stored openai/*
        // model from before OpenAI STT was removed) down to auto-pick.
        const explicitModel = formData.get('voiceModel') as string | null;
        let voiceModel: string | null = null;
        try {
          voiceModel = await resolveVoiceModel(explicitModel || getUserState()?.voiceModel || null);
        } catch {
          // No provider available: it keeps its audio, for a Retry.
        }

        let transcript: string | undefined;
        if (voiceModel) {
          try {
            transcript = await transcribe(file, voiceModel);
          } catch (err) {
            console.warn('[POST /api/capture] Transcription failed, audio saved:', attachment.fileName, err);
          }
        }
        const filled = transcript?.trim() ? fillCapture(row.id, transcript) : null;
        if (filled) {
          row = filled;
          await unlink(attachmentPath(attachment.fileName)).catch((err) => console.warn('[POST /api/capture] Could not remove transcribed audio:', attachment.fileName, err));
          onStreamCaptured(row.id);
        } else {
          row = fillCapture(row.id, `${VOICE_FAILED}\n\n${audioLink}`) ?? row;
        }

        return Response.json(
          {
            item: row,
            transcript,
            audioSaved: !filled,
          },
          { status: 201 },
        );
      } else if (text?.trim()) {
        rawText = text.trim();
      } else {
        return Response.json(
          { error: 'Provide a `file` (audio) or `text` field' },
          { status: 400 },
        );
      }
    } else {
      // ── JSON text path ──
      const body = await readLimitedJson(request) as { text?: unknown; source?: unknown };
      if (!body || typeof body.text !== 'string' || !body.text.trim()) {
        return Response.json({ error: '`text` is required' }, { status: 400 });
      }
      rawText = body.text.trim();
      source = body.source === 'chat' ? 'chat' : 'capture';
    }

    const row = createStream({
      rawText: rawText,
      source,
      media,
      status: 'pending',
    });
    onStreamCaptured(row.id);

    return Response.json({ item: row }, { status: 201 });
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) return Response.json({ error: err.message }, { status: 413 });
    if (err instanceof SyntaxError) return Response.json({ error: 'Invalid JSON' }, { status: 400 });
    console.error('[POST /api/capture]', err);
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 500 });
  }
}

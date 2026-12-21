/**
 * GET /api/attachments/[fileName]
 *
 * Streams an uploaded file from the attachments directory back to the
 * browser. Filenames are UUIDv7-based and content-stable, so responses are
 * immutable-cacheable. Images take `?thumbnail=1`. PDFs take `?name=`,
 * `?download=1`, `?thumbnail=1` and `?page=N` (`pdf-delivery.ts`).
 *
 * Auth: bearer token (middleware handles it). We serve to an authenticated
 * session only — attachments are user-private.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { getAttachmentsDir } from '@/lib/config/paths';
import { resolveMime } from '@/lib/attachments/mime';
import { withCompression } from '@/lib/api/compression';
import { imageThumbnail, imageVersion } from '@/lib/attachments/image-thumbnail';
import { UNTRUSTED_DOCUMENT_HEADERS } from '@/lib/attachments/delivery';
import { pdfResponse } from '@/lib/attachments/pdf-delivery';
import { fileBytes } from '@/lib/files/byte-delivery';

/** Reject anything that isn't a bare `<uuid>.<ext>` filename. */
const SAFE_FILENAME_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9]+$/;

// Compressed when the body is JSON and over ~1KiB; a streamed or
// non-JSON response passes through untouched. See lib/api/compression.ts.
export const GET = withCompression(handleGET);

async function handleGET(
  request: NextRequest,
  { params }: { params: Promise<{ fileName: string }> },
) {
  try {
    const { fileName } = await params;

    if (!SAFE_FILENAME_RE.test(fileName)) {
      return Response.json({ error: 'Invalid filename' }, { status: 400 });
    }

    const dir = getAttachmentsDir();
    const absolute = path.join(/* turbopackIgnore: true */ dir, fileName);

    // Defense-in-depth: ensure the resolved path is still inside the
    // attachments dir after symlink / normalization resolution. The regex
    // above already blocks `/` and `..`, but belt-and-suspenders.
    if (path.relative(dir, absolute).startsWith('..')) {
      return Response.json({ error: 'Invalid filename' }, { status: 400 });
    }

    // Only an HTML upload saved on this handoff can opt into the same
    // isolated document viewer as a chat artifact. Raw uploads stay inert.
    const query = request.nextUrl.searchParams;
    const handoff = query.get('handoff');
    if (handoff !== null && query.get('download') !== '1') {
      const { workResultActorFromRequest, workResultErrorResponse } = await import('@/lib/work-results/http');
      const { getWorkResult } = await import('@/lib/db/queries');
      const { HTML_FILE, htmlFilePreviewResponse, htmlPreviewTheme } = await import('@/lib/sessions/html-preview-response');
      try {
        const actor = workResultActorFromRequest(request);
        const result = getWorkResult(handoff, actor.userId)?.result;
        if (!HTML_FILE.test(fileName) || !result?.attachments?.some(file => file.fileName === fileName && file.mimeType === 'text/plain')
            || !(await fs.lstat(/* turbopackIgnore: true */ absolute).catch(() => null))?.isFile()) {
          return Response.json({ error: 'Preview unavailable' }, { status: 404 });
        }
        return await htmlFilePreviewResponse(request, absolute, htmlPreviewTheme(query.get('theme')));
      } catch (error) { return workResultErrorResponse(error); }
    }

    const mime = /\.webm$/i.test(fileName) && request.nextUrl.searchParams.get('media') === 'video' ? 'video/webm' : resolveMime(null, fileName);
    // A PDF opens in the browser's viewer, downloads, or draws as page
    // images, with byte ranges (src/lib/attachments/pdf-delivery.ts).
    if (mime === 'application/pdf') {
      const name = path.basename(request.nextUrl.searchParams.get('name') || fileName).replace(/[\x00-\x1f\x7f]/g, '');
      return await pdfResponse(request, absolute, name || fileName);
    }
    if (request.nextUrl.searchParams.get('download') === '1' || /^(audio|video)\//.test(mime)) {
      const name = path.basename(request.nextUrl.searchParams.get('name') || fileName);
      return await fileBytes(request, absolute, name, request.nextUrl.searchParams.get('download') === '1' ? 'application/octet-stream' : mime, request.nextUrl.searchParams.get('download') === '1');
    }
    const thumbnail = mime.startsWith('image/') && request.nextUrl.searchParams.get('thumbnail') === '1';
    let bytes: Buffer;
    try {
      bytes = thumbnail ? await imageThumbnail(absolute, await imageVersion(absolute, true)) : await fs.readFile(absolute);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return Response.json({ error: 'Not found' }, { status: 404 });
      }
      throw err;
    }

    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': thumbnail ? 'image/webp' : mime,
        'Content-Length': String(bytes.byteLength),
        // Uploaded documents never inherit the application's script authority.
        // SVG still renders as an image, including its own inline styles.
        ...UNTRUSTED_DOCUMENT_HEADERS,
        // UUIDv7 filenames are content-stable; safe to cache aggressively.
        'Cache-Control': 'private, max-age=31536000, immutable',
      },
    });
  } catch (err) {
    console.error('[GET /api/attachments/[fileName]]', err);
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 500 });
  }
}
export const HEAD = GET;

/**
 * Files on their way from the person's device to a page on the Home.
 *
 * They come in pieces, so a big one is never held in memory and one that's
 * cut off can carry on. Under their own names, because the site sees those.
 * The browser reads them from here when the page wants them, which can be
 * long after they were chosen, so they stay a day.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { ActionError } from '@/lib/actions/types';
import { getBrowserWorkDir } from '@/lib/config/paths';
import { MAX_UPLOAD_BYTES } from './viewer-contract';

const KEEP_MS = 24 * 60 * 60_000;

const uploadsDir = () => path.join(/* turbopackIgnore: true */ getBrowserWorkDir(), 'uploads');

/** A name the site may see and the disk can hold. */
export function uploadName(name: string): string {
  const base = name.split(/[/\\]/).at(-1)!.replace(/[\x00-\x1f\x7f:]/g, '').trim();
  if (!base || base === '.' || base === '..') return 'file';
  const ext = path.extname(base).slice(0, 20);
  let stem = base.slice(0, base.length - path.extname(base).length);
  // File systems count bytes, and stop at 255.
  while (Buffer.byteLength(stem + ext) > 200) stem = stem.slice(0, -1);
  return stem + ext;
}

/** Add the next piece of a file. Sending one twice does no harm. */
export async function addUpload(batch: string, index: number, name: string, offset: number, data: Buffer): Promise<void> {
  if (offset + data.length > MAX_UPLOAD_BYTES) throw new ActionError('invalid_params', `${uploadName(name)} is larger than 2 GB.`);
  const dir = path.join(/* turbopackIgnore: true */ uploadsDir(), batch, String(index));
  if (offset === 0) {
    await sweepUploads();
    await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  }
  const file = path.join(/* turbopackIgnore: true */ dir, uploadName(name));
  const handle = await fs.open(/* turbopackIgnore: true */ file, offset === 0 ? 'w' : 'r+').catch(() => null);
  if (!handle) throw new ActionError('conflict', 'That upload was interrupted. Choose the file again.');
  try {
    if ((await handle.stat()).size < offset) throw new ActionError('conflict', 'That upload was interrupted. Choose the file again.');
    await handle.write(data, 0, data.length, offset);
  } finally { await handle.close(); }
}

/** Every file of a batch, in the order they were chosen. */
export async function uploadedFiles(batch: string): Promise<string[]> {
  const dir = path.join(/* turbopackIgnore: true */ uploadsDir(), batch);
  const indexes = (await fs.readdir(/* turbopackIgnore: true */ dir).catch(() => [])).sort((a, b) => Number(a) - Number(b));
  return Promise.all(indexes.map(async index => {
    const [name] = await fs.readdir(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, index));
    return path.join(/* turbopackIgnore: true */ dir, index, name);
  }));
}

export async function discardUpload(batch: string): Promise<void> {
  await fs.rm(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ uploadsDir(), batch), { recursive: true, force: true });
}

/** Files nobody can need any more. */
export async function sweepUploads(): Promise<void> {
  const root = uploadsDir();
  for (const batch of await fs.readdir(/* turbopackIgnore: true */ root).catch(() => [])) {
    const at = (await fs.stat(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ root, batch)).catch(() => null))?.mtimeMs;
    if (at && Date.now() - at > KEEP_MS) await discardUpload(batch).catch(() => {});
  }
}

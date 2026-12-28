/**
 * A tab's icon, fetched by the browser that has the page open, so a screen
 * showing the tab never visits the site itself.
 */
import type { CDPSession } from 'playwright-core';
import { READ_ICON_URL } from './viewer-page';

const MAX_BYTES = 64 * 1024;
const MAX_KEPT = 200;

export async function readPageIcon(cdp: CDPSession, frameId: string, known: Map<string, string | null>): Promise<string | null> {
  const { result } = await cdp.send('Runtime.evaluate', { expression: READ_ICON_URL, returnByValue: true });
  const url: unknown = result.value;
  if (typeof url !== 'string' || !url) return null;
  if (url.startsWith('data:image/')) return url.length <= MAX_BYTES * 1.4 ? url : null;
  if (!/^https?:/.test(url)) return null;
  const cached = known.get(url);
  if (cached !== undefined) return cached;
  known.set(url, null);
  const icon = await load(cdp, frameId, url).catch(() => null);
  known.set(url, icon);
  for (const oldest of known.keys()) {
    if (known.size <= MAX_KEPT) break;
    known.delete(oldest);
  }
  return icon;
}

async function load(cdp: CDPSession, frameId: string, url: string): Promise<string | null> {
  const { resource } = await cdp.send('Network.loadNetworkResource', { frameId, url, options: { disableCache: false, includeCredentials: false } });
  const { stream, success, headers } = resource;
  if (!stream) return null;
  try {
    const type = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === 'content-type')?.[1]?.split(';')[0].trim().toLowerCase() ?? '';
    if (!success || !type.startsWith('image/')) return null;
    const chunks: Buffer[] = [];
    let size = 0;
    for (;;) {
      const { data, eof, base64Encoded } = await cdp.send('IO.read', { handle: stream });
      const chunk = Buffer.from(data, base64Encoded ? 'base64' : 'utf8');
      size += chunk.length;
      if (size > MAX_BYTES) return null;
      chunks.push(chunk);
      if (eof) return size ? `data:${type};base64,${Buffer.concat(chunks).toString('base64')}` : null;
    }
  } finally { void cdp.send('IO.close', { handle: stream }).catch(() => {}); }
}

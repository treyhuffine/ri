/**
 * Saves sent because the page is going away. The live connection closes with
 * the page, and a fast Home answers with the next one before a message waiting
 * on it has gone. So these are ordinary requests the browser finishes by
 * itself (`keepalive`).
 */
let leaving = false;

export const isLeaving = () => leaving;

/** What `send` starts, up to the browser's next turn, goes that way. */
export function sendBeforeLeaving(send: () => void) {
  leaving = true;
  setTimeout(() => { leaving = false; }, 0);
  send();
}

/** Browsers refuse more than 64 KiB at once. A longer text goes as a plain request, and its draft is kept either way. */
const KEEPALIVE_BYTES = 60 * 1024;

export function outlivesPage(body: unknown): boolean {
  return leaving && typeof body === 'string' && new TextEncoder().encode(body).length <= KEEPALIVE_BYTES;
}

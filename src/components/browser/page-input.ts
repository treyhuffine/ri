/**
 * What a person does on the picture of a page, as input for the page itself.
 * No React, no DOM lookups: the parts worth testing on their own.
 */
import type { BrowserViewInput } from '@/lib/browser/viewer-contract';

type Modified = Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;
export const modifiersOf = (event: Modified) => (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);

type KeyPress = Modified & Pick<KeyboardEvent, 'key' | 'code' | 'keyCode' | 'repeat'>;

/**
 * A key press, or the character it makes when the page would have no key for
 * it (⌥2 is ™ on a Mac, AltGr+Q is @ on a German keyboard). Null when the
 * character only arrives as text: an on-screen keyboard, or an accent that's
 * waiting for its letter.
 */
export function keyInput(event: KeyPress, mac: boolean): BrowserViewInput | null {
  const { key, code, keyCode } = event;
  if (keyCode === 229 || ['Unidentified', 'Process', 'Dead', 'Compose'].includes(key) || key.length > 32) return null;
  const composed = mac ? event.altKey && !event.metaKey && !event.ctrlKey : event.altKey && event.ctrlKey;
  if ([...key].length === 1 && composed) return { kind: 'text', text: key };
  return { kind: 'key', action: 'down', key, code, keyCode: keyCode & 255, modifiers: modifiersOf(event), ...(event.repeat ? { repeat: true } : {}) };
}

export function press(key: string, code: string, keyCode: number): BrowserViewInput[] {
  const base = { kind: 'key' as const, key, code, keyCode, modifiers: 0 };
  return [{ ...base, action: 'down' }, { ...base, action: 'up' }];
}
export const BACKSPACE = press('Backspace', 'Backspace', 8);
export const ENTER = press('Enter', 'Enter', 13);

/**
 * What an on-screen keyboard just did, from the field it typed into. It
 * replaces whole words (suggestions, corrections, dictation), so this takes
 * back what changed and types what's there now.
 */
export function typed(before: string, after: string): BrowserViewInput[] {
  let same = 0;
  while (same < before.length && same < after.length && before[same] === after[same]) same++;
  // Never through the middle of an emoji.
  if (same && /[\uD800-\uDBFF]/.test(before[same - 1])) same--;
  const removed = [...before.slice(same)].length;
  const events = Array.from({ length: removed }, () => BACKSPACE).flat();
  for (const part of after.slice(same).split(/(\n)/)) {
    if (part === '\n') events.push(...ENTER);
    else if (part) events.push({ kind: 'text', text: part });
  }
  return events;
}

/** Keep only the latest of a run of moves, and add up a run of scrolls. */
export function queueInput(queue: BrowserViewInput[], event: BrowserViewInput): void {
  const last = queue.at(-1);
  if (event.kind === 'mouse' && event.action === 'move' && last?.kind === 'mouse' && last.action === 'move') queue[queue.length - 1] = event;
  else if (event.kind === 'wheel' && last?.kind === 'wheel' && last.modifiers === event.modifiers) {
    queue[queue.length - 1] = { ...event, dx: clamp(last.dx + event.dx), dy: clamp(last.dy + event.dy) };
  } else queue.push(event);
}
const clamp = (value: number) => Math.max(-10_000, Math.min(10_000, value));

/** Nothing waits for these to be seen together. */
export const canWait = (event: BrowserViewInput) => event.kind === 'wheel' || (event.kind === 'mouse' && event.action === 'move');

/** Counts clicks the way a system does: close together in time and place. */
export class ClickCounter {
  private last = { at: -Infinity, x: 0, y: 0, button: '', count: 0 };
  press(at: number, x: number, y: number, button: string): number {
    const { last } = this;
    const again = at - last.at < 500 && Math.hypot(x - last.x, y - last.y) < 5 && button === last.button;
    this.last = { at, x, y, button, count: again ? (last.count % 3) + 1 : 1 };
    return this.last.count;
  }
}

/** Where the picture sits in its space, and how big a page pixel is on screen. */
export function fit(space: { width: number; height: number }, page: { width: number; height: number }, zoom: number): { scale: number; left: number } {
  const scale = Math.min(space.width / page.width, space.height / page.height, Math.max(1, zoom));
  // A hair off one to one is only rounding, and drawing it that way blurs every letter.
  const snapped = Math.abs(scale - zoom) < 0.01 ? zoom : scale;
  return { scale: snapped, left: Math.max(0, Math.round((space.width - page.width * snapped) / 2)) };
}

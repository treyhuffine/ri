/** What a key means while the browser has the keyboard, in the words every browser uses. Pure, so it's tested without a window. */
import type { Input } from 'electron';
import { HOTKEYS } from '../src/constants/commands';

export type BrowserKey =
  | 'address' | 'new-tab' | 'close-tab' | 'reopen-tab' | 'next-tab' | 'previous-tab'
  | 'back' | 'forward' | 'reload' | 'find' | 'print' | 'zoom-in' | 'zoom-out' | 'zoom-reset'
  /** The tab at this place in the row, or the last for 9. */
  | { tab: number }
  /** One of Ri's own, which works wherever the keyboard is. */
  | 'ri';

type Press = Pick<Input, 'type' | 'key' | 'code' | 'meta' | 'control' | 'alt' | 'shift'>;

/** The same ones the streamed page leaves to Ri (src/components/browser/use-page-keyboard.ts). */
const RI_KEYS = [HOTKEYS.toggleTools, HOTKEYS.toggleTerminal, HOTKEYS.toggleRail];

export function browserKey(input: Press, platform: NodeJS.Platform): BrowserKey | null {
  if (input.type !== 'keyDown') return null;
  const mac = platform === 'darwin';
  const key = input.key.toLowerCase();
  if (input.control && !input.meta && !input.alt && key === 'tab') return input.shift ? 'previous-tab' : 'next-tab';
  if (!input.alt && !input.shift && RI_KEYS.some(hotkey => key === hotkey.key.toLowerCase()
    && ('ctrl' in hotkey ? input.control && !input.meta : mac ? input.meta && !input.control : input.control && !input.meta))) return 'ri';
  if (!mac && input.alt && !input.control && !input.shift) {
    if (key === 'arrowleft') return 'back';
    if (key === 'arrowright') return 'forward';
  }
  if (!mac && key === 'f5') return 'reload';
  const command = mac ? input.meta && !input.control : input.control && !input.meta;
  if (!command) return null;
  if (input.alt) return null;
  if (key === '+' || key === '=') return 'zoom-in';
  if (input.shift) {
    if (key === 't') return 'reopen-tab';
    if (key === 'r') return 'reload';
    if (key === ']' || key === '}') return 'next-tab';
    if (key === '[' || key === '{') return 'previous-tab';
    return null;
  }
  if (key === '-') return 'zoom-out';
  if (key === '0') return 'zoom-reset';
  if (/^[1-9]$/.test(key)) return { tab: Number(key) };
  switch (key) {
    case 'l': return 'address';
    case 't': return 'new-tab';
    case 'w': return 'close-tab';
    case 'r': return 'reload';
    case '[': return 'back';
    case ']': return 'forward';
    case 'f': return 'find';
    case 'p': return 'print';
    default: return null;
  }
}

/**
 * Keys from the person's keyboard, as DevTools input for the computer the
 * browser runs on.
 *
 * Two things differ between them. Shortcuts: Command on a Mac is Control
 * everywhere else, so ⌘A from a Mac has to arrive as Ctrl+A on a Linux Home.
 * And on a Mac, editing keys are commands the system normally looks up for the
 * browser, which DevTools input skips, so they go along with the key.
 */
import type { BrowserViewInput } from './viewer-contract';

type KeyInput = Extract<BrowserViewInput, { kind: 'key' }>;

const ALT = 1, CONTROL = 2, META = 4, SHIFT = 8;

export function modifiersFor(modifiers: number, viewerIsMac: boolean, homeIsMac: boolean): number {
  if (viewerIsMac === homeIsMac) return modifiers;
  return (modifiers & ~(CONTROL | META)) | (modifiers & CONTROL ? META : 0) | (modifiers & META ? CONTROL : 0);
}

/** Whether a click or key opens a link behind the page, where the person stays put, rather than in front. */
export function opensBehind(input: Exclude<BrowserViewInput, { kind: 'wheel' | 'text' }>, viewerIsMac: boolean, homeIsMac: boolean): boolean {
  const modifiers = modifiersFor(input.modifiers, viewerIsMac, homeIsMac);
  const behind = (input.kind === 'mouse' && input.button === 'middle') || (modifiers & (homeIsMac ? META : CONTROL)) !== 0;
  return behind && (modifiers & SHIFT) === 0;
}

/** Whether it puts text in the page, which is gone when another loads. Not a shortcut, a scroll or a click. */
export function fillsIn(input: BrowserViewInput): boolean {
  return input.kind === 'text' || (input.kind === 'key' && input.action === 'down' && [...input.key].length === 1 && !(input.modifiers & (CONTROL | META)));
}

/** By modifier (in the order Shift, Control, Alt, Meta) and key, as AppKit has them. */
const MAC_COMMANDS: Record<string, string> = {
  'Backspace': 'deleteBackward', 'Shift+Backspace': 'deleteBackward', 'Delete': 'deleteForward',
  'ArrowLeft': 'moveLeft', 'ArrowRight': 'moveRight', 'ArrowUp': 'moveUp', 'ArrowDown': 'moveDown',
  'Shift+ArrowLeft': 'moveLeftAndModifySelection', 'Shift+ArrowRight': 'moveRightAndModifySelection',
  'Shift+ArrowUp': 'moveUpAndModifySelection', 'Shift+ArrowDown': 'moveDownAndModifySelection',
  'Alt+Backspace': 'deleteWordBackward', 'Alt+Delete': 'deleteWordForward',
  'Alt+ArrowLeft': 'moveWordLeft', 'Alt+ArrowRight': 'moveWordRight',
  'Shift+Alt+ArrowLeft': 'moveWordLeftAndModifySelection', 'Shift+Alt+ArrowRight': 'moveWordRightAndModifySelection',
  'Meta+Backspace': 'deleteToBeginningOfLine',
  'Meta+ArrowLeft': 'moveToLeftEndOfLine', 'Meta+ArrowRight': 'moveToRightEndOfLine',
  'Meta+ArrowUp': 'moveToBeginningOfDocument', 'Meta+ArrowDown': 'moveToEndOfDocument',
  'Shift+Meta+ArrowLeft': 'moveToLeftEndOfLineAndModifySelection', 'Shift+Meta+ArrowRight': 'moveToRightEndOfLineAndModifySelection',
  'Shift+Meta+ArrowUp': 'moveToBeginningOfDocumentAndModifySelection', 'Shift+Meta+ArrowDown': 'moveToEndOfDocumentAndModifySelection',
  'Meta+KeyA': 'selectAll', 'Meta+KeyZ': 'undo', 'Shift+Meta+KeyZ': 'redo',
  'Control+KeyA': 'moveToBeginningOfParagraph', 'Control+KeyE': 'moveToEndOfParagraph', 'Control+KeyK': 'deleteToEndOfParagraph',
  'Control+KeyD': 'deleteForward', 'Control+KeyH': 'deleteBackward',
};

function macCommand(code: string, modifiers: number): string | undefined {
  const parts = [[SHIFT, 'Shift'], [CONTROL, 'Control'], [ALT, 'Alt'], [META, 'Meta']] as const;
  return MAC_COMMANDS[[...parts.filter(([bit]) => modifiers & bit).map(([, name]) => name), code].join('+')];
}

/** The Control and Command keys themselves, when their meaning is swapped. */
function swapped(input: KeyInput): Pick<KeyInput, 'key' | 'code' | 'keyCode'> {
  if (input.key === 'Meta') return { key: 'Control', code: input.code.replace('Meta', 'Control'), keyCode: 17 };
  if (input.key === 'Control') return { key: 'Meta', code: input.code.replace('Control', 'Meta'), keyCode: 91 };
  return input;
}

/** The parameters for DevTools' `Input.dispatchKeyEvent`. */
export function keyEvent(input: KeyInput, viewerIsMac: boolean, homeIsMac: boolean) {
  const { key, code, keyCode } = viewerIsMac === homeIsMac ? input : swapped(input);
  const modifiers = modifiersFor(input.modifiers, viewerIsMac, homeIsMac);
  const base = { key, code, windowsVirtualKeyCode: keyCode, modifiers };
  if (input.action === 'up') return { type: 'keyUp' as const, ...base };
  const shortcut = (modifiers & (CONTROL | META)) !== 0;
  const text = shortcut ? undefined : key === 'Enter' ? '\r' : [...key].length === 1 ? key : undefined;
  const command = homeIsMac ? macCommand(code || key, modifiers) : undefined;
  return {
    type: text ? 'keyDown' as const : 'rawKeyDown' as const,
    ...base,
    ...(text ? { text, unmodifiedText: text } : {}),
    ...(command ? { commands: [command] } : {}),
    ...(input.repeat ? { autoRepeat: true } : {}),
  };
}

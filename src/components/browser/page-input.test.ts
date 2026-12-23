import { describe, expect, it } from 'vitest';
import type { BrowserViewInput } from '@/lib/browser/viewer-contract';
import { BACKSPACE, canWait, ClickCounter, ENTER, fit, keyInput, modifiersOf, queueInput, typed } from './page-input';

const pressed = (key: string, extra: Partial<Parameters<typeof keyInput>[0]> = {}) => ({ key, code: `Key${key.toUpperCase()}`, keyCode: key.toUpperCase().charCodeAt(0), repeat: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, getModifierState: () => false, ...extra }) as Parameters<typeof keyInput>[0];
const move = (x: number): BrowserViewInput => ({ kind: 'mouse', action: 'move', x, y: 0, on: { tabId: 'tab', width: 800, height: 600 }, modifiers: 0 });
const wheel = (dy: number, x = 5): BrowserViewInput => ({ kind: 'wheel', x, y: 5, dx: 0, dy, modifiers: 0 });

describe('keys', () => {
  it('sends a key as a key, with what is held', () => {
    expect(keyInput(pressed('a'), true)).toEqual({ kind: 'key', action: 'down', key: 'a', code: 'KeyA', keyCode: 65, modifiers: 0 });
    expect(modifiersOf(pressed('a', { metaKey: true, shiftKey: true }))).toBe(12);
  });

  it('leaves keys that only start a character for the field to finish', () => {
    expect(keyInput(pressed('Dead'), true)).toBeNull();
    expect(keyInput(pressed('Process'), false)).toBeNull();
    expect(keyInput(pressed('Unidentified'), false)).toBeNull();
  });
});

describe('what an on-screen keyboard typed', () => {
  const text = (value: string): BrowserViewInput => ({ kind: 'text', text: value });
  it.each([
    ['a word', 'pla', 'plan', [text('n')]],
    ['a suggestion that swaps the end', 'thursdya', 'thursday', [...BACKSPACE, ...BACKSPACE, text('ay')]],
    ['a deletion', 'plan', 'pla', BACKSPACE],
    ['a new line', 'plan', 'plan\n', ENTER],
    ['nothing', 'plan', 'plan', []],
  ])('reads %s', (_name, before, after, events) => { expect(typed(before, after)).toEqual(events); });

  it('deletes an emoji as the one character it is', () => {
    expect(typed('ok 👋', 'ok ')).toEqual(BACKSPACE);
  });
});

describe('what can wait for the next frame', () => {
  it('keeps the latest move and adds scrolling up, in between clicks', () => {
    const queue: BrowserViewInput[] = [];
    for (const event of [move(1), move(2), wheel(10), wheel(15), move(3), move(4)]) queueInput(queue, event);
    expect(queue).toEqual([move(2), wheel(25), move(4)]);
    expect(canWait(move(1)) && canWait(wheel(1))).toBe(true);
    expect(canWait({ kind: 'text', text: 'a' })).toBe(false);
  });
});

describe('clicks', () => {
  it('counts quick ones in one place, and starts again elsewhere or later', () => {
    const clicks = new ClickCounter();
    expect([clicks.press(0, 10, 10, 'left'), clicks.press(200, 11, 10, 'left'), clicks.press(400, 10, 11, 'left')]).toEqual([1, 2, 3]);
    expect(clicks.press(500, 60, 10, 'left')).toBe(1);
    expect(clicks.press(2_000, 60, 10, 'left')).toBe(1);
    expect(clicks.press(2_100, 60, 10, 'right')).toBe(1);
  });
});

describe('fitting the picture', () => {
  it('fills the space at the zoom asked for, and shrinks a wider page to fit', () => {
    expect(fit({ width: 900, height: 600 }, { width: 900, height: 600 }, 1)).toEqual({ scale: 1, left: 0 });
    expect(fit({ width: 900, height: 600 }, { width: 450, height: 300 }, 2)).toEqual({ scale: 2, left: 0 });
    // An agent keeps its desktop-sized page while someone watches from a phone.
    expect(fit({ width: 390, height: 600 }, { width: 1280, height: 879 }, 1)).toEqual({ scale: 390 / 1280, left: 0 });
  });
});

import { describe, expect, it } from 'vitest';
import { keyEvent, modifiersFor, opensBehind } from './viewer-keys';

const key = (key: string, code: string, keyCode: number, modifiers = 0) => ({ kind: 'key' as const, action: 'down' as const, key, code, keyCode, modifiers });

describe('keys for the computer the browser runs on', () => {
  it('sends a letter as a key that types it, and a shortcut as one that does not', () => {
    expect(keyEvent(key('a', 'KeyA', 65), true, true)).toMatchObject({ type: 'keyDown', text: 'a', key: 'a' });
    expect(keyEvent(key('Enter', 'Enter', 13), false, false)).toMatchObject({ type: 'keyDown', text: '\r' });
    expect(keyEvent(key('Tab', 'Tab', 9), false, false)).toMatchObject({ type: 'rawKeyDown' });
    expect(keyEvent(key('a', 'KeyA', 65, 2), false, false)).toEqual({ type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
    expect(keyEvent({ ...key('a', 'KeyA', 65), action: 'up' }, true, true)).toMatchObject({ type: 'keyUp' });
  });

  it('names the editing command on a Mac, where the system would', () => {
    expect(keyEvent(key('a', 'KeyA', 65, 4), true, true)).toMatchObject({ commands: ['selectAll'], type: 'rawKeyDown' });
    expect(keyEvent(key('Backspace', 'Backspace', 8, 1), true, true)).toMatchObject({ commands: ['deleteWordBackward'] });
    expect(keyEvent(key('ArrowLeft', 'ArrowLeft', 37, 12), true, true)).toMatchObject({ commands: ['moveToLeftEndOfLineAndModifySelection'] });
    expect(keyEvent(key('a', 'KeyA', 65, 4), true, false)).not.toHaveProperty('commands');
  });

  it('knows which clicks open a link behind the page', () => {
    const click = (modifiers: number, button: 'left' | 'middle' = 'left') => ({ kind: 'mouse' as const, action: 'down' as const, x: 1, y: 1, on: { tabId: 'tab', width: 800, height: 600 }, button, modifiers });
    expect([click(0), click(8), click(4 | 8), click(8, 'middle')].map(input => opensBehind(input, true, true))).toEqual([false, false, false, false]);
    expect([click(4), click(0, 'middle')].map(input => opensBehind(input, true, true))).toEqual([true, true]);
    // Command from a Mac is Control on a Linux Home. Control on a Mac is the other button.
    expect(opensBehind(click(4), true, false)).toBe(true);
    expect(opensBehind(click(2), true, true)).toBe(false);
  });

  it('turns Command into Control for another kind of computer, and back', () => {
    expect(modifiersFor(4 | 8, true, false)).toBe(2 | 8);
    expect(modifiersFor(2, false, true)).toBe(4);
    expect(modifiersFor(4, true, true)).toBe(4);
    expect(keyEvent(key('a', 'KeyA', 65, 4), true, false)).toMatchObject({ modifiers: 2, key: 'a' });
    expect(keyEvent(key('a', 'KeyA', 65, 2), false, true)).toMatchObject({ modifiers: 4, commands: ['selectAll'] });
    expect(keyEvent(key('Meta', 'MetaLeft', 91, 4), true, false)).toMatchObject({ key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, modifiers: 2 });
  });
});

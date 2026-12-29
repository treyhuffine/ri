'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { HOTKEYS, isMacPlatform, matchesHotkey } from '@/constants/commands';
import type { BrowserViewHandle } from '@/hooks/use-browser-view';
import { copyLater } from '@/lib/client/copy-later';
import type { BrowserViewInput } from '@/lib/browser/viewer-contract';
import { BACKSPACE, keyInput, typed } from './page-input';

/** Something to delete, so an on-screen keyboard's Backspace has an effect to notice. */
const FILLER = '\u200b'.repeat(12);
/** Ri's own keys, which still work while the page has the keyboard. */
const OURS = [HOTKEYS.toggleTools, HOTKEYS.toggleTerminal, HOTKEYS.toggleRail];

/**
 * A hidden field that holds the keyboard for the page. Keys go to the page as
 * keys. What only exists as text (an on-screen keyboard's words, an accent, a
 * paste, another script) is read back out of the field.
 */
export function usePageKeyboard(fieldRef: RefObject<HTMLTextAreaElement | null>, { view, touch, onAddress, onFind }: {
  view: BrowserViewHandle; touch: boolean; onAddress: () => void; onFind: () => void;
}): void {
  const latest = useRef({ view, touch, onAddress, onFind });
  useEffect(() => { latest.current = { view, touch, onAddress, onFind }; });

  useEffect(() => {
    const element = fieldRef.current;
    if (!element) return;
    const mac = isMacPlatform();
    const down = new Map<string, Extract<BrowserViewInput, { kind: 'key' }>>();
    let known = FILLER;
    let composing = false;
    const send = (...events: BrowserViewInput[]) => latest.current.view.send(...events);
    const reset = () => { element.value = FILLER; element.setSelectionRange(FILLER.length, FILLER.length); known = FILLER; };
    const release = () => { for (const key of down.values()) send({ ...key, action: 'up' }); down.clear(); };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || composing) return;
      if (OURS.some(hotkey => matchesHotkey(event, hotkey))) return;
      event.stopPropagation();
      const { view, onAddress, onFind } = latest.current;
      const shortcut = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      const done = (action: () => void) => { event.preventDefault(); action(); };
      if (matchesHotkey(event, HOTKEYS.browserAddress)) return done(onAddress);
      if (matchesHotkey(event, HOTKEYS.browserFind)) return done(onFind);
      if (matchesHotkey(event, HOTKEYS.browserReload)) return done(() => void view.run({ kind: 'reload' }));
      if (matchesHotkey(event, HOTKEYS.navigateBack)) return done(() => void view.run({ kind: 'back' }));
      if (matchesHotkey(event, HOTKEYS.navigateForward)) return done(() => void view.run({ kind: 'forward' }));
      if (shortcut && !event.shiftKey && !event.altKey) {
        const letter = event.key.toLowerCase();
        // The paste event brings the text itself.
        if (letter === 'v') return;
        if (letter === 'c' || letter === 'x') return done(() => void copyLater(view.copy(letter === 'x')));
        // Windows and tabs belong to whatever Ri itself is running in.
        if (['t', 'w', 'n', 'q', 'm', 'h', ','].includes(letter)) return;
      }
      const input = keyInput(event, mac);
      if (!input) return;
      event.preventDefault();
      if (known !== FILLER) reset();
      if (input.kind !== 'key') return send(input);
      // A Mac never says a key came up while ⌘ is held.
      if (mac && event.metaKey && event.key !== 'Meta') return send(input, { ...input, action: 'up' });
      down.set(event.code || event.key, input);
      send(input);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      const key = down.get(event.code || event.key);
      if (!key) return;
      event.stopPropagation();
      down.delete(event.code || event.key);
      send({ ...key, action: 'up' });
    };
    const read = () => {
      const now = element.value;
      if (now.startsWith(FILLER) || !known.startsWith(FILLER)) send(...typed(known, now));
      else send(...Array.from({ length: Math.max(1, known.length - now.length) }, () => BACKSPACE).flat());
      known = now;
      // Emptying it mid-word would lose the keyboard's suggestions for that word.
      if (!composing && (!latest.current.touch || now.length < FILLER.length || /[\n]$/.test(now) || now.length > 400)) reset();
    };
    // On a computer another script is composed in full before it's typed. On a phone every word is composed.
    const onInput = () => { if (!composing || latest.current.touch) read(); };
    const onCompositionStart = () => { composing = true; };
    const onCompositionEnd = () => { composing = false; if (element.value !== known) read(); };
    const onPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData('text/plain');
      event.preventDefault();
      event.stopPropagation();
      if (text) send({ kind: 'text', text: text.slice(0, 100_000) });
    };
    const onBlur = () => { composing = false; release(); reset(); };

    reset();
    element.addEventListener('keydown', onKeyDown);
    element.addEventListener('keyup', onKeyUp);
    element.addEventListener('input', onInput);
    element.addEventListener('compositionstart', onCompositionStart);
    element.addEventListener('compositionend', onCompositionEnd);
    element.addEventListener('paste', onPaste);
    element.addEventListener('blur', onBlur);
    return () => {
      release();
      element.removeEventListener('keydown', onKeyDown);
      element.removeEventListener('keyup', onKeyUp);
      element.removeEventListener('input', onInput);
      element.removeEventListener('compositionstart', onCompositionStart);
      element.removeEventListener('compositionend', onCompositionEnd);
      element.removeEventListener('paste', onPaste);
      element.removeEventListener('blur', onBlur);
    };
  }, [fieldRef]);
}

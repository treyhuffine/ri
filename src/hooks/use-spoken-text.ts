'use client';

import { draftChanged, hear, startSpeaking, unsay, wordsAfter, type Edit, type Spoken } from '@/lib/voice/spoken-draft';
import { textChange } from '@/lib/voice/spoken-text';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';

/** Someone who typed this recently is still typing, so their caret stays where it is. */
const TYPING_MS = 1_000;
/** Someone who did something this recently is reading where they are, so the box doesn't scroll away from it. */
const READING_MS = 3_000;

interface Options {
  area: RefObject<HTMLTextAreaElement | null>;
  text: string;
  /** The longest the text can be. */
  limit: number;
  /** `spoken`: words went in, rather than came out. */
  onText: (text: string, spoken: boolean) => void;
}

/**
 * Words being spoken into a plain text box, as real text that can be corrected
 * while the person is still speaking. The message box has the same in
 * `src/components/chat/editor/dictation.ts`, and `spoken-draft.ts` has the
 * rules both follow. `keyboard` goes on the box.
 */
export function useSpokenText({ area, text, limit, onText }: Options) {
  const spoken = useRef<Spoken | null>(null);
  /** The text as it is now, also before it's drawn. */
  const now = useRef(text);
  /** Where the box goes once it has its new size, and whether it follows the words. */
  const scroll = useRef<{ top: number; follows: boolean } | null>(null);
  /** Where it was left after the last words. Still there, nobody scrolled. */
  const left = useRef<number | null>(null);
  /** When the person last typed. */
  const touchedAt = useRef(0);
  const changed = useRef(onText);
  /**
   * A phone's keyboard is putting a word together, letter by letter. Changing
   * the text under it makes it write the word again after what it had so far,
   * so new words wait until the word is done, or left alone for a moment.
   */
  const [composing, setComposing] = useState(false);
  const pause = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const waiting = useRef<{ heard: string; since: number }[]>([]);
  /** Finished words there's no room for. */
  const [unadded, setUnadded] = useState('');

  useLayoutEffect(() => {
    changed.current = onText;
    if (text !== now.current) {
      // Not from here: they typed it.
      if (spoken.current) spoken.current = draftChanged(spoken.current, textChange(now.current, text), now.current, text, Date.now());
      now.current = text;
      touchedAt.current = Date.now();
      return;
    }
    const box = area.current;
    if (!box || !scroll.current) return;
    box.scrollTo({ top: scroll.current.top });
    left.current = scroll.current.follows ? box.scrollTop : null;
    scroll.current = null;
  });
  useEffect(() => () => clearTimeout(pause.current), []);

  const write = useCallback((edits: Edit[], added: { at: number; end: number } | null, isSpoken: boolean) => {
    if (!edits.length) return;
    now.current = applyEdits(now.current, edits);
    const box = area.current;
    if (box) {
      const moved = (at: number) => edits.reduce((sum, { from, to, text: into }) => to < at || (to === at && to > from) ? sum + into.length - (to - from) : from < at && at < to ? sum + from - at : sum, at);
      const { selectionStart, selectionEnd, scrollTop } = box;
      // The caret goes along at the end of the words, until someone is writing there.
      const along = selectionStart === selectionEnd && selectionStart === added?.at && Date.now() - (spoken.current?.typedAt ?? 0) > TYPING_MS;
      const follows = scroll.current?.follows ?? (box.scrollHeight - scrollTop - box.clientHeight <= 4 || left.current === scrollTop);
      const busy = document.activeElement === box && !along && Date.now() - touchedAt.current < READING_MS;
      fill(box, now.current, along ? added!.end : moved(selectionStart), along ? added!.end : moved(selectionEnd));
      scroll.current = { top: follows && !busy ? box.scrollHeight : scrollTop, follows };
    }
    changed.current(now.current, isSpoken);
  }, [area]);

  /** False when there's no room for it. Nothing changes then. */
  const put = useCallback((heard: string, since: number): boolean => {
    const result = hear(spoken.current ?? startSpeaking(now.current.length), heard, since, now.current);
    if (applyEdits(now.current, result.edits).length > limit) return false;
    write(result.edits, result.added, true);
    spoken.current = result.spoken;
    return true;
  }, [limit, write]);

  const show = useCallback((heard: string, since: number): void => {
    if (composing) waiting.current.push({ heard, since }); else put(heard, since);
  }, [composing, put]);
  useLayoutEffect(() => {
    // One by one, since each has its own time and what's typed goes between them.
    if (!composing) for (const { heard, since } of waiting.current.splice(0)) put(heard, since);
  }, [composing, put]);

  const keyboard = useMemo(() => {
    const over = (after: number) => { clearTimeout(pause.current); pause.current = setTimeout(() => setComposing(false), after); };
    const on = () => { setComposing(true); over(TYPING_MS); };
    // Firefox says it's over before it hands over the word.
    return { onCompositionStart: on, onCompositionUpdate: on, onCompositionEnd: () => over(0) };
  }, []);

  return useMemo(() => ({
    unadded,
    keyboard,
    start: () => { waiting.current = []; left.current = null; spoken.current = startSpeaking(now.current.length); },
    show,
    /** The finished text. False when it isn't in: there's no room for it, and `unadded` has what's missing, or a word is still being put together. */
    finish: (heard: string, since: number): boolean => {
      if (composing) return false;
      const fits = put(heard, since);
      setUnadded(fits ? '' : wordsAfter(spoken.current?.heard ?? '', heard));
      if (fits) spoken.current = null;
      return fits;
    },
    /** Takes out what was said, with the corrections to it. */
    discard: () => {
      waiting.current = [];
      if (spoken.current) write(unsay(spoken.current, now.current), null, false);
      spoken.current = null;
    },
    /** The words so far stay as they are, and nothing more comes. */
    end: () => { waiting.current = []; spoken.current = null; setUnadded(''); },
  }), [unadded, keyboard, composing, show, put, write]);
}

const applyEdits = (text: string, edits: Edit[]) => [...edits].reverse().reduce((into, edit) => into.slice(0, edit.from) + edit.text + into.slice(edit.to), text);

/** Into the box at once, not when it's next drawn. A key pressed in between would bring back the text without the new words. */
function fill(box: HTMLTextAreaElement, text: string, from: number, to: number): void {
  box.value = text;
  // Setting a caret in a box they aren't in would take them there in Safari.
  if (document.activeElement === box) box.setSelectionRange(from, to);
}

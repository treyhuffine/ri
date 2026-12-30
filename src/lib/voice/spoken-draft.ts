/**
 * Where spoken words go in a draft that's being written at the same time.
 *
 * Words go into the draft as real text the moment they come, so they can be
 * corrected while the person is still speaking. This decides where each one
 * goes, and what a later reading of the same words may still change:
 *
 * - The next words go after the last ones, or after what was typed there.
 * - Words come a second or more after they're said. Someone who says "meet
 *   with" and goes straight on to type a name gets "meet with", then the name.
 *   So what counts is when it was said, not when it came.
 * - What the person changed is theirs. The last, more accurate reading only
 *   touches words that are still as they came.
 *
 * It knows nothing about editors: a draft is text with places in it. The
 * message box (`dictation.ts`) and Quick Capture both use it (docs/voice.md).
 */

/** A file or a mention in a draft. */
export const CHIP = '\ufffc';
/** The draft, one character for each place. A line break is "\n", and a file or a mention is `CHIP`. */
export interface Draft { slice(from: number, to: number): string }
/** How a change moved the places in a draft. */
export interface Change {
  /** Where a place went. `side`: which side of text put exactly there it ends up on. */
  to(at: number, side: -1 | 1): number;
  /** Both sides of it were replaced. */
  gone(at: number): boolean;
}
export interface Edit { from: number; to: number; text: string }

/** One word, with the space before it, or the punctuation after one. */
interface Word {
  /** As the model wrote it. */
  heard: string;
  /** As it was put in the draft. */
  text: string;
  from: number;
  to: number;
  /** Words said without anything typed between them. */
  run: number;
}
export interface Spoken {
  /** Everything heard so far. */
  heard: string;
  words: Word[];
  /** Where the next words go. */
  place: number;
  /** Where the person typed on after the words, and since when. What was said before that still goes in front of it. */
  typed: { at: number; since: number }[];
  /** What's between the last word and the place was typed on after it, so it isn't a correction. */
  apart: boolean;
  /** When they last typed or erased at the place. */
  typedAt: number;
  /** They're changing the last word, not typing on after it. */
  fixing: boolean;
  /** Nothing new was said before this. */
  since: number;
}

/** A gap this long in someone's typing means they may have spoken in it. */
const PAUSE_MS = 700;
const WORDS = /\s*[\p{L}\p{M}\p{N}'’]+|\s*[^\s\p{L}\p{M}\p{N}'’]+/gu;
const isStop = (text: string) => /^[.,;:!?…]/u.test(text);
const isLetter = (text: string) => /^[\p{L}\p{M}\p{N}]/u.test(text);
const tidy = (text: string) => text.trim().replace(/\s+/g, ' ');
const split = (text: string): string[] => tidy(text).match(WORDS) ?? [];

export const startSpeaking = (place: number): Spoken => ({ heard: '', words: [], place, typed: [], apart: false, typedAt: 0, fixing: false, since: 0 });

/** Where words said after `since` go. */
const whereFor = ({ typed, place }: Spoken, since: number) => typed.find((on) => since < on.since)?.at ?? place;
/** Where words that haven't come yet will go. */
export const nextPlace = (spoken: Spoken): number => whereFor(spoken, spoken.since);

/** The draft changed, by the person's hand, from `was` to `draft`. */
export function draftChanged(spoken: Spoken, change: Change, was: Draft, draft: Draft, now: number): Spoken {
  const { place } = spoken;
  const before = change.to(place, -1);
  const after = change.to(place, 1);
  const words = spoken.words.map((word) => { const from = change.to(word.from, 1); return { ...word, from, to: Math.max(from, change.to(word.to, -1)) }; });
  // All of it was replaced: there's no telling where they were, so what comes next goes after it.
  if (change.gone(place)) return { ...spoken, words, place: after, typed: [], typedAt: now, fixing: false };

  const text = draft.slice(before, after);
  // A file that's taken out, or whose upload failed, isn't a word being changed.
  const erased = place > 0 && change.to(place - 1, 1) >= before && was.slice(place - 1, place) !== CHIP;
  const typed = spoken.typed.map((on) => ({ ...on, at: change.to(on.at, -1) })).filter((on) => on.at < before);
  if (!text && !erased) return { ...spoken, words, place: after, typed };
  const glued = isLetter(text) && isLetter(draft.slice(before - 1, before));
  const fixing = spoken.fixing || (!typed.length && (erased || glued));
  const on = !!text && !fixing && !glued && (!typed.length || now - spoken.typedAt > PAUSE_MS);
  if (on) typed.push({ at: before, since: now });
  return { ...spoken, words, place: after, typed, apart: spoken.apart || on, typedAt: now, fixing };
}

export interface Heard {
  spoken: Spoken;
  /** What to change in the draft. The places are as they were before any of it. */
  edits: Edit[];
  /** New words went in at `at`, and end at `end` once all of it is done. */
  added: { at: number; end: number } | null;
}

/**
 * All the words so far, or the finished text. `since`: the new ones were said
 * after this. Words that are still as they came become what the text says now.
 */
export function hear(spoken: Spoken, text: string, since: number, draft: Draft): Heard {
  const said = split(text);
  const { words } = spoken;
  since = Math.max(since, spoken.since);
  const edits: Edit[] = [];
  const next: Word[] = [];
  let moved = 0;
  let added: Heard['added'] = null;
  let trailing = 0;
  const wanted = whereFor(spoken, since);
  let spot = wanted;

  /** Changes this part of the draft, and says where it starts now. */
  const change = (from: number, to: number, into: string): number => {
    const at = from + moved;
    if (draft.slice(from, to) !== into) edits.push({ from, to, text: into });
    moved += into.length - (to - from);
    return at;
  };
  const lay = (heard: string[], texts: string[], at: number, run: number) => {
    heard.forEach((word, n) => { next.push({ heard: word, text: texts[n], from: at, to: at += texts[n].length, run }); });
  };
  /** As they came: nothing changed in them, and nothing typed onto the end. */
  const untouched = (from: number, to: number) => {
    const end = words[to - 1].to;
    return draft.slice(words[from].from, end) === words.slice(from, to).map((word) => word.text).join('')
      && (words[to]?.from === end || !isLetter(draft.slice(end, end + 1)));
  };

  let done = 0;
  const copy = (until: number) => { for (; done < until; done++) next.push({ ...words[done], from: words[done].from + moved, to: words[done].to + moved }); };
  for (const { from, to, at, end } of differences(words.map((word) => word.heard), said)) {
    copy(from);
    done = to;
    const old = words.slice(from, to);
    let instead = said.slice(at, end);
    let on: string[] = [];
    const theirs = old.length ? !untouched(from, to) : from < words.length && !untouched(Math.max(0, from - 1), from + 1);
    if (to === words.length) {
      // The end of what was heard. Some of this takes the place of those words, and the rest was said after them.
      const stands = !old.length ? 0 : !theirs && old.at(-1)!.to === spot ? instead.length : standIn(old.map((word) => word.heard), instead);
      on = instead.slice(stands);
      instead = instead.slice(0, stands);
      // They typed the full stop before the model wrote it. The rest is the next sentence.
      if (on.length && isStop(on[0]) && isStop(draft.slice(spot, spot + 1))) spot++;
    }
    const run = (old[0] ?? words[from] ?? words.at(-1))?.run ?? 0;
    if (theirs) {
      const start = (old[0] ?? words[from]).from + moved;
      const stop = (old.at(-1) ?? words[from - 1] ?? words[from]).to + moved;
      instead.forEach((word, n) => next.push({ heard: word, text: word, from: n ? Math.max(start, stop) : start, to: Math.max(start, stop), run }));
    } else if (old.length || instead.length) {
      const start = (old[0] ?? words[from]).from;
      const texts = fit(instead, draft.slice(start - 1, start), !next.length);
      lay(instead, texts, change(start, old.at(-1)?.to ?? start, texts.join('')), run);
    }
    if (!on.length) continue;
    const texts = fit(on, draft.slice(spot - 1, spot), !next.length);
    const put = texts.join('');
    const after = draft.slice(spot, spot + 1);
    trailing = put && after && !/^[\s.,;:!?)\]}”’"']/u.test(after) ? 1 : 0;
    const start = change(spot, spot, put + ' '.repeat(trailing));
    lay(on, texts, start, spoken.apart && wanted === spoken.place ? run + 1 : run);
    if (put) added = { at: spot, end: start + put.length };
  }
  copy(words.length);

  const movedTo = (at: number) => edits.reduce((sum, edit) => edit.to <= at ? sum + edit.text.length - (edit.to - edit.from) : sum, at) - (added?.at === at ? trailing : 0);
  return {
    edits, added,
    spoken: {
      heard: tidy(text), words: next, place: movedTo(spoken.place), since,
      typed: spoken.typed.filter((on) => since < on.since).map((on) => ({ ...on, at: movedTo(on.at === wanted ? spot : on.at) })),
      apart: spoken.apart && !(added && wanted === spoken.place), typedAt: spoken.typedAt, fixing: spoken.fixing && !added,
    },
  };
}

/** Takes out what was said, with the person's corrections to it. What they typed between or after stays. */
export function unsay({ words, place, apart }: Spoken, draft: Draft): Edit[] {
  const edits: Edit[] = [];
  for (let first = 0; first < words.length;) {
    let last = first;
    while (words[last + 1]?.run === words[first].run) last++;
    const { from } = words[first];
    let to = last === words.length - 1 && !apart ? place : words[last].to;
    // "Jon" that was made "John" is all one word.
    while (isLetter(draft.slice(to, to + 1)) && isLetter(draft.slice(to - 1, to))) to++;
    const before = draft.slice(from - 1, from);
    if (to > from && draft.slice(to, to + 1) === ' ' && (!before || /\s/u.test(before))) to++;
    if (to > from) edits.push({ from, to, text: '' });
    first = last + 1;
  }
  return edits;
}

/** What the finished text says beyond the words that are in the draft already. */
export function wordsAfter(heard: string, text: string): string {
  const old = split(heard);
  const said = split(text);
  if (!old.length) return tidy(text);
  const tail = differences(old, said).at(-1);
  if (tail?.to !== old.length) return '';
  const rest = said.slice(tail.at + (tail.to > tail.from ? standIn(old.slice(tail.from), said.slice(tail.at)) : 0)).join('').trim();
  return /[\p{L}\p{N}]/u.test(rest) ? rest : '';
}

/** Words as they read after what's in front of them. `first`: nothing was said yet. */
function fit(words: string[], before: string, first: boolean): string[] {
  const texts = [...words];
  // The person ended the sentence already.
  if (texts.length && isStop(texts[0]) && isStop(before)) texts[0] = '';
  const start = texts.findIndex(Boolean);
  if (start === -1) return texts;
  if (/^\s/u.test(texts[start])) { if (!before || /[\s([{“‘]/u.test(before)) texts[start] = texts[start].trimStart(); }
  else if (first && before && !/[\s([{“‘"']/u.test(before)) texts[start] = ` ${texts[start]}`;
  return texts;
}

/** Where two readings differ: these words of the old one are those of the new one. */
function differences(old: string[], said: string[]): { from: number; to: number; at: number; end: number }[] {
  let start = 0;
  while (start < old.length && start < said.length && old[start] === said[start]) start++;
  let left = old.length;
  let right = said.length;
  while (left > start && right > start && old[left - 1] === said[right - 1]) { left--; right--; }
  const rows = left - start;
  const columns = right - start;
  // The longest run of words both have, from each place on.
  const shared = Array.from({ length: rows + 1 }, () => new Uint16Array(columns + 1));
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      shared[i][j] = old[start + i] === said[start + j] ? shared[i + 1][j + 1] + 1 : Math.max(shared[i + 1][j], shared[i][j + 1]);
    }
  }
  const found: { from: number; to: number; at: number; end: number }[] = [];
  let [i, j] = [0, 0];
  while (i < rows || j < columns) {
    const [from, at] = [i, j];
    while (i < rows || j < columns) {
      if (i < rows && j < columns && old[start + i] === said[start + j]) break;
      if (j >= columns || (i < rows && shared[i + 1][j] >= shared[i][j + 1])) i++; else j++;
    }
    if (i > from || j > at) found.push({ from: start + from, to: start + i, at: start + at, end: start + j });
    while (i < rows && j < columns && old[start + i] === said[start + j]) { i++; j++; }
  }
  return found;
}

/** How many of the new words are those old ones heard again. "to day", now "today and more": the first. */
function standIn(old: string[], said: string[]): number {
  const from = old.join('').toLowerCase();
  const into = said.join('').toLowerCase();
  if (from.length * into.length > 4_000_000) return Math.min(old.length, said.length);
  // The changes it takes to make `from` into each beginning of `into`.
  let costs = Array.from({ length: into.length + 1 }, (_, n) => n);
  for (let i = 1; i <= from.length; i++) {
    const row = [i];
    for (let j = 1; j <= into.length; j++) row[j] = Math.min(row[j - 1] + 1, costs[j] + 1, costs[j - 1] + (from[i - 1] === into[j - 1] ? 0 : 1));
    costs = row;
  }
  let best = 0;
  let length = 0;
  let least = costs[0];
  said.forEach((word, n) => { length += word.length; if (costs[length] <= least) { least = costs[length]; best = n + 1; } });
  return best;
}

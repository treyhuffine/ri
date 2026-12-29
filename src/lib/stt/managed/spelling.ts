/**
 * How the person spells their own words: names, products, jargon.
 *
 * Each entry is the spelling, and optionally what it gets heard as. Ri does
 * two things with them, both on this computer. The engine is told the
 * spellings, which nudges it toward them (its own feature, and only when it
 * transcribes a finished recording). Then this rewrites what it wrote,
 * by rule: a run of up to four words that has the same letters as a spelling,
 * whatever the spaces, hyphens and capitals, or that is one of its "heard as"
 * forms, becomes that spelling. Nothing is guessed, and no model rewrites
 * anything.
 */
import { z } from 'zod/v4';

export const MAX_SPELLINGS = 100;
const phrase = z.string().trim().min(1).max(50).transform((text) => text.replace(/\s+/g, ' '));
export const spellingSchema = z.object({ word: phrase, heardAs: z.array(phrase).max(8).default([]) }).strict();
export const spellingsSchema = z.array(spellingSchema).max(MAX_SPELLINGS);
export type Spelling = z.infer<typeof spellingSchema>;

const MAX_WORDS = 4;
/** Letters and digits only, in lower case: "Tip-tap" and "tiptap" are the same. */
const key = (text: string) => text.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

export function makeSpeller(spellings: readonly Spelling[]): (text: string) => string {
  const known = new Map<string, string>();
  // One letter left of "C#" would claim every "C".
  for (const { word } of spellings) if (key(word).length > 1) known.set(key(word), word);
  // What someone says a word is heard as wins over a word that happens to match.
  for (const { word, heardAs } of spellings) for (const heard of heardAs) if (key(heard)) known.set(key(heard), word);
  if (!known.size) return (text) => text;

  return (text) => {
    const words = [...text.matchAll(/[\p{L}\p{M}\p{N}](?:[^\s]*[\p{L}\p{M}\p{N}])?/gu)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
    let output = '';
    let copied = 0;
    for (let at = 0; at < words.length;) {
      let used = 0;
      for (let count = Math.min(MAX_WORDS, words.length - at); count > 0 && !used; count--) {
        const last = words[at + count - 1];
        const said = text.slice(words[at].start, last.end);
        // A comma or a full stop between two words means they aren't one name.
        if (/[^\p{L}\p{M}\p{N}\s'’-]\s/u.test(said) || /[\n\r]/.test(said)) continue;
        const possessive = /['’]s$/iu.exec(said)?.[0] ?? '';
        const whole = known.get(key(said));
        const word = whole ?? (possessive ? known.get(key(said.slice(0, -possessive.length))) : undefined);
        if (word === undefined) continue;
        output += text.slice(copied, words[at].start) + word + (whole === undefined ? possessive : '');
        copied = last.end;
        used = count;
      }
      at += used || 1;
    }
    return output + text.slice(copied);
  };
}

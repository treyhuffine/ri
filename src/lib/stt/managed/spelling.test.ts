import { describe, expect, it } from 'vitest';
import { makeSpeller, MAX_SPELLINGS, spellingsSchema } from './spelling';

const spell = (text: string, ...list: Array<string | [string, ...string[]]>) =>
  makeSpeller(list.map((entry) => (typeof entry === 'string' ? { word: entry, heardAs: [] } : { word: entry[0], heardAs: entry.slice(1) })))(text);

describe('the person’s spellings', () => {
  it('joins and capitalizes a name however it was split', () => {
    expect(spell('I like tip tap and Tip-Tap, and tiptap.', 'Tiptap')).toBe('I like Tiptap and Tiptap, and Tiptap.');
    expect(spell('open git hub now', 'GitHub')).toBe('open GitHub now');
  });
  it('replaces what a word is heard as', () => {
    expect(spell('Ask Marin Holoway about rye.', ['Maren Holloway', 'marin holoway'], ['Ri', 'rye'])).toBe('Ask Maren Holloway about Ri.');
  });
  it('keeps the rest of the sentence exactly as it was', () => {
    expect(spell('  “rye’s” plan,\n rye!  ', ['Ri', 'rye'])).toBe('  “Ri’s” plan,\n Ri!  ');
  });
  it('never reaches across a sentence or a line', () => {
    expect(spell('It was a tip. Tap here.', 'Tiptap')).toBe('It was a tip. Tap here.');
    expect(spell('tip\ntap', 'Tiptap')).toBe('tip\ntap');
  });
  it('never changes part of a word', () => {
    expect(spell('The ryegrass is dry.', ['Ri', 'rye'])).toBe('The ryegrass is dry.');
  });
  it('leaves a spelling made of one letter and signs alone unless it’s told how it sounds', () => {
    expect(spell('Vitamin C helps.', 'C#')).toBe('Vitamin C helps.');
    expect(spell('Write it in see sharp.', ['C#', 'see sharp'])).toBe('Write it in C#.');
  });
  it('takes the longest match', () => {
    expect(spell('new york times', 'New York', 'New York Times')).toBe('New York Times');
  });
  it('is the same text without any', () => {
    expect(spell('Nothing changes.')).toBe('Nothing changes.');
  });
  it('works for other scripts', () => {
    expect(spell('я люблю москву', 'Москву')).toBe('я люблю Москву');
  });
  it('is quick for a long text', () => {
    const text = 'The quick brown fox jumps over the lazy dog. '.repeat(4_000);
    const list = Array.from({ length: MAX_SPELLINGS }, (_, index) => `Name${index}`);
    const at = performance.now();
    expect(spell(text, ...list)).toBe(text);
    expect(performance.now() - at).toBeLessThan(2_000);
  });
  it('refuses more than it keeps', () => {
    expect(spellingsSchema.safeParse(Array.from({ length: MAX_SPELLINGS + 1 }, () => ({ word: 'a' }))).success).toBe(false);
    expect(spellingsSchema.parse([{ word: '  New   York ' }])).toEqual([{ word: 'New York', heardAs: [] }]);
  });
});

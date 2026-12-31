import { describe, expect, it } from 'vitest';
import { CHIP, draftChanged, hear, nextPlace, startSpeaking, unsay, wordsAfter, type Edit, type Spoken } from './spoken-draft';
import { textChange } from './spoken-text';

/** Someone writing and speaking in the same box. Times are in seconds. */
class Box {
  spoken: Spoken;
  caret: number;
  constructor(public text = '', at = text.length) { this.caret = at; this.spoken = startSpeaking(at); }
  /** Replaces `what` (or puts text where the caret is), a key at a time, starting now. */
  type(text: string, now: number, what?: string): this {
    if (what !== undefined) this.change(this.text.indexOf(what), this.text.indexOf(what) + what.length, '', now);
    for (const [n, key] of [...text].entries()) this.change(this.caret, this.caret, key, now + n * 0.1);
    return this;
  }
  erase(count: number, now: number): this {
    for (let n = 0; n < count; n++) this.change(this.caret - 1, this.caret, '', now + n * 0.1);
    return this;
  }
  end(): this { this.caret = this.text.length; return this; }
  after(what: string): this { this.caret = this.text.indexOf(what) + what.length; return this; }
  change(from: number, to: number, into: string, now: number): void {
    const before = this.text;
    this.text = before.slice(0, from) + into + before.slice(to);
    this.caret = from + into.length;
    this.spoken = draftChanged(this.spoken, textChange(before, this.text), before, this.text, now * 1000);
  }
  apply(edits: Edit[]): void {
    for (const { from, to, text } of [...edits].reverse()) {
      this.text = this.text.slice(0, from) + text + this.text.slice(to);
      if (this.caret >= to) this.caret += text.length - (to - from);
    }
  }
  /** All the words so far. The new ones were said after `since`. */
  hear(text: string, since = 0): this {
    const { spoken, edits } = hear(this.spoken, text, since * 1000, this.text);
    this.apply(edits);
    this.spoken = spoken;
    // Every word is where it's thought to be, and the next place is a place.
    for (const word of spoken.words) expect(word.from).toBeLessThanOrEqual(word.to);
    expect(nextPlace(spoken)).toBeLessThanOrEqual(this.text.length);
    return this;
  }
  unsay(): this { this.apply(unsay(this.spoken, this.text)); return this; }
}

describe('words as they come', () => {
  it('go in after the last ones, and become what the finished text says', () => {
    const box = new Box('Note:').hear('call').hear('call the dentist').hear('call the dentist about to day');
    expect(box.text).toBe('Note: call the dentist about to day');
    expect(box.hear('Call the dentist about Tuesday, then pay.').text).toBe('Note: Call the dentist about Tuesday, then pay.');
  });

  it('go where the caret was, spaced from what’s around them', () => {
    expect(new Box('Remind me tomorrow', 9).hear('to call').hear('to call Sam').text).toBe('Remind me to call Sam tomorrow');
    expect(new Box('Hello world', 6).hear('big').hear('big red').text).toBe('Hello big red world');
    expect(new Box('(').hear('see below').hear('see below.').text).toBe('(see below.');
    expect(new Box('One\n').hear('two').hear('two three').text).toBe('One\ntwo three');
    // A file or a mention isn't a letter, a space or a stop.
    expect(new Box(CHIP).hear('this one').text).toBe(`${CHIP} this one`);
  });

  it('can still change the last ones, as a spelling of the person’s own does', () => {
    expect(new Box().hear('I use type').hear('I use type script').hear('I use TypeScript daily').text).toBe('I use TypeScript daily');
    expect(new Box().hear('Hel').hear('Hello there').text).toBe('Hello there');
  });
});

describe('a correction', () => {
  it('stays, while the words around it become the more accurate ones', () => {
    const box = new Box().hear('meet with Jon at the cafe').type('John', 5, 'Jon').hear('meet with Jon at the cafe on friday', 6);
    expect(box.text).toBe('meet with John at the cafe on friday');
    expect(box.hear('Meet with Jon at the café on Friday.', 7).text).toBe('Meet with John at the café on Friday.');
  });

  it('stays when it took words out, or put some in', () => {
    const cut = new Box().hear('so um I think we should go').type('', 3, 'um I think ');
    expect(cut.hear('So, um, I think we should go now.', 4).text).toBe('So, we should go now.');
    const more = new Box().hear('the red car').after('the').type(' very big', 3).hear('the red car stopped', 4);
    expect(more.hear('The red car stopped.', 4).text).toMatch(/^[Tt]he very big red car stopped\.$/);
  });

  it('of the last word isn’t split by the next ones, or doubled', () => {
    // Erased and typed again, typed over, and typed onto.
    const erased = new Box().hear('meet with Jon').erase(1, 2).type('hn Smith', 2.5).hear('meet with Jon at noon', 1.5);
    expect(erased.text).toBe('meet with John Smith at noon');
    expect(erased.hear('Meet with Jon at noon.', 3).text).toBe('Meet with John Smith at noon.');
    expect(new Box().hear('meet with Jon').type('John Smith', 2, 'Jon').hear('meet with Jon at noon', 1.5).text).toBe('meet with John Smith at noon');
    expect(new Box().hear('meet with Jon').type('athan', 2).hear('meet with Jon at noon', 1.5).text).toBe('meet with Jonathan at noon');
  });

  it('is kept when the finished text ends differently, with nothing after it lost', () => {
    const box = new Box().hear('see you to day').type('tonight', 2, 'to day');
    expect(box.hear('See you today and bring snacks', 3).text).toBe('See you tonight and bring snacks');
  });

  it('of the last word keeps all that was said after it, whatever the finished text changed before it', () => {
    // What was heard ends like the finished text does, with a full stop, and all the rest is in between.
    const box = new Box().hear('Okay, so meet with Jon.').type('John', 3, 'Jon');
    expect(box.hear('Okay so meet with Jon. Then call Sam.', 4).text).toBe('Okay so meet with John. Then call Sam.');
    // Or with a word that comes back later.
    const word = new Box().hear('Um, give Jon the').type('John', 3, 'Jon');
    expect(word.hear('Give Jon the plan. Then call Sam about the', 4).text).toBe('Give John the plan. Then call Sam about the');
    const comma = new Box().hear('Okay, first Jon,').type('John', 3, 'Jon');
    expect(comma.hear('Okay first Jon, then Sam, and then, I think, Ann.', 4).text).toBe('Okay first John, then Sam, and then, I think, Ann.');
  });

  it('of the last word isn’t doubled when the finished text has a word or two more in front of it', () => {
    const fixed = (heard: string, finished: string) => new Box().hear(heard).type('John', 3, 'Jon').hear(finished, 4).text;
    expect(fixed('I meet Jon', 'I meet with Jon at noon')).toBe('I meet John at noon');
    expect(fixed('Then I meet Jon.', 'Then I will meet up with Jon at noon. Call Sam.')).toBe('Then I will meet John at noon. Call Sam.');
    // What's typed after it stays there, in front of what was said later.
    expect(new Box().hear('I meet Jon').type(' (his brother)', 3).hear('I meet with Jon at noon', 2.5).text).toBe('I meet with Jon at noon (his brother)');
    expect(new Box().hear('I meet Jon').type(' (his brother)', 3).hear('I meet with Jon at noon', 4).text).toBe('I meet with Jon (his brother) at noon');
  });

  it('that ended the sentence leaves one full stop', () => {
    const box = new Box().hear('I went home').type('.', 2);
    expect(box.hear('I went home. Then', 1.5).text).toBe('I went home. Then');
    expect(new Box().hear('I went home').type('.', 2).hear('I went home.', 1.5).text).toBe('I went home.');
  });

  it('that cleared the box starts over', () => {
    const box = new Box().hear('forget all this').type('', 2, 'forget all this').hear('forget all this start again', 3);
    expect(box.text).toBe('start again');
    expect(box.hear('Forget all this. Start again.', 3).text).toMatch(/^\.? ?Start again\.$/);
  });
});

describe('typing at the end', () => {
  it('goes after what was said before it, however late those words come', () => {
    const box = new Box().hear('let’s meet', 0).type(' Xylophone Inc', 2);
    // Said at 1.4 s, here at 2.6 s.
    box.hear('let’s meet with', 1.4);
    expect(box.text).toBe('let’s meet with Xylophone Inc');
    // Said once they stopped typing.
    box.end().hear('let’s meet with and ask them', 4);
    expect(box.text).toBe('let’s meet with Xylophone Inc and ask them');
    expect(box.hear('Let’s meet with and ask them.', 4.5).text).toBe('Let’s meet with Xylophone Inc and ask them.');
  });

  it('keeps its order when they speak and type by turns', () => {
    const box = new Box().hear('one').type(' A', 2).hear('one two', 3).type(' B', 5).hear('one two three', 4.5).hear('one two three four', 6);
    expect(box.text).toBe('one A two three B four');
  });

  it('before anything is said, or before the first words are here', () => {
    expect(new Box().type('Note: ', 1).hear('water the ferns', 2).text).toBe('Note: water the ferns');
    expect(new Box().type(' then lunch', 2).hear('water the ferns', 0).text).toBe('water the ferns then lunch');
  });

  it('leaves punctuation and line breaks where they were typed', () => {
    expect(new Box().hear('buy milk').type(', please', 2).hear('buy milk and eggs', 1.5).text).toBe('buy milk and eggs, please');
    expect(new Box().hear('buy milk').type('\n', 2).hear('buy milk and eggs', 3).text).toBe('buy milk\nand eggs');
  });

  it('isn’t what a file that’s taken out is', () => {
    const box = new Box(CHIP).erase(1, 2);
    expect(box.spoken).toMatchObject({ typedAt: 0, fixing: false });
  });

  it('that’s erased again leaves nothing between the words', () => {
    const box = new Box().hear('one').type(' x', 2).erase(2, 2.5);
    expect(box.hear('one two', 3).text).toBe('one two');
  });
});

describe('discarding', () => {
  it('takes out what was said, and its corrections', () => {
    expect(new Box('Mine').hear('meet with Jon at noon').type('John Smith', 2, 'Jon').unsay().text).toBe('Mine');
    expect(new Box('Mine').hear('meet with Jon').type('athan', 2).unsay().text).toBe('Mine');
    expect(new Box('Hello world', 6).hear('big').unsay().text).toBe('Hello world');
    // The last word, changed twice, with more said after it or not.
    const last = new Box('Mine').hear('meet with Jon').type('John Smith', 2, 'Jon').type('Joan', 3, 'John Smith');
    expect(last.unsay().text).toBe('Mine');
    expect(new Box('Mine').hear('call Jon').type('John', 2, 'Jon').hear('call Jon today', 3).type('Jon', 4, 'John').type('Joan', 5, 'Jon').unsay().text).toBe('Mine');
  });

  it('leaves what was typed between and after', () => {
    expect(new Box('Mine').hear('one two').type(', thanks', 2).hear('one two three', 4).unsay().text).toBe('Mine, thanks');
    expect(new Box().hear('one two').type(' (see the doc)', 2).unsay().text).toBe('(see the doc)');
  });
});

describe('what’s left of a recording whose first words are in the draft', () => {
  it('is what came after them', () => {
    expect(wordsAfter('', 'All of it.')).toBe('All of it.');
    expect(wordsAfter('one two', 'one two three four')).toBe('three four');
    expect(wordsAfter('meet with Jon', 'Meet with John at noon')).toBe('at noon');
    expect(wordsAfter('one two', 'One two.')).toBe('');
    expect(wordsAfter('one two', 'one')).toBe('');
    // The end of what was heard comes back later in what wasn't.
    expect(wordsAfter('Okay, so meet with Jon.', 'Okay so meet with Jon. Then call Sam.')).toBe('Then call Sam.');
    expect(wordsAfter('Okay, talk to the', 'Okay talk to the team. Then ask the')).toBe('team. Then ask the');
    // The finished text has words in front of it that weren't heard at first.
    expect(wordsAfter('I meet Jon', 'I meet with Jon at noon')).toBe('at noon');
    expect(wordsAfter('I meet Jon', 'I meet up with Jon at noon')).toBe('at noon');
  });
});

it('keeps every word of twenty minutes of talk and is quick about it', () => {
  // Every tenth word read another way at the end: the most there is to compare.
  const words = Array.from({ length: 3_000 }, (_, n) => `word${n}`);
  const box = new Box().hear(words.join(' '));
  const again = words.map((word, n) => (n % 10 ? word : `${word}s`)).join(' ');
  const began = performance.now();
  expect(box.hear(again).text).toBe(again);
  expect(performance.now() - began).toBeLessThan(2_000);
});

/** Numbers below `most`, the same ones every time. */
function rolls(seed: number) {
  return (most: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32) * most);
  };
}

it('loses nothing that was said last, however the finished text differs', () => {
  const roll = rolls(11);
  const STOPS = ['', '', '', ',', '.'];
  for (let round = 0; round < 1_000; round++) {
    const said = Array.from({ length: 6 + roll(12) }, (_, n) => `said${n}`);
    const shown = 2 + roll(said.length - 2);
    const read = (words: string[]) => words.map((word) => word + STOPS[roll(STOPS.length)]).join(' ');
    // Every reading has stops of its own, and the last one has all of it.
    // The live one may have missed a word or two between its first and its last one.
    const missing = Math.min(roll(3), shown - 2);
    const from = 1 + roll(shown - 1 - missing);
    const missed = said.slice(from, from + missing);
    const heard = said.slice(0, shown).filter((word) => !missed.includes(word));
    const live = read(heard);
    const finished = read(said);
    const fixed = heard[Math.max(0, heard.length - 1 - roll(3))];
    const box = new Box().hear(live).type('fixed', 3, fixed).hear(finished, 4);
    const names = (text: string) => text.match(/[a-z]+\d*/g) ?? [];
    // A missed word stays out beside the correction, where they've seen what's there.
    const known = (words: string[]) => words.filter((word) => !missed.includes(word));
    expect(known(names(box.text)), `${live} | ${finished} | ${box.text}`).toEqual(known(said).map((word) => (word === fixed ? 'fixed' : word)));
    expect(names(wordsAfter(live, finished)), `${live} | ${finished}`).toEqual(said.slice(shown));
  }
});

it('loses nothing typed and nothing said, whatever order they come in', () => {
  const roll = rolls(7);
  for (let round = 0; round < 400; round++) {
    const box = new Box(['', 'Note:', 'Hello  world'][roll(3)]);
    const heard: string[] = [];
    const typed: string[] = [];
    let now = 1;
    for (let turn = 0; turn < 14; turn++) {
      now += 0.2 + roll(20) / 10;
      if (roll(3)) {
        for (let more = 1 + roll(3); more > 0; more--) heard.push(`said${heard.length}`);
        box.hear(heard.join(' '), now - roll(30) / 10);
      } else {
        // At the end, or between two words. Never inside one, so it can be looked for.
        const gaps = [...box.text.matchAll(/ |$/g)].map((gap) => gap.index);
        box.caret = roll(2) ? box.text.length : gaps[roll(gaps.length)];
        typed.push(`typed${typed.length}`);
        box.type(` ${typed.at(-1)} `, now);
        now += 1;
      }
    }
    const words = () => box.text.split(/\s+/);
    const check = () => {
      for (const word of [...heard, ...typed]) expect(words(), `round ${round}: ${box.text}`).toContain(word);
      expect(words().filter((word) => word.startsWith('said')), `round ${round}`).toEqual(heard);
    };
    check();
    heard.push(`said${heard.length}`);
    box.hear(heard.join(' '), now);
    check();
    box.unsay();
    expect(words().filter((word) => word.startsWith('said')), `round ${round}: ${box.text}`).toEqual([]);
  }
});

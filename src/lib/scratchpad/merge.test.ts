import { describe, expect, it } from 'vitest';
import { changesStillIn, mergeScratchpad } from './merge';

/** Two devices saving the same scratchpad (docs/scratchpad.md, "Every device"). */
describe('mergeScratchpad', () => {
  it('takes the local text when nothing else wrote since', () => {
    expect(mergeScratchpad('a', 'a\n\nb', 'a')).toBe('a\n\nb');
  });

  it('takes the stored text when the local side changed nothing', () => {
    expect(mergeScratchpad('a', 'a', 'a\n\nfrom the phone')).toBe('a\n\nfrom the phone');
    expect(mergeScratchpad('a', 'same', 'same')).toBe('same');
  });

  it('keeps the lines both devices added at the end, the stored ones first', () => {
    const base = 'Quotes';
    const phone = 'Quotes\n\nCall the insurer';
    const desk = 'Quotes\n\n- [ ] Backfill GEX history';
    expect(mergeScratchpad(base, desk, phone)).toBe('Quotes\n\nCall the insurer\n\n- [ ] Backfill GEX history');
  });

  it('lands edits made in different places where they were made', () => {
    expect(mergeScratchpad('A\n\nB\n\nC', 'A\n\nA2\n\nB\n\nC', 'A\n\nB\n\nC\n\nD')).toBe('A\n\nA2\n\nB\n\nC\n\nD');
  });

  it('keeps a line removed on one device removed when the other left it alone', () => {
    expect(mergeScratchpad('a\n\nb\n\nc', 'a\n\nc', 'a\n\nb\n\nc\n\nd')).toBe('a\n\nc\n\nd');
    expect(mergeScratchpad('a\n\nb\n\nc', 'a\n\nb\n\nc\n\nd', 'a\n\nc')).toBe('a\n\nc\n\nd');
  });

  it('checks off an item in place while the other device adds below', () => {
    expect(mergeScratchpad('- [ ] ship it\n\nx', '- [x] ship it\n\nx', '- [ ] ship it\n\nx\n\ny')).toBe('- [x] ship it\n\nx\n\ny');
  });

  it('keeps both versions of a line both devices changed', () => {
    expect(mergeScratchpad('idea', 'idea one', 'idea two')).toBe('idea two\n\nidea one');
    expect(mergeScratchpad('- a', '- a local', '- a remote')).toBe('- a remote\n- a local');
  });

  it('keeps a new empty line at the end after the other side’s line, so typing goes on there', () => {
    expect(mergeScratchpad('Team', 'Team\n\n', 'Team\n\nPhone')).toBe('Team\n\nPhone\n\n');
  });

  it('adds a line both devices wrote in the same place once', () => {
    expect(mergeScratchpad('a', 'a\n\nshared', 'a\n\nshared\n\nmore')).toBe('a\n\nshared\n\nmore');
  });

  it('never loses typing when the stored text was emptied', () => {
    expect(mergeScratchpad('old', 'old\n\nnew', '')).toBe('new');
    expect(mergeScratchpad('old\n\nolder', 'old\n\nolder, edited', '')).toBe('older, edited');
  });

  it('still merges versions too far apart to line up, by adding the new lines after', () => {
    const base = Array.from({ length: 1200 }, (_, i) => `base ${i}`).join('\n');
    const local = Array.from({ length: 1200 }, (_, i) => `local ${i}`).join('\n');
    const remote = Array.from({ length: 1200 }, (_, i) => `remote ${i}`).join('\n');
    const merged = mergeScratchpad(base, local, remote);
    expect(merged.startsWith('remote 0')).toBe(true);
    expect(merged.endsWith('local 1199')).toBe(true);
  });
});

describe('lines one side added around a line the other edited', () => {
  it('keeps the edited line once, with what was added after it', () => {
    expect(mergeScratchpad('text', 'text, edited', 'text\n\nmore')).toBe('text, edited\n\nmore');
    expect(mergeScratchpad('text', 'text\n\nmore', 'text, edited')).toBe('text, edited\n\nmore');
  });
  it('keeps the edited line once, with what was added before it', () => {
    expect(mergeScratchpad('text', 'text, edited', 'more\n\ntext')).toBe('more\n\ntext, edited');
    expect(mergeScratchpad('text', 'more\n\ntext', 'text, edited')).toBe('more\n\ntext, edited');
  });
  it('still keeps both when both rewrote it', () => {
    expect(mergeScratchpad('text', 'mine', 'theirs')).toBe('theirs\n\nmine');
  });
});

/** Lines with no blank line between them, as in a list or code. */
describe('edits to lines next to each other', () => {
  const list = '- Buy milk\n- Call Sam\n- Book flights';
  it('lands each edit on its own item', () => {
    expect(mergeScratchpad('- Buy milk\n- Call Sam', '- Buy milk\n- Call Sam tonight', '- Buy oat milk\n- Call Sam'))
      .toBe('- Buy oat milk\n- Call Sam tonight');
    expect(mergeScratchpad(list, '- Buy milk\n- Call Sam tonight\n- Book flights', '- Buy oat milk\n- Call Sam\n- Book trains'))
      .toBe('- Buy oat milk\n- Call Sam tonight\n- Book trains');
  });
  it('keeps both removals', () => {
    expect(mergeScratchpad(list, '- Call Sam\n- Book flights', '- Buy milk\n- Book flights')).toBe('- Book flights');
  });
  it('keeps a removal beside an edit', () => {
    expect(mergeScratchpad(list, '- Call Sam\n- Book flights', '- Buy milk\n- Call Sam tonight\n- Book flights')).toBe('- Call Sam tonight\n- Book flights');
    expect(mergeScratchpad(list, '- Buy milk\n- Call Sam tonight\n- Book flights', '- Call Sam\n- Book flights')).toBe('- Call Sam tonight\n- Book flights');
  });
  it('keeps an item added between two others beside an edit to one of them', () => {
    expect(mergeScratchpad(list, '- Buy milk\n- Water plants\n- Call Sam\n- Book flights', '- Buy milk\n- Call Sam tonight\n- Book flights'))
      .toBe('- Buy milk\n- Water plants\n- Call Sam tonight\n- Book flights');
  });
  it('keeps two versions only of the item both changed', () => {
    expect(mergeScratchpad(list, '- Buy oat milk\n- Call Sam at 5\n- Book flights', '- Buy milk\n- Call Sam tonight\n- Book trains'))
      .toBe('- Buy oat milk\n- Call Sam tonight\n- Call Sam at 5\n- Book trains');
  });
  it('keeps the order when one side also added an item in between', () => {
    expect(mergeScratchpad(list, '- Buy oat milk\n- Water plants\n- Call Sam at 5\n- Book flights', '- Buy milk\n- Call Sam tonight\n- Book flights'))
      .toBe('- Buy oat milk\n- Water plants\n- Call Sam tonight\n- Call Sam at 5\n- Book flights');
    expect(mergeScratchpad(list, '- Buy milk\n- Call Sam tonight\n- Book flights', '- Buy oat milk\n- Water plants\n- Call Sam at 5\n- Book flights'))
      .toBe('- Buy oat milk\n- Water plants\n- Call Sam at 5\n- Call Sam tonight\n- Book flights');
  });
  it('keeps an edit to a line when the other side removed everything around it', () => {
    expect(mergeScratchpad('One\n\nTwo\n\nThree\n\nEnd', 'End', 'One\n\nTwo, edited\n\nThree\n\nEnd')).toBe('Two, edited\n\nEnd');
    expect(mergeScratchpad('One\n\nTwo\n\nThree\n\nEnd', 'One\n\nTwo, edited\n\nThree\n\nEnd', 'End')).toBe('Two, edited\n\nEnd');
  });
});

describe('writing in an empty text from two places', () => {
  it('keeps what each one wrote whole', () => {
    expect(mergeScratchpad('', 'Buy milk\n\nBook train', 'Call Sam')).toBe('Call Sam\n\nBuy milk\n\nBook train');
    expect(mergeScratchpad('', 'Call Sam', 'Buy milk\n\nBook train')).toBe('Buy milk\n\nBook train\n\nCall Sam');
    expect(mergeScratchpad('\n', '\nBuy milk\n\nBook train', 'Call Sam')).toBe('Call Sam\n\nBuy milk\n\nBook train');
  });
  it('keeps what was written after the other side cleared it', () => {
    expect(mergeScratchpad('Old', '', 'Old\n\nNew')).toBe('New');
    expect(mergeScratchpad('Old', 'Old\n\nNew', '')).toBe('New');
  });
});

describe('the same line written in two places', () => {
  const kitchen = 'Kitchen\n\n- [ ] Paint', hall = 'Hall\n\n- [ ] Paint';
  it('stays under both headings', () => {
    expect(mergeScratchpad('', kitchen, hall)).toBe(`${hall}\n\n${kitchen}`);
    expect(mergeScratchpad('Rooms', `Rooms\n\n${kitchen}`, `Rooms\n\n${hall}`)).toBe(`Rooms\n\n${hall}\n\n${kitchen}`);
    expect(mergeScratchpad('To do', kitchen, hall)).toBe(`${hall}\n\n${kitchen}`);
    expect(mergeScratchpad('Project A', 'Project A\n\nPending', 'Project A\n\nProject B\n\nPending')).toBe('Project A\n\nProject B\n\nPending\n\nPending');
  });
  it('is there once when both wrote the same beginning, or one wrote all of what the other did', () => {
    expect(mergeScratchpad('', 'Today\n\nMilk', 'Today\n\nBread')).toBe('Today\n\nBread\n\nMilk');
    expect(mergeScratchpad('', 'Today', 'Today\n\nBread')).toBe('Today\n\nBread');
    expect(mergeScratchpad('Plan', 'Plan, new', 'First\nPlan, new\nLast')).toBe('First\nPlan, new\nLast');
  });
});

it('keeps a corrected item beside its own when someone puts times around the list', () => {
  expect(mergeScratchpad('- Buy milk\n- Call Sam', '- Buy oat milk\n- Call Sam', '- 09:00 Buy milk (15 min)\n- 10:00 Water plants (10 min)\n- 11:00 Call Sam (20 min)'))
    .toBe('- 09:00 Buy milk (15 min)\n- Buy oat milk\n- 10:00 Water plants (10 min)\n- 11:00 Call Sam (20 min)');
});

it("doesn't take a longer word for the same one", () => {
  expect(mergeScratchpad('- Call Ann', '- Call Ann at home', '- 9am Call Anna\n- 10am Buy milk\n- Call Ann after lunch'))
    .toBe('- 9am Call Anna\n- 10am Buy milk\n- Call Ann after lunch\n- Call Ann at home');
  expect(mergeScratchpad('- rice', '- brown rice', '- Check price of rice at Costco\n- Call Sam'))
    .toBe('- Check price of rice at Costco\n- brown rice\n- Call Sam');
});

/** Every pair of small edits to a small text, both ways round. */
describe('any two small edits', () => {
  const base = ['a', '', 'b', '- c', '- d', '', 'e'];
  const edits = base.flatMap((line, at) => [
    { at, lines: line ? base.with(at, `${line}!`) : null, wrote: `${line}!` as string | null, gone: line },
    { at, lines: line ? base.toSpliced(at, 1) : null, wrote: null, gone: line },
    { at, lines: base.toSpliced(at, 0, `new ${at}`), wrote: `new ${at}`, gone: null },
  ]).filter((edit): edit is typeof edit & { lines: string[] } => !!edit.lines);
  it('keeps everything written, and brings back nothing replaced or removed', () => {
    for (const mine of edits) for (const theirs of edits) {
      const said = `${mine.lines.join('|')} with ${theirs.lines.join('|')}`;
      const name = (line: string | null, by: string) => line && line.startsWith('new') ? `${line} ${by}` : line;
      const local = mine.lines.map(line => name(line, 'mine')!), remote = theirs.lines.map(line => name(line, 'theirs')!);
      const merged = mergeScratchpad(base.join('\n'), local.join('\n'), remote.join('\n')).split('\n');
      for (const wrote of [name(mine.wrote, 'mine'), name(theirs.wrote, 'theirs')]) if (wrote) expect(merged.filter(line => line === wrote), said).toHaveLength(1);
      for (const gone of [mine.gone, theirs.gone]) if (gone) expect(merged, said).not.toContain(gone);
      for (const line of base) if (line && line !== mine.gone && line !== theirs.gone) expect(merged.filter(each => each === line), said).toHaveLength(1);
      // Everything where it was in the text both started from, and what's new where it was added.
      const places = merged.filter(Boolean).map(line => (line.startsWith('new') ? Number(line.split(' ')[1]) - 0.5 : base.indexOf(line.replace('!', ''))));
      expect(places, said).toEqual(places.toSorted((x, y) => x - y));
    }
  });
});

/** The same with paragraphs, each edit as an editor writes it. */
describe('any two edits to paragraphs', () => {
  const base = ['A', 'B', 'C', 'D'];
  const edits = base.flatMap((name, at) => [
    { lines: base.with(at, `${name}!`), wrote: `${name}!`, gone: name },
    { lines: base.toSpliced(at, 1), wrote: null, gone: name },
    { lines: base.toSpliced(at, 2), wrote: null, gone: name },
    { lines: base.toSpliced(at, 0, 'new'), wrote: 'new', gone: null },
    { lines: base.toSpliced(at, 2, 'both'), wrote: 'both', gone: name },
  ]).concat({ lines: [...base, 'new'], wrote: 'new', gone: null });
  it('never runs two together or leaves an empty one', () => {
    for (const mine of edits) for (const theirs of edits) {
      const by = (who: string, edit: typeof mine) => edit.lines.map(line => ['new', 'both'].includes(line) ? `${line} by ${who}` : line);
      const said = `${mine.lines} with ${theirs.lines}`;
      const merged = mergeScratchpad(base.join('\n\n'), by('me', mine).join('\n\n'), by('them', theirs).join('\n\n'));
      const parts = merged ? merged.split('\n\n') : [];
      for (const part of parts) expect(part.trim() && !part.includes('\n'), `${said} gave ${JSON.stringify(merged)}`).toBeTruthy();
      expect(new Set(parts).size, said).toBe(parts.length);
      for (const [who, edit] of [['me', mine], ['them', theirs]] as const) {
        if (edit.wrote) expect(parts, said).toContain(['new', 'both'].includes(edit.wrote) ? `${edit.wrote} by ${who}` : edit.wrote);
        if (edit.gone) expect(parts, said).not.toContain(edit.gone);
      }
    }
  });
});

describe('changesStillIn', () => {
  const plan = 'Project A\n\nPending\n\nProject B\n\nPending';
  it('counts what was changed when all of it is there, whatever else was', () => {
    expect(changesStillIn(plan, plan.replace('Pending', 'Done'), plan.replace('Pending', 'Done').replace('Project B', 'Project B, new'))).toBe(2);
    expect(changesStillIn('A\nB', 'A\nB\nours', 'A\nB\nours\ntheirs')).toBe(1);
    expect(changesStillIn('A\nB\nC', 'B\nC\nA', 'B\nC\nA\nD')).toBe(2);
  });
  it("doesn't take the same change to another line for this one", () => {
    expect(changesStillIn(plan, plan.replace('Pending', 'Done'), plan.replace(/Pending$/, 'Done'))).toBeNull();
    expect(changesStillIn('A\nB\nC', 'A\nnew\nB\nC', 'A\nB\nnew\nC')).toBeNull();
  });
  it("doesn't take the same line under a heading someone else added for this one", () => {
    expect(changesStillIn('Project A', 'Project A\n\nPending', 'Project A\n\nProject B\n\nPending')).toBeNull();
  });
  it("doesn't take part of a change for all of it", () => {
    expect(changesStillIn('A\n\nB', 'A!\n\nB!', 'A!\n\nB')).toBeNull();
    expect(changesStillIn('A\n\nB', 'B', 'new\n\nB')).toBeNull();
  });
});

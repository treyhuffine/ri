import { afterEach, describe, it, expect, vi } from 'vitest';
import { addToChatDraft, DRAFT_STORAGE_PREFIX, draftStorageAction, restoreChatDraft, saveChatDraft, scopedDraftKey } from './draft-storage';

describe('draftStorageAction', () => {
  // The regression this whole module exists for: a freshly-mounted editor
  // fires a transient empty `onUpdate` before its restore effect runs. If
  // we treated that as "user cleared the draft" we'd delete the saved
  // draft right before reading it back, and a page reload would lose it.
  it('does NOT delete the draft before the editor has hydrated', () => {
    expect(
      draftStorageAction({ isEmpty: true, hydrated: false }),
    ).toBe('skip');
  });

  it('also skips a non-empty editor that has not hydrated yet', () => {
    // Defensive: nothing should touch storage during the populate window,
    // even if some transaction reports content.
    expect(
      draftStorageAction({ isEmpty: false, hydrated: false }),
    ).toBe('skip');
  });

  it('removes the draft when a hydrated editor is genuinely empty', () => {
    // User cleared the text, or the message was just sent (clear()).
    expect(
      draftStorageAction({ isEmpty: true, hydrated: true }),
    ).toBe('remove');
  });

  it('saves a hydrated editor that has content', () => {
    expect(
      draftStorageAction({ isEmpty: false, hydrated: true }),
    ).toBe('save');
  });
});

describe('addToChatDraft', () => {
  const store = new Map<string, string>();
  const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); }, removeItem: (key: string) => { store.delete(key); } };
  const team = { homeId: 'team', viewerId: 'viewer' };
  afterEach(() => { store.clear(); vi.unstubAllGlobals(); });
  const text = (...words: string[]) => ({ type: 'paragraph', content: words.map((word) => ({ type: 'text', text: word })) });

  it('goes after what’s there, or starts a draft', () => {
    vi.stubGlobal('window', { localStorage: storage });
    expect(addToChatDraft('exec:one', 'first words', null, true)).toBe(true);
    expect(restoreChatDraft(storage, 'exec:one', null, true)).toEqual({ type: 'doc', content: [text('first words')] });
    addToChatDraft('exec:one', 'and more', null, true);
    expect(restoreChatDraft(storage, 'exec:one', null, true)).toEqual({ type: 'doc', content: [text('first words', ' and more')] });
    // After a list, on a line of its own. After an empty line, in it.
    const list = { type: 'bulletList', content: [] };
    saveChatDraft('two', { type: 'doc', content: [list] }, null);
    addToChatDraft('exec:two', 'below', null, true);
    expect(restoreChatDraft(storage, 'exec:two', null, true)).toEqual({ type: 'doc', content: [list, text('below')] });
    saveChatDraft('three', { type: 'doc', content: [{ type: 'paragraph' }] }, null);
    addToChatDraft('exec:three', 'in it', null, true);
    expect(restoreChatDraft(storage, 'exec:three', null, true)).toEqual({ type: 'doc', content: [text('in it')] });
  });

  it('is there again for the first message to a Team’s agent, which has no chat yet', () => {
    vi.stubGlobal('window', { localStorage: storage });
    addToChatDraft('main-new:agent', 'hello', team, false);
    expect(restoreChatDraft(storage, scopedDraftKey('main-new:agent', team), team, false)).toEqual({ type: 'doc', content: [text('hello')] });
  });

  it('stays with whoever said it, and says when it couldn’t be saved', () => {
    vi.stubGlobal('window', { localStorage: storage });
    addToChatDraft('exec:one', 'for the team', team, false);
    expect([...store.keys()]).toEqual([`${DRAFT_STORAGE_PREFIX}team:viewer:exec:one`]);
    vi.stubGlobal('window', { localStorage: { ...storage, setItem: () => { throw new Error('full'); } } });
    expect(addToChatDraft('exec:one', 'lost?', null, true)).toBe(false);
  });
});

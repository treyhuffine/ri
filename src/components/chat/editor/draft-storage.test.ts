import { afterEach, describe, it, expect, vi } from 'vitest';
import { addToChatDraft, DRAFT_STORAGE_PREFIX, draftCameBack, draftStorageAction, markCameBack, putBackDraft, restoreChatDraft, saveChatDraft, scopedDraftKey } from './draft-storage';

describe('draftStorageAction', () => {
  // The regression this whole module exists for: a freshly-mounted editor
  // fires a transient empty `onUpdate` before its restore effect runs. If
  // we treated that as "user cleared the draft" we'd delete the saved
  // draft right before reading it back, and a page reload would lose it.
  it('does NOT touch the draft before the editor has loaded it', () => {
    expect(draftStorageAction({ draft: null, kept: undefined })).toBe('skip');
    expect(draftStorageAction({ draft: 'text', kept: undefined })).toBe('skip');
  });

  it('removes the draft once its text is deleted or sent', () => {
    expect(draftStorageAction({ draft: null, kept: 'text' })).toBe('remove');
  });

  it('saves what changed', () => {
    expect(draftStorageAction({ draft: 'text', kept: null })).toBe('save');
    expect(draftStorageAction({ draft: 'more text', kept: 'text' })).toBe('save');
  });

  it('leaves the draft alone when nothing changed here, since another window may have written it', () => {
    expect(draftStorageAction({ draft: null, kept: null })).toBe('skip');
    expect(draftStorageAction({ draft: 'text', kept: 'text' })).toBe('skip');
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

describe('putBackDraft', () => {
  const store = new Map<string, string>();
  const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); }, removeItem: (key: string) => { store.delete(key); } };
  const team = { homeId: 'team', viewerId: 'viewer' };
  const said = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const doc = (...lines: string[]) => ({ type: 'doc', content: lines.map(said) });
  class StorageEvent extends Event { constructor(type: string, readonly init: { key: string }) { super(type); } }
  afterEach(() => { store.clear(); markCameBack('exec:one', false); vi.unstubAllGlobals(); });

  it('goes before what was written since, tells an open box, and waits for the person to send it', () => {
    const heard: string[] = [];
    vi.stubGlobal('StorageEvent', StorageEvent);
    vi.stubGlobal('window', { localStorage: storage, dispatchEvent: (event: StorageEvent) => heard.push(event.init.key) });
    saveChatDraft('one', doc('written since'), team);
    expect(putBackDraft('exec:one', doc('the message'), team, false)).toBe(true);
    expect(restoreChatDraft(storage, scopedDraftKey('exec:one', team), team, false)).toEqual(doc('the message', 'written since'));
    expect(heard).toEqual([`${DRAFT_STORAGE_PREFIX}team:viewer:exec:one`]);
    expect(draftCameBack('exec:one')).toBe(true);
    expect(draftCameBack('exec:two')).toBe(false);
  });

  it('says when it couldn’t be saved, and marks nothing', () => {
    vi.stubGlobal('window', { localStorage: { ...storage, setItem: () => { throw new Error('full'); } }, dispatchEvent: () => { throw new Error('nothing to hear'); } });
    expect(putBackDraft('exec:one', doc('the message'), null, true)).toBe(false);
    expect(draftCameBack('exec:one')).toBe(false);
  });
});

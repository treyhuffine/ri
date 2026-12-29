import { describe, expect, it } from 'vitest';
import { encodeSource } from '@/lib/chat-sources/reference';
import { chatTitle, placeholderTitleClass, STAND_IN_TITLE_MAX, standInTitle } from './chat-title';

describe('standInTitle', () => {
  it('keeps a short message whole and cuts a long one to a title’s length', () => {
    expect(standInTitle('Fix the login page')).toBe('Fix the login page');
    const long = standInTitle('When we start a chat, once a message is sent but before we have a real title, show the first message')!;
    expect(long.length).toBeLessThanOrEqual(STAND_IN_TITLE_MAX);
    expect(long).toBe('When we start a chat, once a message is sent but before we…');
  });

  it('is one line of plain text, with chips by name', () => {
    expect(standInTitle('## Plan\n\n- **Ship** the `login` page')).toBe('Plan · Ship the login page');
    expect(standInTitle('Look at [[file:01a.png]] for [[task:t1]]', [{ fileName: '01a.png', originalName: 'mockup.png' }]))
      .toBe('Look at mockup.png for @task');
    expect(standInTitle('[[skill:review]] this branch')).toBe('/review this branch');
    const gmail = encodeSource({ v: 1, kind: 'integration', toolkitId: 'gmail', account: { accountId: 'a', authConfigId: null } });
    expect(standInTitle(`Check [[source:${gmail}]] for invoices`)).toBe('Check @gmail for invoices');
    expect(standInTitle('Read [[source:broken!]] now')).toBe('Read @app now');
  });

  it('still says something for a message that is only code or a table, and nothing for an empty one', () => {
    expect(standInTitle('```ts\nconst a = 1;\n```')).toBe('const a = 1;');
    expect(standInTitle('| a | b |')).toBe('a b');
    for (const empty of [null, undefined, '', '  \n ']) expect(standInTitle(empty)).toBeNull();
  });
});

describe('chatTitle', () => {
  it('shows the title, then the first message, then Untitled', () => {
    expect(chatTitle({ label: 'Login fix', standInTitle: 'fix the login pls' })).toEqual({ text: 'Login fix', kind: 'title' });
    expect(chatTitle({ label: null, standInTitle: 'fix the login pls', execution: { label: null } })).toEqual({ text: 'fix the login pls', kind: 'standIn' });
    expect(chatTitle({ label: null })).toEqual({ text: 'Untitled', kind: 'untitled' });
    expect(chatTitle(undefined, { untitled: 'Untitled chat' })).toEqual({ text: 'Untitled chat', kind: 'untitled' });
  });

  it('names the chat in a list and the tab where each tab is its own row', () => {
    const newTab = { label: null, standInTitle: 'now add tests', execution: { label: 'Login fix' } };
    expect(chatTitle(newTab)).toEqual({ text: 'Login fix', kind: 'title' });
    expect(chatTitle(newTab, { own: true })).toEqual({ text: 'now add tests', kind: 'standIn' });
    // Nothing sent in the tab yet: the chat it belongs to still says where it is.
    expect(chatTitle({ ...newTab, standInTitle: null }, { own: true })).toEqual({ text: 'Login fix', kind: 'title' });
  });

  it('greys what isn’t a title yet, and slants only the word Untitled', () => {
    expect(placeholderTitleClass('title')).toBeNull();
    expect(placeholderTitleClass('standIn')).not.toContain('italic');
    expect(placeholderTitleClass('untitled')).toContain('italic');
  });
});

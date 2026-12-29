import { describe, expect, it } from 'vitest';
import { encodeSource } from '@/lib/chat-sources/reference';
import { chatTitle, placeholderTitleClass, STAND_IN_TITLE_MAX, standInTitle } from './chat-title';

const words = (content: string | null, files?: Parameters<typeof standInTitle>[1]) => standInTitle({ content }, files);

describe('standInTitle', () => {
  it('keeps a short message whole and cuts a long one to a title’s length', () => {
    expect(words('Fix the login page')).toBe('Fix the login page');
    const long = words('When we start a chat, once a message is sent but before we have a real title, show the first message')!;
    expect(long.length).toBeLessThanOrEqual(STAND_IN_TITLE_MAX);
    expect(long).toBe('When we start a chat, once a message is sent but before we…');
  });

  it('never cuts an emoji in half', () => {
    const cut = words(`${'a'.repeat(STAND_IN_TITLE_MAX - 2)}🎉 and more`)!;
    expect(cut).toBe(`${'a'.repeat(STAND_IN_TITLE_MAX - 2)}…`);
  });

  it('says what another chat or a schedule asked for, not the lines Ri adds for the agent', () => {
    const content = '[Ri agent delegation. Request ID: request-1. Requesting chat: s1.]\nCheck the invoices';
    expect(standInTitle({ content, senderSessionId: 's1' })).toBe('Check the invoices');
    expect(standInTitle({ content, raw: { agentCoordination: { content: 'The build failed', directions: 'Look into this.' } } })).toBe('Look into this. The build failed');
    expect(words('[from trigger Weekly report (trigger-1)]\n\nSend the weekly report')).toBe('Send the weekly report');
  });

  it('is one line of plain text, with chips by name', () => {
    expect(words('## Plan\n\n- **Ship** the `login` page')).toBe('Plan · Ship the login page');
    expect(words('Look at [[file:01a.png]] for [[task:t1]]', [{ fileName: '01a.png', originalName: 'mockup.png' }]))
      .toBe('Look at mockup.png for @task');
    expect(words('[[skill:review]] this branch')).toBe('/review this branch');
    const gmail = encodeSource({ v: 1, kind: 'integration', toolkitId: 'gmail', account: { accountId: 'a', authConfigId: null } });
    expect(words(`Check [[source:${gmail}]] for invoices`)).toBe('Check @gmail for invoices');
    expect(words('Read [[source:broken!]] now')).toBe('Read @app now');
  });

  it('still says something for a message that is only code or a table, and nothing for an empty one', () => {
    expect(words('```ts\nconst a = 1;\n```')).toBe('const a = 1;');
    expect(words('| a | b |')).toBe('a b');
    for (const empty of [null, '', '  \n ']) expect(words(empty)).toBeNull();
  });
});

describe('chatTitle', () => {
  it('shows the title, then the first message, then Untitled', () => {
    expect(chatTitle({ label: 'Login fix', standInTitle: 'fix the login pls' })).toEqual({ text: 'Login fix', kind: 'title', onItsWay: false });
    expect(chatTitle({ label: null, standInTitle: 'fix the login pls', execution: { label: null } })).toEqual({ text: 'fix the login pls', kind: 'standIn', onItsWay: false });
    expect(chatTitle({ label: null })).toEqual({ text: 'Untitled', kind: 'untitled', onItsWay: false });
    expect(chatTitle(undefined, { untitled: 'Untitled chat' })).toEqual({ text: 'Untitled chat', kind: 'untitled', onItsWay: false });
  });

  it('names the chat in a list and the tab where each tab is its own row', () => {
    const newTab = { label: null, standInTitle: 'now add tests', execution: { label: 'Login fix' } };
    expect(chatTitle(newTab)).toEqual({ text: 'Login fix', kind: 'title', onItsWay: false });
    expect(chatTitle(newTab, { own: true })).toEqual({ text: 'now add tests', kind: 'standIn', onItsWay: false });
    // Nothing sent in the tab yet: the chat it belongs to still says where it is.
    expect(chatTitle({ ...newTab, standInTitle: null }, { own: true })).toEqual({ text: 'Login fix', kind: 'title', onItsWay: false });
  });

  it('says a title is on its way only while there is none to show', () => {
    expect(chatTitle({ label: null, standInTitle: 'fix the login pls', titleOnItsWay: true }).onItsWay).toBe(true);
    expect(chatTitle({ label: 'Login fix', titleOnItsWay: true }).onItsWay).toBe(false);
    expect(chatTitle({ label: null, standInTitle: 'now add tests', titleOnItsWay: true, execution: { label: 'Login fix' } }, { own: true }).onItsWay).toBe(true);
  });

  it('keeps the chat’s first message over a new tab in it, which is named on its own', () => {
    const newTab = { label: null, standInTitle: null as string | null, execution: { label: null }, chatStandIn: { title: 'fix the login pls', onItsWay: true } };
    expect(chatTitle(newTab)).toEqual({ text: 'fix the login pls', kind: 'standIn', onItsWay: true });
    expect(chatTitle({ ...newTab, standInTitle: 'now add tests' }).text).toBe('fix the login pls');
    expect(chatTitle(newTab, { own: true, untitled: 'Untitled chat' })).toEqual({ text: 'Untitled chat', kind: 'untitled', onItsWay: false });
    expect(chatTitle({ ...newTab, standInTitle: 'now add tests' }, { own: true })).toEqual({ text: 'now add tests', kind: 'standIn', onItsWay: false });
  });

  it('greys what isn’t a title yet, and slants only the word Untitled', () => {
    expect(placeholderTitleClass('title')).toBeNull();
    expect(placeholderTitleClass('standIn')).not.toContain('italic');
    expect(placeholderTitleClass('untitled')).toContain('italic');
  });
});

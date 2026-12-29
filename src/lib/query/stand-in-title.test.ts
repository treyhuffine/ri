import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { clearStandInTitle, keepStandInTitles, showStandInTitle } from './stand-in-title';

const RAIL = ['sessions', 'rail'];
const HISTORY = ['sessions', 'history'];
const TABS = ['execution', 'e1', 'chats'];

function client(chat: Record<string, unknown> = {}) {
  const qc = new QueryClient();
  const row = { id: 'c1', type: 'execution', executionId: 'e1', label: null, standInTitle: null, ...chat };
  const other = { id: 'c2', type: 'execution', executionId: 'e2', label: null, standInTitle: null };
  qc.setQueryData(['session', 'c1'], row);
  qc.setQueryData(RAIL, { sessions: [row, other], mainChats: [] });
  qc.setQueryData(HISTORY, { sessions: [row] });
  qc.setQueryData([...HISTORY, 'w1'], { sessions: [row] });
  qc.setQueryData(TABS, { sessions: [row] });
  return qc;
}
const shown = (qc: QueryClient) => ({
  header: qc.getQueryData<{ standInTitle: string | null }>(['session', 'c1'])!.standInTitle,
  rail: qc.getQueryData<{ sessions: { standInTitle: string | null }[] }>(RAIL)!.sessions.map((s) => s.standInTitle),
  tabs: qc.getQueryData<{ sessions: { standInTitle: string | null }[] }>(TABS)!.sessions.map((s) => s.standInTitle),
});

const inHistory = (qc: QueryClient) => qc.getQueriesData<{ sessions: { standInTitle: string | null }[] }>({ queryKey: HISTORY })
  .map(([, data]) => data!.sessions[0].standInTitle);

describe('showStandInTitle', () => {
  it('names an untitled chat after its first message in the header, the lists and the tabs at once', () => {
    const qc = client();
    showStandInTitle(qc, 'c1', 'Fix the **login** page');
    expect(inHistory(qc)).toEqual(['Fix the login page', 'Fix the login page']);
    expect(shown(qc)).toEqual({ header: 'Fix the login page', rail: ['Fix the login page', null], tabs: ['Fix the login page'] });
  });

  it('keeps the first message when a second one follows before the title', () => {
    const qc = client();
    showStandInTitle(qc, 'c1', 'Fix the login page');
    showStandInTitle(qc, 'c1', 'and the signup page');
    expect(shown(qc).header).toBe('Fix the login page');
  });

  it('leaves a chat with a title, and a main chat, alone', () => {
    for (const chat of [{ label: 'Login fix' }, { type: 'coordinator' }]) {
      const qc = client(chat);
      showStandInTitle(qc, 'c1', 'Fix the login page');
      expect(shown(qc)).toEqual({ header: null, rail: [null, null], tabs: [null] });
    }
  });
});

describe('clearStandInTitle', () => {
  it('takes back a message that was never saved, everywhere, and asks the home', () => {
    const qc = client();
    showStandInTitle(qc, 'c1', 'Fix the login page');
    clearStandInTitle(qc, 'c1', 'Fix the login page');
    expect(shown(qc)).toEqual({ header: null, rail: [null, null], tabs: [null] });
    expect(inHistory(qc)).toEqual([null, null]);
    expect(qc.getQueryState(['session', 'c1'])?.isInvalidated).toBe(true);
  });

  it('keeps the first message when it was a later one that failed', () => {
    const qc = client();
    showStandInTitle(qc, 'c1', 'Fix the login page');
    clearStandInTitle(qc, 'c1', 'and the signup page');
    expect(shown(qc).header).toBe('Fix the login page');
    expect(qc.getQueryState(['session', 'c1'])?.isInvalidated).toBe(false);
  });
});

describe('keepStandInTitles', () => {
  const listed = { id: 'c1', label: null as string | null, standInTitle: null as string | null };

  it('keeps the message in a list read before it was saved, for that chat only', () => {
    const qc = client();
    showStandInTitle(qc, 'c1', 'Fix the login page');
    expect(keepStandInTitles(qc, [listed, { ...listed, id: 'c2' }]).map((c) => c.standInTitle)).toEqual(['Fix the login page', null]);
  });

  it("lets the title, and the home's own words, through", () => {
    const qc = client();
    showStandInTitle(qc, 'c1', 'Fix the login page');
    const titled = { ...listed, label: 'Login fix' };
    const worded = { ...listed, standInTitle: 'Fix the login' };
    expect(keepStandInTitles(qc, [titled, worded])).toEqual([titled, worded]);
  });
});

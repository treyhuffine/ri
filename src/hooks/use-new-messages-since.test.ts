/**
 * Where a chat's New line starts: the last read as it stood when the person
 * came in, taken from the state the Unread mark uses, and held for the visit.
 */
import { act, createElement, useEffect, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useMarkSessionRead, useNewMessagesSince } from './use-workspaces';

const markRead = vi.hoisted(() => vi.fn(async (id: string) => ({ id })));
vi.mock('@/lib/api/sessions', () => ({ sessionsApi: { markRead } }));

const RAIL = ['sessions', 'rail'];
const VIEWED = '2026-11-06T10:00:00.000Z';
const OUTPUT = '2026-11-06T11:00:00.000Z';
const LATER = '2026-11-06T12:00:00.000Z';
type Chat = { id: string; lastOutcomeEventAt: string | null; unreadMarkerAt: string | null; lastViewedAt: string | null };
const unread = (id: string): Chat => ({ id, lastOutcomeEventAt: OUTPUT, unreadMarkerAt: null, lastViewedAt: VIEWED });
const read = (id: string): Chat => ({ id, lastOutcomeEventAt: VIEWED, unreadMarkerAt: null, lastViewedAt: OUTPUT });

let root: Root;
let client: QueryClient;
let seen: (string | null)[];

function Transcript({ chat }: { chat: Chat }) {
  seen.push(useNewMessagesSince(chat));
  return null;
}

/** A view that reads its chat as it opens, from an effect, as a main chat does. */
function ReadsOnArrival({ chatId, children }: { chatId: string; children?: ReactNode }) {
  const { mutate } = useMarkSessionRead();
  useEffect(() => mutate(chatId), [chatId, mutate]);
  return children;
}

const render = (child: ReactNode) => act(async () => {
  root.render(createElement(QueryClientProvider, { client }, child));
});
const open = (chat: Chat) => render(createElement(Transcript, { chat }));
const latest = () => seen[seen.length - 1];

beforeEach(() => {
  const { window, document } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  markRead.mockClear();
  seen = [];
  client = new QueryClient();
  root = createRoot(document.getElementById('root')!);
});

afterEach(async () => {
  // A settling mutation tells React on a timer, which must fire while `window` exists.
  const nextTimer = () => new Promise((resolve) => setTimeout(resolve, 0));
  await act(async () => {
    while (client.isMutating() > 0) await nextTimer();
    await nextTimer();
  });
  await act(async () => root.unmount());
  await nextTimer();
  client.clear();
  vi.unstubAllGlobals();
});

it('reads a sibling optimistically without touching the primary or any other tab', async () => {
  const other = unread('other');
  const primary = read('primary');
  const tabs = ['execution', 'launch', 'chats'];
  client.setQueryData(tabs, { sessions: [primary, unread('target'), other] });
  client.setQueryData(RAIL, { sessions: [{ ...primary, executionId: 'launch', otherTabs: [unread('target'), other] }] });
  await open(read('target'));
  expect(latest()).toBe(VIEWED);
  await render(createElement(ReadsOnArrival, { chatId: 'target' }));
  const row = client.getQueryData<{ sessions: (Chat & { otherTabs: Chat[] })[] }>(RAIL)!.sessions[0]!;
  expect(row).toMatchObject(primary);
  expect(row.otherTabs[0]!.lastViewedAt).not.toBe(VIEWED);
  expect(row.otherTabs[1]).toEqual(other);
  expect(client.getQueryData(tabs)).toEqual({ sessions: [primary, ...row.otherTabs] });
  expect(markRead).toHaveBeenCalledWith('target');
});

it('starts at the last read when the chat is unread on arrival', async () => {
  client.setQueryData(RAIL, { sessions: [unread('chat-a')] });
  await open(unread('chat-a'));
  expect(latest()).toBe(VIEWED);
});

it('draws no line in a chat that was read on arrival', async () => {
  client.setQueryData(RAIL, { sessions: [read('chat-a')] });
  await open(read('chat-a'));
  expect(latest()).toBeNull();
});

it('takes everything as new in a chat never read', async () => {
  const never = { ...unread('chat-a'), lastViewedAt: null };
  client.setQueryData(RAIL, { sessions: [never] });
  await open(never);
  expect(latest()).toBe('1970-01-01T00:00:00.000Z');
});

it('goes by the rail’s mark over an older copy of the chat', async () => {
  // The chat's own record is from an earlier visit and says read; the rail,
  // which draws the Unread mark, knows a reply landed since.
  client.setQueryData(RAIL, { sessions: [unread('chat-a')] });
  await open(read('chat-a'));
  expect(latest()).toBe(VIEWED);
});

it('finds an agent’s main chat and the app’s own on the rail', async () => {
  client.setQueryData(RAIL, { sessions: [], mainChats: [{ ...unread('agent-main'), waitingOn: null }], homeChat: unread('home-main') });
  await open(read('agent-main'));
  expect(latest()).toBe(VIEWED);
  await open(read('home-main'));
  expect(latest()).toBe(VIEWED);
});

it('keeps the line when the view reads the chat as it opens', async () => {
  client.setQueryData(RAIL, { sessions: [], mainChats: [{ ...unread('agent-main'), waitingOn: null }] });
  await render(createElement(ReadsOnArrival, { chatId: 'agent-main' }, createElement(Transcript, { chat: unread('agent-main') })));
  expect(markRead.mock.calls).toEqual([['agent-main']]);
  // The read landed in the rail, and the chat's record follows it.
  const after = client.getQueryData<{ mainChats: Chat[] }>(RAIL)!.mainChats[0];
  expect(after.lastViewedAt).not.toBe(VIEWED);
  await render(createElement(ReadsOnArrival, { chatId: 'agent-main' }, createElement(Transcript, { chat: after })));
  expect(seen.length).toBeGreaterThan(1);
  expect(seen.every((since) => since === VIEWED)).toBe(true);
});

it('adds no line for output that lands while you watch', async () => {
  client.setQueryData(RAIL, { sessions: [read('chat-a')] });
  await open(read('chat-a'));
  await act(async () => {
    client.setQueryData(RAIL, { sessions: [{ ...read('chat-a'), lastOutcomeEventAt: LATER }] });
  });
  await open({ ...read('chat-a'), lastOutcomeEventAt: LATER });
  expect(latest()).toBeNull();
});

it('takes a fresh look at the next chat in the same view', async () => {
  client.setQueryData(RAIL, { sessions: [read('chat-a'), unread('chat-b')] });
  await open(read('chat-a'));
  expect(latest()).toBeNull();
  await open(unread('chat-b'));
  expect(latest()).toBe(VIEWED);
});

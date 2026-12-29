import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sessionChannel, subscribe } from '@/lib/realtime/bus';
import { isTitleOnItsWay, titleOnItsWay, titleSettled, titleStarted, TITLE_WAIT_MS } from './title-progress';

const chat = { id: 'c1', executionId: 'e1', label: null, labelSource: null, type: 'execution', surfaceKind: null, externalSessionId: null } as Parameters<typeof titleOnItsWay>[0];
let told: number;
let stop: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  told = 0;
  stop = subscribe(sessionChannel(chat.id), (message) => { if (message.kind === 'title_changed') told += 1; });
});
afterEach(() => {
  stop();
  titleSettled(chat.id, { tell: false });
  vi.useRealTimers();
});

it('waits from the first message until the title settles, and tells the screens once', () => {
  expect(isTitleOnItsWay(chat.id)).toBe(false);
  expect(titleOnItsWay(chat)).toBe(true);
  // A second message joins the wait, so it isn't the one to end it.
  expect(titleOnItsWay(chat)).toBe(false);
  // Setting up a folder has no limit of its own.
  vi.advanceTimersByTime(10 * TITLE_WAIT_MS);
  expect(isTitleOnItsWay(chat.id)).toBe(true);
  titleSettled(chat.id);
  titleSettled(chat.id);
  expect(isTitleOnItsWay(chat.id)).toBe(false);
  expect(told).toBe(1);
});

it.each([
  ['a chat with a title', { label: 'Login fix' }],
  ['a name the person cleared', { labelSource: 'manual' }],
  ['a main chat', { type: 'coordinator' }],
  ['a chat read from another app', { surfaceKind: 'imported_agent' }],
] as const)('never waits for %s, which a message does not name', (_, over) => {
  expect(titleOnItsWay({ ...chat, ...over })).toBe(false);
  expect(isTitleOnItsWay(chat.id)).toBe(false);
});

it('gives up on naming that never answers', () => {
  titleOnItsWay(chat);
  titleStarted(chat);
  vi.advanceTimersByTime(TITLE_WAIT_MS - 1);
  expect(isTitleOnItsWay(chat.id)).toBe(true);
  vi.advanceTimersByTime(1);
  expect(isTitleOnItsWay(chat.id)).toBe(false);
  expect(told).toBe(1);
});

it('counts from the last time naming started, and leaves the telling to a caller with a title to announce', () => {
  titleStarted(chat);
  vi.advanceTimersByTime(TITLE_WAIT_MS - 1);
  titleStarted(chat);
  vi.advanceTimersByTime(TITLE_WAIT_MS - 1);
  expect(isTitleOnItsWay(chat.id)).toBe(true);
  titleSettled(chat.id, { tell: false });
  vi.advanceTimersByTime(TITLE_WAIT_MS);
  expect(told).toBe(0);
});

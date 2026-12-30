import { afterEach, expect, it, vi } from 'vitest';
import { memoryStorage } from '@/test/fixtures/memory-storage';
import { DocumentSaveQueue, draftDisposition, draftSettlesIn } from './document-saves';
afterEach(() => vi.useRealTimers());
function queue(storage = memoryStorage()) {
  return new DocumentSaveQueue(() => storage);
}
it('retains keystrokes before the debounce and flushes title and body on close', async () => {
  vi.useFakeTimers();
  const saves = queue();
  const writer = vi.fn(async () => {});
  saves.schedule('notes:1', { title: 'latest' }, { title: 'old' }, writer);
  saves.schedule('notes:1', { body: 'text' }, { body: '' }, writer);
  expect(writer).not.toHaveBeenCalled();
  expect(saves.draft('notes:1')?.patch).toEqual({ title: 'latest', body: 'text' });
  await saves.flushAll();
  expect(writer).toHaveBeenCalledWith({ title: 'latest', body: 'text' });
  expect(saves.draft('notes:1')).toBeNull();
});
it('serializes a new edit behind an in-flight save and retains it until acknowledged', async () => {
  vi.useFakeTimers();
  const saves = queue();
  let acknowledge!: () => void;
  const writer = vi.fn().mockImplementationOnce(() => new Promise<void>(resolve => { acknowledge = resolve; })).mockResolvedValue(undefined);
  saves.schedule('notes:1', { body: 'first' }, { body: '' }, writer);
  const pending = saves.flushAll();
  saves.schedule('notes:1', { body: 'second' }, { body: '' }, writer);
  expect(writer).toHaveBeenCalledTimes(1);
  expect(saves.draft('notes:1')?.patch.body).toBe('second');
  acknowledge();
  await pending;
  expect(writer.mock.calls).toEqual([[{ body: 'first' }], [{ body: 'second' }]]);
});
it('retains failed writes and detects an external edit before recovery', async () => {
  vi.useFakeTimers();
  const saves = queue();
  saves.schedule('notes:1', { body: 'draft' }, { body: 'old' }, async () => { throw new Error('offline'); });
  await expect(saves.flushAll()).rejects.toThrow('could not be saved');
  const draft = saves.draft('notes:1')!;
  expect(draftDisposition(draft, { body: 'old' })).toBe('retry');
  expect(draftDisposition(draft, { body: 'draft' })).toBe('saved');
  expect(draftDisposition(draft, { body: 'someone else' })).toBe('conflict');
});

it('does not block close after acknowledged writes when local storage is disabled', async () => {
  const saves = new DocumentSaveQueue(() => { throw new Error('storage is disabled'); });
  const writer = vi.fn(async () => {});
  expect(() => saves.schedule('notes:1', { body: 'latest' }, { body: '' }, writer)).toThrow('storage is disabled');
  expect(saves.has()).toBe(true);
  await expect(saves.flushAll()).resolves.toBeUndefined();
  expect(writer).toHaveBeenCalledExactlyOnceWith({ body: 'latest' });
  expect(saves.has()).toBe(false);
});

it('continues serial writes when storage becomes unavailable during a save', async () => {
  vi.useFakeTimers();
  let storageAvailable = true;
  const storage = memoryStorage();
  const saves = new DocumentSaveQueue(() => {
    if (!storageAvailable) throw new Error('storage is disabled');
    return storage;
  });
  let acknowledge!: () => void;
  const writer = vi.fn().mockImplementationOnce(() => new Promise<void>(resolve => { acknowledge = resolve; })).mockResolvedValue(undefined);
  saves.schedule('notes:1', { body: 'first' }, { body: '' }, writer);
  const pending = saves.flushAll();
  saves.schedule('notes:1', { body: 'second' }, { body: '' }, writer);
  storageAvailable = false;
  acknowledge();
  await expect(pending).resolves.toBeUndefined();
  expect(writer.mock.calls).toEqual([[{ body: 'first' }], [{ body: 'second' }]]);
  expect(saves.has()).toBe(false);
});

it('retains failed writes in memory even when draft persistence also fails', async () => {
  const saves = new DocumentSaveQueue(() => { throw new Error('storage is disabled'); });
  const writer = vi.fn().mockRejectedValueOnce(new Error('server unavailable')).mockResolvedValue(undefined);
  expect(() => saves.schedule('notes:1', { body: 'latest' }, { body: '' }, writer)).toThrow('storage is disabled');
  await expect(saves.flush('notes:1')).rejects.toThrow('server unavailable');
  expect(saves.has()).toBe(true);
  await saves.flushAll();
  expect(writer.mock.calls).toEqual([[{ body: 'latest' }], [{ body: 'latest' }]]);
  expect(saves.has()).toBe(false);
});

it('retains unacknowledged patches for an explicit API-upgrade refresh, refusing quota failure', async () => {
  const saves = queue();
  saves.schedule('notes:upgrade', { body: 'newest text' }, { body: 'before' }, async () => { throw new Error('api_protocol'); });
  await expect(saves.flushAll()).rejects.toThrow();
  saves.retainAll();
  expect(saves.draft('notes:upgrade')).toMatchObject({ patch: { body: 'newest text' }, base: { body: 'before' } });
  const noStorage = new DocumentSaveQueue(() => { throw new Error('quota'); });
  expect(() => noStorage.schedule('notes:1', { body: 'unsaved' }, { body: '' }, async () => {})).toThrow('quota');
  expect(() => noStorage.retainAll()).toThrow('quota');
  await noStorage.flushAll();
});

it('retries a save that failed in passing, so the unload guard clears on its own', async () => {
  vi.useFakeTimers();
  const saves = queue();
  const writer = vi.fn()
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockRejectedValueOnce(Object.assign(new Error('API 503'), { status: 503 }))
    .mockResolvedValue(undefined);
  saves.schedule('notes:1', { body: 'draft' }, { body: '' }, writer);
  await vi.advanceTimersByTimeAsync(500);
  expect(writer).toHaveBeenCalledTimes(1);
  expect(saves.has()).toBe(true);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(writer).toHaveBeenCalledTimes(2);
  expect(saves.has()).toBe(true);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(writer.mock.calls).toEqual([[{ body: 'draft' }], [{ body: 'draft' }], [{ body: 'draft' }]]);
  expect(saves.has()).toBe(false);
  expect(saves.draft('notes:1')).toBeNull();
});

it('keeps an author-refused save as a retained draft instead of retrying it', async () => {
  vi.useFakeTimers();
  const saves = queue();
  const writer = vi.fn().mockRejectedValue(Object.assign(new Error('API 404'), { status: 404 }));
  saves.schedule('notes:1', { body: 'draft' }, { body: '' }, writer);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(writer).toHaveBeenCalledTimes(1);
  expect(saves.has()).toBe(false);
  expect(saves.draft('notes:1')?.patch).toEqual({ body: 'draft' });
});

it.each([
  { data: { httpStatus: 400 } },
  { data: { httpStatus: 409 } },
  { meta: { response: { status: 426 } } },
  { cause: { status: 403 } },
  { cause: { status: 424 } },
])('retains refused tRPC/proxy saves without an automatic retry: %j', async failure => {
  vi.useFakeTimers();
  const saves = queue();
  const writer = vi.fn().mockRejectedValue(Object.assign(new Error('refused'), failure));
  saves.schedule('notes:1', { body: 'draft' }, { body: '' }, writer);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(writer).toHaveBeenCalledTimes(1);
  expect(saves.draft('notes:1')?.patch).toEqual({ body: 'draft' });
});

it('retries a tRPC maintenance failure and clears the draft after acknowledgement', async () => {
  vi.useFakeTimers();
  const saves = queue();
  const writer = vi.fn().mockRejectedValueOnce({ data: { httpStatus: 503 } }).mockResolvedValue(undefined);
  saves.schedule('notes:1', { body: 'draft' }, { body: '' }, writer);
  await vi.advanceTimersByTimeAsync(500 + 2_000);
  expect(writer).toHaveBeenCalledTimes(2);
  expect(saves.has()).toBe(false);
});

it('backs off retries and lets a new edit restart the debounce', async () => {
  vi.useFakeTimers();
  const saves = queue();
  const writer = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
  saves.schedule('notes:1', { body: 'a' }, { body: '' }, writer);
  await vi.advanceTimersByTimeAsync(500 + 2_000 + 5_000 + 15_000);
  expect(writer).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(29_000);
  expect(writer).toHaveBeenCalledTimes(4);
  writer.mockResolvedValue(undefined);
  saves.schedule('notes:1', { body: 'ab' }, { body: '' }, writer);
  await vi.advanceTimersByTimeAsync(500);
  expect(writer).toHaveBeenLastCalledWith({ body: 'ab' });
  expect(saves.has()).toBe(false);
});

it('retains an author-refused draft without retrying or holding the leave guard forever', async () => {
  vi.useFakeTimers();
  const saves = queue();
  const writer = vi.fn().mockRejectedValue(Object.assign(new Error('Original team author required'), { status: 403 }));
  saves.schedule('team:old-author:task', { title: 'Kept text' }, { title: 'Saved text' }, writer);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(writer).toHaveBeenCalledTimes(1);
  expect(saves.draft('team:old-author:task')?.patch).toEqual({ title: 'Kept text' });
  expect(saves.has()).toBe(false);
});

it('gives another window time to finish a save before calling its draft left behind', () => {
  vi.useFakeTimers();
  const saves = queue();
  saves.schedule('notes:1', { body: 'typing' }, { body: '' }, async () => { throw new Error('offline'); });
  const draft = saves.draft('notes:1')!;
  expect(draftSettlesIn(draft, 'main')).toBeGreaterThan(0);
  vi.setSystemTime(Date.now() + 10_000);
  expect(draftSettlesIn(draft, 'main')).toBe(0);
  // From before drafts carried a time, and from a clock set back since.
  expect(draftSettlesIn({ patch: {}, base: {} }, 'main')).toBe(0);
  expect(draftSettlesIn({ patch: {}, base: {}, at: Date.now() + 3_600_000 }, 'main')).toBeLessThanOrEqual(5_000);
});

it("doesn't wait for a save of its own that a reload cut off", () => {
  const saved = { patch: {}, base: {}, at: Date.now() };
  expect(draftSettlesIn({ ...saved, by: 'main' }, 'main')).toBe(0);
  expect(draftSettlesIn({ ...saved, by: 'a1b2c3d4' }, 'main')).toBeGreaterThan(0);
  // A browser that keeps no name for the window can't tell, so it waits.
  expect(draftSettlesIn(saved, null)).toBeGreaterThan(0);
});

it("keeps one window's draft when another window's save of the same note succeeds", async () => {
  vi.useFakeTimers();
  const storage = memoryStorage();
  const a = queue(storage), b = queue(storage);
  a.schedule('notes:1', { body: 'from A' }, { body: '' }, async () => {});
  b.schedule('notes:1', { body: 'from B' }, { body: '' }, async () => { throw new TypeError('Failed to fetch'); });
  await expect(b.flush('notes:1')).rejects.toThrow();
  await a.flushAll();
  expect(a.draft('notes:1')).toBeNull();
  // B's window is gone. The next one to open the note finds what it typed.
  const [left, ...more] = queue(storage).left('notes:1');
  expect(more).toEqual([]);
  expect(left.draft.patch).toEqual({ body: 'from B' });
});

it('keeps a draft from before a reload while the same note is typed in again', async () => {
  vi.useFakeTimers();
  const storage = memoryStorage();
  queue(storage).schedule('notes:1', { body: 'before the reload' }, { body: '' }, async () => {});
  const after = queue(storage);
  after.schedule('notes:1', { body: 'after it' }, { body: '' }, async () => {});
  await after.flushAll();
  const [left] = after.left('notes:1');
  expect(left.draft.patch).toEqual({ body: 'before the reload' });
  after.retire(left);
  expect(after.left('notes:1')).toEqual([]);
});

it('finds drafts kept before each page had its own, never another note’s, and retires only what it read', () => {
  const storage = memoryStorage();
  const text = (body: string, at?: number) => JSON.stringify({ patch: { body }, base: { body: '' }, at });
  storage.setItem('ri:document-draft:v1:notes:1', text('from an older Ri'));
  storage.setItem('ri:document-draft:v1:notes:1@x', text('newer', 5));
  storage.setItem('ri:document-draft:v1:notes:11', text('another note'));
  storage.setItem('ri:document-draft:v1:team:maya:notes:1', text('someone else’s'));
  const saves = queue(storage);
  const left = saves.left('notes:1');
  expect(left.map(({ draft }) => draft.patch.body)).toEqual(['newer', 'from an older Ri']);
  storage.setItem('ri:document-draft:v1:notes:1@x', text('typed in since', 6));
  for (const each of left) saves.retire(each);
  expect(saves.left('notes:1').map(({ draft }) => draft.patch.body)).toEqual(['typed in since']);
});

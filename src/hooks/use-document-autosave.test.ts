import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseHTML } from 'linkedom';
import { memoryStorage } from '@/test/fixtures/memory-storage';
import { DocumentSaveQueue, documentSaves } from '@/lib/client/document-saves';
import { liveBodies } from '@/lib/client/live-bodies';
import { useDocumentAutosave, useLiveText, usePendingDocument } from './use-document-autosave';

interface Question { action: { label: string; onClick(): void }; cancel: { label: string; onClick(): void } }
const notices = vi.hoisted(() => ({ warning: vi.fn((_message: string, _options: Question) => 'question'), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() }));
vi.mock('sonner', () => ({ toast: notices }));

let root: Root | undefined;
let stored: Map<string, string>;
let storage: ReturnType<typeof memoryStorage>;
let cleanupAllowed: boolean;
const writer = vi.fn(async (_input: unknown): Promise<unknown> => undefined);

function Harness() {
  useDocumentAutosave('notes', 'review-note', { body: 'original' }, writer);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>');
  stored = new Map();
  cleanupAllowed = true;
  storage = memoryStorage(stored);
  const remove = storage.removeItem;
  storage.removeItem = key => {
    if (!cleanupAllowed) throw new Error('storage cleanup denied');
    remove(key);
  };
  Object.assign(window, { localStorage: storage, location: new URL('http://127.0.0.1/') });
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  notices.warning.mockClear();
  notices.error.mockClear();
  notices.dismiss.mockClear();
  writer.mockClear();
});
afterEach(async () => {
  cleanupAllowed = true;
  await act(async () => root?.unmount());
  await documentSaves.flushAll();
  root = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount() {
  root = createRoot(document.createElement('div'));
  await act(async () => root!.render(createElement(Harness)));
}

it('does not silently replay a stale draft after an acknowledged write and denied cleanup', async () => {
  const previousSession = new DocumentSaveQueue(() => storage);
  previousSession.schedule('notes:review-note', { body: 'older draft' }, { body: 'original' }, async () => {});
  cleanupAllowed = false;
  await previousSession.flushAll();
  expect(previousSession.has()).toBe(false);
  expect(previousSession.draft('notes:review-note')).not.toBeNull();
  // Another client can subsequently restore the original body. Field equality
  // with the draft base must not be interpreted as permission to overwrite it.
  cleanupAllowed = true;
  await mount();
  // It could still be another window's save on its way.
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(notices.warning).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(writer).not.toHaveBeenCalled();
  expect(notices.warning).toHaveBeenCalledOnce();
  const options = notices.warning.mock.calls[0][1];
  expect(options.action.label).toBe('Restore draft');
  expect(options.cancel.label).toBe('Discard draft');
  await act(async () => options.action.onClick());
  await act(async () => { await documentSaves.flushAll(); });
  expect(writer).toHaveBeenCalledExactlyOnceWith({ id: 'review-note', body: 'older draft' });
  expect(stored.size).toBe(0);
});

it('discards a retained draft only when the user chooses it', async () => {
  storage.setItem('ri:document-draft:v1:notes:review-note', JSON.stringify({ patch: { body: 'draft' }, base: { body: 'original' } }));
  await mount();
  expect(stored.size).toBe(1);
  notices.warning.mock.calls[0][1].cancel.onClick();
  expect(stored.size).toBe(0);
  expect(writer).not.toHaveBeenCalled();
});

it('reports a denied discard without losing the retained draft', async () => {
  storage.setItem('ri:document-draft:v1:notes:review-note', JSON.stringify({ patch: { body: 'draft' }, base: { body: 'original' } }));
  await mount();
  cleanupAllowed = false;
  expect(() => notices.warning.mock.calls[0][1].cancel.onClick()).not.toThrow();
  expect(stored.size).toBe(1);
  expect(writer).not.toHaveBeenCalled();
  expect(notices.error).toHaveBeenCalledWith('Could not discard the retained draft. It was left in storage.');
});

it('retires an explicitly restored personal legacy draft only after the scoped write is acknowledged', async () => {
  Object.assign(document.documentElement.dataset, { riAuthority: 'personal', riHome: 'personal-home', riViewer: 'local' });
  const legacyKey = 'ri:document-draft:v1:notes:review-note';
  storage.setItem(legacyKey, JSON.stringify({ patch: { body: 'draft' }, base: { body: 'original' } }));
  let acknowledge!: () => void;
  writer.mockImplementationOnce(() => new Promise<void>(resolve => { acknowledge = resolve; }));
  await mount();
  expect(writer).not.toHaveBeenCalled();
  await act(async () => notices.warning.mock.calls[0][1].action.onClick());
  const pending = documentSaves.flushAll();
  expect(stored.has(legacyKey)).toBe(true);
  expect(stored.size).toBe(2);
  await act(async () => { acknowledge(); await pending; });
  expect(stored.size).toBe(0);
  expect(writer).toHaveBeenCalledExactlyOnceWith({ id: 'review-note', body: 'draft' });
});

it('never offers an unscoped legacy draft to a team member with the same record id', async () => {
  Object.assign(document.documentElement.dataset, { riAuthority: 'team', riHome: 'team-home', riViewer: 'new-member' });
  const legacyKey = 'ri:document-draft:v1:notes:review-note';
  storage.setItem(legacyKey, JSON.stringify({ patch: { body: 'private legacy draft' }, base: { body: 'original' } }));
  await mount();
  expect(notices.warning).not.toHaveBeenCalled();
  expect(writer).not.toHaveBeenCalled();
  expect(stored.has(legacyKey)).toBe(true);
});

it('keeps a pending draft with its original member when a cookie-only document identity changes', async () => {
  Object.assign(document.documentElement.dataset, { riAuthority: 'team', riHome: 'team-home', riViewer: 'original-member' });
  let edit!: (patch: { body: string }) => void;
  function Capture() {
    const save = useDocumentAutosave<{ id: string; body: string }>('notes', 'review-note', { body: 'original' }, writer);
    useEffect(() => { edit = save; }, [save]); return null;
  }
  root = createRoot(document.createElement('div'));
  await act(async () => root!.render(createElement(Capture)));
  await act(async () => edit({ body: 'Original member draft' }));
  document.documentElement.dataset.riViewer = 'replacement-member';
  await expect(documentSaves.flushAll()).rejects.toThrow();
  expect(writer).not.toHaveBeenCalled();
  expect([...stored.entries()]).toEqual([[expect.stringContaining('original-member'), expect.stringContaining('Original member draft')]]);
  // Only the original author can explicitly retry this pending session.
  document.documentElement.dataset.riViewer = 'original-member';
  await act(async () => documentSaves.flushAll());
  expect(writer).toHaveBeenCalledExactlyOnceWith({ id: 'review-note', body: 'Original member draft' });
});

it('says nothing about a draft another window finishes saving', async () => {
  const otherWindow = new DocumentSaveQueue(() => storage);
  otherWindow.schedule('notes:review-note', { body: 'typed in the other window' }, { body: 'original' }, async () => {});
  await mount();
  await otherWindow.flushAll();
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(notices.warning).not.toHaveBeenCalled();
  expect(writer).not.toHaveBeenCalled();
});

it('offers what this window was typing before a reload at once, before typing can replace it', async () => {
  Object.assign(window, { riDesktop: { windowId: 'main' } });
  const beforeReload = new DocumentSaveQueue(() => storage, () => 'main');
  beforeReload.schedule('notes:review-note', { body: 'typed just before the reload' }, { body: 'original' }, async () => {});
  await mount();
  expect(notices.warning).toHaveBeenCalledOnce();
  await act(async () => notices.warning.mock.calls[0][1].action.onClick());
  await act(async () => { await documentSaves.flushAll(); });
  expect(writer).toHaveBeenCalledExactlyOnceWith({ id: 'review-note', body: 'typed just before the reload' });
});

const DRAFT = 'ri:document-draft:v1:notes:review-note@earlier';
interface Doc { body: string; bodyRevision: number }
/** A note open in this window, as its page reads it. */
function Open({ id = 'review-note', doc }: { id?: string; doc: Doc }) {
  const shown = usePendingDocument('notes', id, doc);
  const live = useLiveText('notes', id);
  const save = useDocumentAutosave<{ id: string; body?: string }>('notes', id, doc, writer);
  useEffect(() => { live.took(doc.body, text => text); }, [live, doc.body]);
  useEffect(() => { opened = { save, body: shown!.body }; });
  return null;
}
let opened: { save: (patch: { body?: string }) => void; body: string };

it('puts back what a draft changed, and leaves what was written since', async () => {
  storage.setItem(DRAFT, JSON.stringify({ patch: { body: 'First, typed offline\n\nSecond' }, base: { body: 'First\n\nSecond' } }));
  root = createRoot(document.createElement('div'));
  await act(async () => root!.render(createElement(Open, { doc: { body: 'First\n\nSecond, from the phone', bodyRevision: 7 } })));
  await act(async () => notices.warning.mock.calls.at(-1)![1].action.onClick());
  // The recovery copy stays until the Home has it.
  expect(stored.has(DRAFT)).toBe(true);
  await act(async () => { await documentSaves.flushAll(); });
  expect(writer).toHaveBeenCalledExactlyOnceWith({ id: 'review-note', body: 'First, typed offline\n\nSecond, from the phone', expectedBodyRevision: 7 });
  expect(stored.has(DRAFT)).toBe(false);
});

it('clears only what was there when a task was cleared, and leaves what was written since', async () => {
  storage.setItem('ri:document-draft:v1:tasks:review-task@earlier', JSON.stringify({ patch: { body: null }, base: { body: 'Plan' } }));
  function OpenTask({ doc }: { doc: Doc }) {
    usePendingDocument('tasks', 'review-task', doc);
    const live = useLiveText('tasks', 'review-task');
    useDocumentAutosave<{ id: string; body?: string | null }>('tasks', 'review-task', doc, writer);
    useEffect(() => { live.took(doc.body, text => text); }, [live, doc.body]);
    return null;
  }
  root = createRoot(document.createElement('div'));
  await act(async () => root!.render(createElement(OpenTask, { doc: { body: 'Plan\n\nBring the keys, from the phone', bodyRevision: 7 } })));
  await act(async () => notices.warning.mock.calls.at(-1)![1].action.onClick());
  await act(async () => { await documentSaves.flushAll(); });
  expect(writer).toHaveBeenCalledExactlyOnceWith({ id: 'review-task', body: 'Bring the keys, from the phone', expectedBodyRevision: 7 });
});

it("doesn't bring back a draft another window discarded", async () => {
  storage.setItem(DRAFT, JSON.stringify({ patch: { body: 'typed offline' }, base: { body: 'original' } }));
  root = createRoot(document.createElement('div'));
  await act(async () => root!.render(createElement(Open, { doc: { body: 'original', bodyRevision: 1 } })));
  storage.removeItem(DRAFT);
  await act(async () => { window.dispatchEvent(Object.assign(new window.Event('storage'), { key: DRAFT, newValue: null })); });
  expect(notices.dismiss).toHaveBeenCalledExactlyOnceWith('question');
  await act(async () => notices.warning.mock.calls.at(-1)![1].action.onClick());
  await act(async () => { await documentSaves.flushAll(); });
  expect(writer).not.toHaveBeenCalled();
});

it('takes its question away with the document it was about', async () => {
  storage.setItem(DRAFT, JSON.stringify({ patch: { body: 'typed offline' }, base: { body: 'original' } }));
  root = createRoot(document.createElement('div'));
  await act(async () => root!.render(createElement(Open, { doc: { body: 'original', bodyRevision: 1 } })));
  expect(notices.warning).toHaveBeenCalledOnce();
  const old = notices.warning.mock.calls.at(-1)![1];
  await act(async () => root!.render(createElement(Open, { id: 'other-note', doc: { body: 'other', bodyRevision: 1 } })));
  expect(notices.dismiss).toHaveBeenCalledExactlyOnceWith('question');
  // Answered while it was closing, it writes in neither note.
  await act(async () => old.action.onClick());
  await act(async () => { await documentSaves.flushAll(); });
  expect(writer).not.toHaveBeenCalled();
  // And asks again when it's back.
  await act(async () => root!.render(createElement(Open, { doc: { body: 'original', bodyRevision: 1 } })));
  expect(notices.warning).toHaveBeenCalledTimes(2);
});

it('stays empty when the note was cleared elsewhere and nothing changed here', async () => {
  root = createRoot(document.createElement('div'));
  const at = (body: string, bodyRevision: number) => createElement(Open, { id: 'cleared', doc: { body, bodyRevision } });
  await act(async () => root!.render(at('Plan', 1)));
  // A letter typed and taken back, while the other window's clearing is on its way.
  await act(async () => opened.save({ body: 'Plan' }));
  liveBodies.observe('notes:cleared', { body: '', revision: 2 });
  await act(async () => { await documentSaves.flushAll(); });
  expect(writer).toHaveBeenCalledExactlyOnceWith({ id: 'cleared', body: '', expectedBodyRevision: 2 });
});

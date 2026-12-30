import { apiErrorStatus } from '@/lib/api/error-status';
import { windowName } from './window-state';

type Patch = Record<string, unknown>;
export interface DocumentDraft {
  patch: Patch;
  base: Patch;
  /** When it was last typed in. Every window can see these, so a fresh one may still be on its way from another. */
  at?: number;
  /** The window it was typed in (`windowName`). */
  by?: string;
}
/** Editors with their own write protocol still participate in the viewer's
 * save handshake. In particular, a shared body's conflict must veto leaving. */
interface RegisteredDocumentSave {
  flush(): Promise<void>;
  hasUnsaved(): boolean;
  retainDraft(): void;
}
interface PendingSave extends Omit<DocumentDraft, 'at' | 'by'> {
  writer: (patch: Patch) => Promise<unknown>;
  timer?: ReturnType<typeof setTimeout>;
  running?: Promise<void>;
  inFlight?: Patch;
  visible: Readonly<Patch>;
  failures: number;
  blocked?: boolean;
}
/** Its storage name, for retiring exactly this one. */
export interface RetainedDraft { name: string; draft: DocumentDraft }
type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;
const prefix = 'ri:document-draft:v1:';
const retryDelays = [2_000, 5_000, 15_000, 30_000, 60_000];

/** An unreachable home, a gateway or a server error can pass. A save the
 * server refused (4xx) stays pending for explicit recovery instead. */
function retryable(error: unknown) {
  const status = apiErrorStatus(error);
  return typeof status !== 'number' || status >= 500 || status === 408 || status === 429;
}

/** One serial writer per document, shared across page and slideout mounts.
 * Drafts are retained synchronously before the network debounce begins.
 *
 * Each page keeps its own under a name nobody else writes, so one window's
 * save never clears what another typed, and typing never replaces a draft
 * left from before a reload. */
export class DocumentSaveQueue {
  private pending = new Map<string, PendingSave>();
  private listeners = new Map<string, Set<() => void>>();
  private registered = new Set<RegisteredDocumentSave>();
  private page = Math.random().toString(36).slice(2);
  constructor(private storage: () => DraftStorage, private owner: () => string | null = () => null) {}

  private name(key: string) { return `${prefix}${key}@${this.page}`; }
  private read(name: string): DocumentDraft | null {
    const text = this.storage().getItem(name);
    if (!text) return null;
    const value = JSON.parse(text) as DocumentDraft;
    if (!value.patch || !value.base || typeof value.patch !== 'object' || typeof value.base !== 'object') throw new Error('Invalid retained draft');
    return value;
  }
  /** What this page is keeping of a document until it's saved. */
  draft(key: string): DocumentDraft | null { return this.read(this.name(key)); }

  /** What other pages kept of a document: another window open now, or one from before a reload or a crash. Newest first. */
  left(key: string): RetainedDraft[] {
    const storage = this.storage();
    // Drafts from before pages had their own have no name after the document's.
    const names = Array.from({ length: storage.length }, (_, i) => storage.key(i)!)
      .filter(name => (name === prefix + key || name.startsWith(`${prefix}${key}@`)) && name !== this.name(key));
    return names.flatMap(name => { const draft = this.read(name); return draft ? [{ name, draft }] : []; })
      .sort((a, b) => (b.draft.at ?? 0) - (a.draft.at ?? 0));
  }

  /** Whether a draft is still there just as it was read. Another window may have restored or discarded it since. */
  keeps({ name, draft }: RetainedDraft) { return JSON.stringify(this.read(name)) === JSON.stringify(draft); }

  /** Forget a draft, unless it was typed in since it was read. */
  retire(retained: RetainedDraft) { if (this.keeps(retained)) this.storage().removeItem(retained.name); }
  has(key?: string) { return key ? this.pending.has(key) : [...this.pending.values()].some(state => !state.blocked) || [...this.registered].some(save => save.hasUnsaved()); }

  register(save: RegisteredDocumentSave) {
    this.registered.add(save);
    return () => { this.registered.delete(save); };
  }

  /** Only this session's unacknowledged edits belong in the active document.
   * Reading a retained draft must never silently restore an older session. */
  pendingPatch(key: string): Readonly<Patch> | undefined { return this.pending.get(key)?.visible; }
  subscribe(key: string, listener: () => void) {
    let listeners = this.listeners.get(key);
    if (!listeners) this.listeners.set(key, listeners = new Set());
    listeners.add(listener);
    return () => { listeners.delete(listener); if (!listeners.size) this.listeners.delete(key); };
  }
  private changed(key: string) { for (const listener of this.listeners.get(key) ?? []) listener(); }

  schedule(key: string, patch: Patch, base: Patch, writer: PendingSave['writer']) {
    let state = this.pending.get(key);
    if (!state) {
      state = { patch: {}, base: {}, writer, visible: {}, failures: 0 };
      this.pending.set(key, state);
    }
    for (const field of Object.keys(patch)) {
      if (!(field in state.base)) state.base[field] = base[field] ?? null;
    }
    Object.assign(state.patch, patch);
    state.blocked = false;
    state.writer = writer;
    state.visible = { ...state.inFlight, ...state.patch };
    this.changed(key);
    this.persist(key, state);
    clearTimeout(state.timer);
    state.timer = setTimeout(() => { void this.flush(key).catch(() => {}); }, 500);
  }

  private persist(key: string, state: PendingSave) {
    this.storage().setItem(this.name(key), JSON.stringify({ patch: { ...state.inFlight, ...state.patch }, base: state.base, at: Date.now(), by: this.owner() ?? undefined } satisfies DocumentDraft));
  }

  async flush(key: string): Promise<void> {
    const state = this.pending.get(key);
    if (!state) return;
    clearTimeout(state.timer);
    if (state.running) return state.running;
    state.running = (async () => {
      while (Object.keys(state.patch).length) {
        const patch = state.patch;
        state.patch = {};
        state.inFlight = patch;
        try {
          await state.writer(patch);
        } catch (error) {
          state.patch = { ...patch, ...state.patch };
          state.inFlight = undefined;
          // The write error remains authoritative when local storage also
          // fails. Keep the in-memory patch available for the next retry.
          try {
            this.persist(key, state);
            // A permanently refused author keeps a durable recovery draft, without
            // an endless unload warning on a Home they can no longer write.
            state.blocked = [401, 403, 404, 410].includes(apiErrorStatus(error) ?? 0);
          } catch { /* Keep the leave guard when retention itself failed. */ }
          // A save that failed in passing (a restart, a dropped connection)
          // must not hold the unload guard until the next keystroke.
          if (retryable(error)) {
            const delay = retryDelays[Math.min(state.failures++, retryDelays.length - 1)];
            state.timer = setTimeout(() => { void this.flush(key).catch(() => {}); }, delay);
          }
          throw error;
        }
        state.failures = 0;
        state.inFlight = undefined;
        Object.assign(state.base, patch);
        if (Object.keys(state.patch).length) {
          state.visible = { ...state.patch };
          this.changed(key);
          // Storage restrictions must not prevent already-queued edits from
          // reaching the server. schedule() reports retention failures.
          try { this.persist(key, state); } catch { /* Continue the serial writer. */ }
        }
      }
      // All writes are acknowledged. A denied localStorage cleanup must not
      // leave a phantom pending save that blocks close or reload forever.
      try { this.storage().removeItem(this.name(key)); } catch { /* Recovery never silently replays retained drafts. */ }
      this.pending.delete(key);
      this.changed(key);
    })();
    try { await state.running; } finally { state.running = undefined; }
  }

  /** Explicit update recovery may reload only after every unsaved edit is
   * durably retained. A storage error must keep this view open. */
  retainAll() {
    for (const [key, state] of this.pending) this.persist(key, state);
    for (const save of this.registered) if (save.hasUnsaved()) save.retainDraft();
  }

  async flushAll() {
    const results = await Promise.allSettled([
      ...[...this.pending.keys()].map(key => this.flush(key)),
      ...[...this.registered].map(save => save.flush()),
    ]);
    if (results.some(result => result.status === 'rejected') || this.has()) throw new Error('Some edits could not be saved. Keep this window open and retry.');
  }
}

export const documentSaves = new DocumentSaveQueue(() => window.localStorage, windowName);

/** How long a draft counts as another window's save in progress. Well past a save, and short enough to offer a lost one while the document is still open. */
const IN_PROGRESS_MS = 5_000;

/** Milliseconds until a draft can be called left behind rather than still being saved, or 0. One this same window left, before a reload, has nobody saving it. */
export function draftSettlesIn(draft: DocumentDraft, reader: string | null, now = Date.now()): number {
  return draft.at === undefined || (reader && draft.by === reader) ? 0 : Math.max(0, Math.min(IN_PROGRESS_MS, draft.at + IN_PROGRESS_MS - now));
}

export function draftDisposition(draft: DocumentDraft, current: Patch): 'saved' | 'retry' | 'conflict' {
  const equal = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const fields = Object.keys(draft.patch);
  if (fields.every(field => equal(current[field], draft.patch[field]))) return 'saved';
  if (fields.every(field => equal(current[field], draft.base[field]) || equal(current[field], draft.patch[field]))) return 'retry';
  return 'conflict';
}

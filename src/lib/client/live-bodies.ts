/**
 * The text of each note and task this window has open, kept in step with every
 * other window (docs/multi-window.md).
 *
 * Two facts per document do all the work:
 * - `stored`: the newest text and revision this window has seen on the Home.
 * - `held`: the stored text its editor last took in, which is what its typing
 *   was typed on. Only the editor moves it, by saying what it now holds, so a
 *   keystroke that lands before new text reaches the editor is still compared
 *   with the text it was really typed on.
 *
 * A save sends what was typed merged into `stored`, naming that revision. If
 * someone wrote in between, the Home refuses with the text it has, and the
 * save merges into that and goes again. So a window with an older copy can
 * never replace newer text, and nobody is asked to choose.
 */
import { bodyConflict } from '@/lib/api/body-conflict';
import { mergeScratchpad } from '@/lib/scratchpad/merge';

export interface StoredBody { body: string; revision: number }

interface OpenBody {
  stored: StoredBody;
  held: string | null;
  /** Writes any markdown as the editor would. Agents write `*` lists and the
   * editor writes `-`, and without this every such line would look edited. */
  canonical: (markdown: string) => string;
}

/** Each refusal means someone else saved in the moment between. Several in a row is a fault, not a race. */
const MAX_ATTEMPTS = 6;

export class LiveBodies {
  private open = new Map<string, OpenBody>();
  private listeners = new Map<string, Set<() => void>>();

  subscribe(key: string, listener: () => void): () => void {
    const listeners = this.listeners.get(key) ?? new Set();
    this.listeners.set(key, listeners.add(listener));
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(key);
    };
  }
  private changed(key: string) { for (const listener of this.listeners.get(key) ?? []) listener(); }

  stored(key: string): StoredBody | undefined { return this.open.get(key)?.stored; }

  /** A copy of the record arrived. Answers can cross on the way, so an older one is ignored. */
  observe(key: string, stored: StoredBody): void {
    const doc = this.open.get(key);
    if (doc && stored.revision <= doc.stored.revision) return;
    if (doc) doc.stored = stored;
    else this.open.set(key, { stored, held: null, canonical: (markdown) => markdown });
    this.changed(key);
  }

  /** The editor now holds this stored text, exactly as of this moment. */
  took(key: string, body: string, canonical: OpenBody['canonical']): void {
    const doc = this.open.get(key);
    if (!doc) return;
    doc.held = body;
    doc.canonical = canonical;
  }

  /** Save what was typed. `write` sends one attempt and resolves with the record as stored. */
  async save<Result>(
    key: string, typed: string,
    write: (body: string, expectedBodyRevision: number | undefined) => Promise<Result>,
  ): Promise<Result> {
    const doc = this.open.get(key);
    // No editor of ours holds it, so there's nothing to compare with.
    if (!doc || doc.held === null) return write(typed, undefined);
    for (let attempt = 1; ; attempt += 1) {
      const { body, revision } = doc.stored;
      const next = body === doc.held ? typed : mergeScratchpad(doc.canonical(doc.held), typed, doc.canonical(body));
      try {
        const result = await write(next, revision);
        const saved = result as { body?: string | null; bodyRevision?: number } | undefined;
        doc.held = typed;
        this.observe(key, { body: saved?.body ?? next, revision: saved?.bodyRevision ?? revision });
        return result;
      } catch (error) {
        const current = bodyConflict(error);
        if (!current || attempt === MAX_ATTEMPTS) throw error;
        doc.stored = { body: current.body, revision: current.bodyRevision };
        this.changed(key);
      }
    }
  }
}

export const liveBodies = new LiveBodies();

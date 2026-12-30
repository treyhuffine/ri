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
 *
 * A save can also be stored without this window hearing so, when the connection
 * drops before the answer. Its text then comes back looking like someone else's,
 * and merging with it would double a line or bring back a deleted one. So what
 * was sent without an answer is remembered, and recognised when it returns.
 */
import { bodyConflict } from '@/lib/api/body-conflict';
import { changesStillIn, mergeScratchpad } from '@/lib/scratchpad/merge';

export interface StoredBody { body: string; revision: number }

interface OpenBody {
  stored: StoredBody;
  held: string | null;
  /** What was sent and never answered, the stored text it was sent to replace, and the typing it was sent for. */
  unanswered: { onto: string; sent: string; typed: string }[];
  /** Writes any markdown as the editor would. Agents write `*` lists and the
   * editor writes `-`, and without this every such line would look edited. */
  canonical: (markdown: string) => string;
}

/** Each refusal means someone else saved in the moment between. Several in a row is a fault, not a race. */
const MAX_ATTEMPTS = 6;
/** Enough for a long stretch of typing with no connection. */
const MAX_UNANSWERED = 50;

/**
 * What was sent without an answer and turns out to have been stored: the
 * stored text is exactly that, or still has every change it made, each at its
 * own place, with someone else's writing around it. Where several fit, the one
 * that says the most. Anything less sure counts as never stored, which can
 * double a line but loses none.
 */
function arrived(doc: OpenBody): OpenBody['unanswered'][number] | null {
  const { unanswered, canonical } = doc;
  const exact = storedAsSent(doc);
  if (exact) return exact;
  const now = canonical(doc.stored.body);
  let best: OpenBody['unanswered'][number] | null = null;
  let most = 0;
  for (const attempt of unanswered) {
    const changes = changesStillIn(canonical(attempt.onto), canonical(attempt.sent), now) ?? 0;
    if (changes >= most && changes > 0) { best = attempt; most = changes; }
  }
  return best;
}

/** What was sent without an answer and is stored word for word. */
function storedAsSent({ unanswered, stored, canonical }: OpenBody) {
  if (!unanswered.length) return undefined;
  const now = canonical(stored.body);
  return unanswered.findLast(({ sent }) => canonical(sent) === now);
}

/** What this window typed since was typed on that. */
function takeAsSaved(doc: OpenBody, { typed }: OpenBody['unanswered'][number]): void {
  doc.held = typed;
  doc.unanswered = [];
}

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

  /** The stored text this window's typing was typed on. */
  held(key: string): string | undefined { return this.open.get(key)?.held ?? undefined; }

  /** Text typed on `base` in an earlier session, brought up to `now`: what it changed, and nothing it was only older than. */
  rebase(key: string, base: string, typed: string, now: string): string {
    const canonical = this.open.get(key)?.canonical ?? ((markdown: string) => markdown);
    return mergeScratchpad(canonical(base), typed, canonical(now));
  }

  /** A copy of the record arrived. Answers can cross on the way, so an older one is ignored. */
  observe(key: string, stored: StoredBody): void {
    const doc = this.open.get(key);
    if (doc && stored.revision <= doc.stored.revision) return;
    if (doc) {
      doc.stored = stored;
      // Known for certain now. Once someone writes around it, that can be a guess.
      const ours = stored.body === doc.held ? undefined : storedAsSent(doc);
      if (ours) takeAsSaved(doc, ours);
    } else this.open.set(key, { stored, held: null, unanswered: [], canonical: (markdown) => markdown });
    this.changed(key);
  }

  /** The editor now holds this stored text, exactly as of this moment. */
  took(key: string, body: string, canonical: OpenBody['canonical']): void {
    const doc = this.open.get(key);
    if (!doc) return;
    doc.held = body;
    doc.unanswered = [];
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
      const ours = body === doc.held ? null : arrived(doc);
      if (ours) takeAsSaved(doc, ours);
      const held: string = doc.held;
      const next = body === held ? typed : mergeScratchpad(doc.canonical(held), typed, doc.canonical(body));
      const before = doc.unanswered;
      doc.unanswered = before.filter(({ sent }) => sent !== next).concat({ onto: body, sent: next, typed });
      // The oldest is the one that was on its way when the connection went, so it stays.
      if (doc.unanswered.length > MAX_UNANSWERED) doc.unanswered.splice(1, 1);
      try {
        const result = await write(next, revision);
        const saved = result as { body?: string | null; bodyRevision?: number } | undefined;
        doc.held = typed;
        doc.unanswered = [];
        this.observe(key, { body: saved?.body ?? next, revision: saved?.bodyRevision ?? revision });
        return result;
      } catch (error) {
        const current = bodyConflict(error);
        if (!current || attempt === MAX_ATTEMPTS) throw error;
        // Refused, so this one is not on its way. An earlier one may be.
        doc.unanswered = before;
        doc.stored = { body: current.body, revision: current.bodyRevision };
        this.changed(key);
      }
    }
  }
}

export const liveBodies = new LiveBodies();

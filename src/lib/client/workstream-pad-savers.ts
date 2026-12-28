import type { ScratchpadSaver } from '@/lib/client/scratchpad-saver';

/**
 * What a message that mentions `@scratchpad` shares, taken the moment the
 * person presses Send or Queue (docs/scratchpad.md, "A workstream's pad").
 * Like an attachment, that copy goes with the message from then on: retries
 * send the same copy, and the Home keeps it with the message through the
 * queue and delivery.
 */

/** The workstream pads open in this window, by execution. */
const open = new Map<string, ScratchpadSaver>();

/**
 * Register an open pad. Closing it leaves it here until its last save has
 * landed: a save that failed keeps it here for good, since its text exists
 * only on this screen (and in the browser's retained draft).
 */
export function registerWorkstreamPad(executionId: string, saver: ScratchpadSaver): () => void {
  open.set(executionId, saver);
  return () => {
    void saver.flush().catch(() => {}).finally(() => {
      if (open.get(executionId) === saver && !saver.hasUnsaved()) open.delete(executionId);
    });
  };
}

/** The pad's text as this window shows it, or undefined when it isn't open here. */
export function visibleWorkstreamPad(executionId: string | null | undefined): string | undefined {
  const saver = executionId ? open.get(executionId) : undefined;
  const view = saver?.snapshot();
  return view?.ready ? view.draft : undefined;
}

export interface PadCopySources {
  executionId: string | null | undefined;
  /** The browser key the pad keeps unsent typing under (`useWorkstreamScratchpad`). */
  draftKey: string | null;
  /** The stored pad as this window last loaded it: null when nothing was stored, undefined when it hasn't loaded. */
  loaded: { body: string; updatedAt: string } | null | undefined;
  storage?: () => Pick<Storage, 'getItem'>;
}

/**
 * A copy of the pad for one message. `version` is set when it came from what
 * the window last loaded, so the Home can refuse it if the pad has changed
 * since (on another screen): the window can't know which version is meant.
 */
export interface PadCopy {
  text: string;
  version?: string;
}

/**
 * The copy a message shares for `@scratchpad`, synchronously, as the person
 * presses Send: the open pad (what they see, typing not yet saved included),
 * or typing kept from a pad closed before it saved, or the pad as this window
 * last loaded it, with its version. 'loading' when the window has none of
 * those yet, so the message waits. Undefined for a message without the mention.
 */
export function padCopyForSend(content: string, sources: PadCopySources): PadCopy | 'loading' | undefined {
  if (!content.includes('[[scratchpad]]')) return undefined;
  const visible = visibleWorkstreamPad(sources.executionId);
  if (visible !== undefined) return { text: visible };
  if (sources.draftKey) {
    try {
      const kept = (sources.storage ?? (() => window.localStorage))().getItem(sources.draftKey);
      const draft = kept ? (JSON.parse(kept) as { draft?: unknown }).draft : undefined;
      if (typeof draft === 'string') return { text: draft };
    } catch { /* Storage off or unreadable: fall through to what was loaded. */ }
  }
  if (sources.loaded === undefined) return 'loading';
  return { text: sources.loaded?.body ?? '', version: sources.loaded?.updatedAt ?? '' };
}

/** Copies taken for messages still on their way, by event id, so Retry sends the same one. */
const sending = new Map<string, PadCopy>();

export function rememberSentCopy(eventId: string, copy: PadCopy | 'loading' | undefined): void {
  if (copy && copy !== 'loading') sending.set(eventId, copy);
}

export function sentCopyFor(eventId: string): PadCopy | undefined {
  return sending.get(eventId);
}

export function forgetSentCopy(eventId: string): void {
  sending.delete(eventId);
}

/** The fields a send or queue request carries for a copy. */
export function padCopyFields(copy: PadCopy | 'loading' | undefined): { scratchpad?: string; scratchpadVersion?: string } {
  if (!copy || copy === 'loading') return {};
  return { scratchpad: copy.text, ...(copy.version !== undefined ? { scratchpadVersion: copy.version } : {}) };
}

/** The Home refused a copy as out of date: the person checks the pad and sends again. */
export function isScratchpadChangedRefusal(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return text.includes('scratchpad changed');
}

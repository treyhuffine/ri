/**
 * Pure decision logic for chat-input draft persistence, factored out of
 * `chat-input-editor.tsx` so the one subtle invariant — "never delete a
 * saved draft before it's been restored" — is unit-testable without
 * standing up a live Tiptap editor in a DOM environment.
 */

import { appendDraft } from '@/components/executions/composer-send-route';
import { homeDocumentKey } from '@/lib/home/document-scope';
import type { DocumentBinding } from '@/lib/home/document-binding';

export const DRAFT_STORAGE_PREFIX = 'ri:chat-draft:';

export type DraftStorageAction = 'save' | 'remove' | 'skip';

export function draftIdentity(key: string): { base: string; scope: DocumentBinding | null } {
  const scoped = /^([^:]+):([^:]+):(.+)$/.exec(key);
  if (!scoped) return { base: key, scope: null };
  return { base: scoped[3], scope: { homeId: decodeURIComponent(scoped[1]), viewerId: decodeURIComponent(scoped[2]) } };
}

export function scopedDraftKey(key: string, scope: DocumentBinding | null): string {
  if (!scope) return key;
  const identity = draftIdentity(key);
  if (identity.scope) return key;
  const separator = key.indexOf(':');
  return homeDocumentKey(key.slice(0, separator), key.slice(separator + 1), scope);
}

export function encodeChatDraft(key: string, doc: unknown): string {
  const { scope } = draftIdentity(key);
  return JSON.stringify(scope ? { version: 2, author: scope, doc } : doc);
}

/** Put a draft in another chat's box, for when that chat next opens. Best effort, like every draft save. */
export function saveChatDraft(chatId: string, doc: unknown, scope: DocumentBinding | null): void {
  saveDraft(`exec:${chatId}`, doc, scope);
}

/** Put a draft in a box that isn't open yet, by its `draftKey`. */
export function saveDraft(draftKey: string, doc: unknown, scope: DocumentBinding | null): void {
  const key = scopedDraftKey(draftKey, scope);
  try { window.localStorage.setItem(DRAFT_STORAGE_PREFIX + key, encodeChatDraft(key, doc)); }
  catch { /* Storage can be full or switched off. The box still opens. */ }
}

export function hasDraft(draftKey: string, scope: DocumentBinding | null): boolean {
  try { return window.localStorage.getItem(DRAFT_STORAGE_PREFIX + scopedDraftKey(draftKey, scope)) !== null; }
  catch { return false; }
}

/** Whether a change to what the browser stores (`StorageEvent.key`) was to this draft. */
export function isDraftOf(storageKey: string | null, draftKey: string, scope: DocumentBinding | null): boolean {
  return storageKey === DRAFT_STORAGE_PREFIX + scopedDraftKey(draftKey, scope);
}

export function removeDraft(draftKey: string, scope: DocumentBinding | null): void {
  try { window.localStorage.removeItem(DRAFT_STORAGE_PREFIX + scopedDraftKey(draftKey, scope)); }
  catch { /* Nothing was kept there. */ }
}

/** Put what's in one chat's box in another's, for a chat that takes over from an empty one. */
export function copyChatDraft(fromChatId: string, toChatId: string, scope: DocumentBinding | null, personal: boolean): void {
  if (!hasDraft(`exec:${fromChatId}`, scope)) return;
  try {
    const doc = restoreChatDraft(window.localStorage, scopedDraftKey(`exec:${fromChatId}`, scope), scope, personal);
    if (doc) saveChatDraft(toChatId, doc, scope);
  } catch { /* Best effort, like every draft save. */ }
}

type DraftNode = { type?: string; text?: string; content?: DraftNode[] };
/** Change the draft of a box that isn't open. False when that couldn't be saved. */
export function changeChatDraft(draftKey: string, scope: DocumentBinding | null, personal: boolean, change: (doc: DraftNode) => unknown): boolean {
  const key = scopedDraftKey(draftKey, scope);
  try {
    const doc = (restoreChatDraft(window.localStorage, key, scope, personal) ?? { type: 'doc' }) as DraftNode;
    window.localStorage.setItem(DRAFT_STORAGE_PREFIX + key, encodeChatDraft(key, change(doc)));
    return true;
  } catch { return false; }
}

/** Put words at the end of the draft of a box that isn't open. False when they couldn't be saved. */
export function addToChatDraft(draftKey: string, text: string, scope: DocumentBinding | null, personal: boolean): boolean {
  return changeChatDraft(draftKey, scope, personal, (doc) => {
    const blocks = [...doc.content ?? []];
    const last = blocks.at(-1);
    const words: DraftNode = { type: 'text', text };
    if (last?.type !== 'paragraph') blocks.push({ type: 'paragraph', content: [words] });
    else blocks[blocks.length - 1] = { ...last, content: last.content?.length ? [...last.content, { type: 'text', text: ` ${text}` }] : [words] };
    return { ...doc, content: blocks };
  });
}

/**
 * Boxes with a message in them that couldn't be sent, by their `draftKey`. It's
 * there to be sent again by the person, and until then nothing they say next
 * takes it along (`use-spoken-draft.ts`).
 */
const cameBack = new Set<string>();
export const draftCameBack = (draftKey: string | null | undefined): boolean => cameBack.has(draftKey ?? '');
export function markCameBack(draftKey: string | null | undefined, back: boolean): void {
  if (back) cameBack.add(draftKey ?? '');
  else cameBack.delete(draftKey ?? '');
}

/**
 * Put a message that couldn't be sent back in a box, before anything written
 * there since. The box can be closed, or open in this window or another. False
 * when it couldn't be saved.
 */
export function putBackDraft(draftKey: string, doc: unknown, scope: DocumentBinding | null, personal: boolean): boolean {
  if (!changeChatDraft(draftKey, scope, personal, (since) => appendDraft(doc, since))) return false;
  markCameBack(draftKey, true);
  // The browser tells the other windows. A box open in this one hears it the same way.
  window.dispatchEvent(new StorageEvent('storage', { key: DRAFT_STORAGE_PREFIX + scopedDraftKey(draftKey, scope) }));
  return true;
}

/** Check both the storage identity and any saved author before exposing text to an editor. */
export function decodeChatDraft(key: string, raw: string, expected: DocumentBinding | null): unknown | null {
  const { scope } = draftIdentity(key);
  if (expected && (!scope || scope.homeId !== expected.homeId || scope.viewerId !== expected.viewerId)) return null;
  try {
    const value = JSON.parse(raw);
    if (value?.version === 2) {
      if (!scope || value.author?.homeId !== scope.homeId || value.author?.viewerId !== scope.viewerId) return null;
      return value.doc?.type === 'doc' ? value.doc : null;
    }
    // Earlier scoped Team drafts already have their author in the key.
    return value?.type === 'doc' ? value : null;
  } catch { return null; }
}

/** Only a personal Home may adopt a pre-scoping draft. A failed save keeps the original. */
export function restoreChatDraft(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, key: string,
  expected: DocumentBinding | null, personal: boolean): unknown | null {
  const current = storage.getItem(DRAFT_STORAGE_PREFIX + key);
  if (current) return decodeChatDraft(key, current, expected);
  const { base, scope } = draftIdentity(key);
  if (!personal || !scope || scope.viewerId !== 'local') return null;
  const oldKey = DRAFT_STORAGE_PREFIX + base;
  const previous = storage.getItem(oldKey);
  if (!previous) return null;
  const doc = decodeChatDraft(base, previous, null);
  if (!doc) return null;
  const encoded = encodeChatDraft(key, doc);
  try {
    storage.setItem(DRAFT_STORAGE_PREFIX + key, encoded);
    if (storage.getItem(DRAFT_STORAGE_PREFIX + key) === encoded) storage.removeItem(oldKey);
  } catch { /* Keep the old draft until a durable scoped save succeeds. */ }
  return doc;
}

/**
 * Decide what a draft-persisting editor should do with `localStorage`
 * given its current state.
 *
 * The bug this guards against: on mount a freshly-created (empty) editor
 * fires a transient `onUpdate` *before* the restore effect has loaded the
 * draft. Acting on that update would `removeItem` the very draft we're
 * about to read back, so a page reload silently lost the draft. A
 * draft is only `kept` once this editor has loaded it (or confirmed there
 * is none, `null`), so only then is an empty editor a real signal that the
 * user cleared their draft.
 *
 * - not loaded, or nothing changed here → 'skip'
 * - changed + empty                     → 'remove' (user cleared it / message was sent)
 * - otherwise                           → 'save'
 *
 * What's saved leaves out files still on their way up (`draftDoc`): a
 * restored spinner would be stuck, and the words around it still matter.
 *
 * The same chat can be open in another window, or twice in this one, and
 * they all keep its one draft. So an editor only writes what changed in it:
 * `kept` is the draft as it last read or wrote it, and one that still holds
 * that has nothing to add. An empty box used to clear what another window
 * had typed.
 */
export function draftStorageAction(state: {
  draft: string | null;
  kept: string | null | undefined;
}): DraftStorageAction {
  if (state.kept === undefined || state.draft === state.kept) return 'skip';
  return state.draft === null ? 'remove' : 'save';
}

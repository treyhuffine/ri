'use client';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { documentSaves, draftDisposition, draftSettlesIn, type RetainedDraft } from '@/lib/client/document-saves';
import { liveBodies } from '@/lib/client/live-bodies';
import { windowName } from '@/lib/client/window-state';
import type { LiveText } from '@/components/editor/rich-editor';
import { useOptionalHomeContext } from '@/components/home/home-context';
import { documentCredential } from '@/lib/home/document-binding';
import { homeDocumentKey, assertDocumentCredential } from '@/lib/home/document-scope';
import { getAuthToken } from '@/lib/api/client';

function useDocumentKey(kind: string, id: string | null | undefined, author?: { homeId: string; viewerId: string }) {
  const context = useOptionalHomeContext();
  const dataset = typeof document !== 'undefined' ? document.documentElement.dataset : null;
  const scope = author ?? (context ? { homeId: context.home.id, viewerId: context.viewer.id }
    : dataset?.riHome && dataset.riViewer ? { homeId: dataset.riHome, viewerId: dataset.riViewer } : null);
  return id ? homeDocumentKey(kind, id, scope) : null;
}

type LiveKind = 'notes' | 'tasks';
interface StoredEntity { body?: string | null; bodyRevision?: number; sourceTeamId?: string | null }

/** Its name in `liveBodies`. A document kept in a team has its own saver (`shared-body-editor.tsx`). */
function liveKey(kind: 'notes' | 'tasks' | 'areas', id: string | null | undefined, entity: StoredEntity | null | undefined) {
  return kind !== 'areas' && id && typeof entity?.bodyRevision === 'number' && !entity.sourceTeamId ? `${kind}:${id}` : null;
}

/** The document as this window should show it: the newest text it has seen
 * from the Home, whichever window or agent wrote it, under edits typed here
 * that aren't saved yet. Older retained drafts remain untouched until the
 * person explicitly restores them. */
export function usePendingDocument<Entity extends object>(
  kind: 'notes' | 'tasks' | 'areas', id: string | null | undefined,
  entity: Entity | null | undefined,
): Entity | null | undefined {
  const key = useDocumentKey(kind, id);
  const subscribe = useCallback((listener: () => void) => key ? documentSaves.subscribe(key, listener) : () => {}, [key]);
  const snapshot = useCallback(() => key ? documentSaves.pendingPatch(key) : undefined, [key]);
  const patch = useSyncExternalStore(subscribe, snapshot, () => undefined);

  const record = entity as StoredEntity | null | undefined;
  const live = liveKey(kind, id, record);
  const { body, bodyRevision } = record ?? {};
  // Before any effect of the editor below, which says what it opened with.
  useLayoutEffect(() => {
    if (live) liveBodies.observe(live, { body: body ?? '', revision: bodyRevision! });
  }, [live, body, bodyRevision]);
  const subscribeBody = useCallback((listener: () => void) => live ? liveBodies.subscribe(live, listener) : () => {}, [live]);
  const storedBody = useCallback(() => live ? liveBodies.stored(live) : undefined, [live]);
  const stored = useSyncExternalStore(subscribeBody, storedBody, () => undefined);

  return useMemo(() => {
    if (!entity) return entity;
    // Answers can cross on the way: a copy read before the last save never replaces what was saved.
    const newer = stored && stored.revision > (bodyRevision ?? -1) ? { body: stored.body, bodyRevision: stored.revision } : null;
    return newer || patch ? { ...entity, ...newer, ...patch } : entity;
  }, [entity, patch, stored, bodyRevision]);
}

/** Hands the document's editor new text as it arrives, and records what the editor holds. */
export function useLiveText(kind: LiveKind, id: string | null | undefined): LiveText {
  const key = useDocumentKey(kind, id);
  return useMemo(() => {
    const name = `${kind}:${id}`;
    const unsaved = () => (key ? documentSaves.pendingPatch(key) : undefined) as { body?: string | null } | undefined;
    return {
      text: () => {
        const patch = unsaved();
        return patch && 'body' in patch ? patch.body ?? '' : liveBodies.stored(name)?.body;
      },
      took: (text, canonical) => {
        // Typing from another view of this document in this window. It isn't stored yet.
        if ('body' in (unsaved() ?? {})) return;
        liveBodies.took(name, text, canonical);
      },
    };
  }, [kind, id, key]);
}

export function useDocumentAutosave<Input extends { id: string }>(
  kind: 'notes' | 'tasks' | 'areas', id: string | null | undefined,
  entity: object | null | undefined, writer: (input: Input) => Promise<unknown>,
  author?: { homeId: string; viewerId: string },
) {
  const context = useOptionalHomeContext();
  const key = useDocumentKey(kind, id, author);
  const personal = !author && (context?.home.kind === 'personal' || (typeof document !== 'undefined' && document.documentElement.dataset.riAuthority === 'personal'));
  const credential = documentCredential(getAuthToken());
  // An empty text is stored the way this document writes one.
  const empty = kind === 'tasks' ? null : '';
  const current = useRef(entity);
  useEffect(() => { current.current = entity; }, [entity]);
  const restored = useRef<{ key: string; draft: RetainedDraft }[]>([]);
  const save = useCallback((patch: Omit<Input, 'id'>) => {
    if (!key || !id) return;
    const now = (current.current ?? {}) as Record<string, unknown>;
    try {
      // A draft says what it was typed on, which the record this window last read may be ahead of.
      documentSaves.schedule(key, patch, { ...now, body: liveBodies.held(`${kind}:${id}`) ?? now.body }, async delta => {
        assertDocumentCredential(credential, documentCredential(getAuthToken()));
        const old = restored.current.filter(each => each.key === key);
        const { body } = delta as { body?: string | null };
        const result = kind === 'areas' || body === undefined
          ? await writer({ id, ...delta } as Input)
          : await liveBodies.save(`${kind}:${id}`, body ?? '', (text, expectedBodyRevision) =>
              // Merging can leave nothing.
              writer({ id, ...delta, body: text || empty, ...(expectedBodyRevision === undefined ? {} : { expectedBodyRevision }) } as unknown as Input) as Promise<unknown>);
        // Only an acknowledged restore retires the old copy it came from.
        restored.current = restored.current.filter(each => !old.includes(each));
        for (const { draft } of old) try { documentSaves.retire(draft); } catch { /* Retain it for explicit recovery. */ }
        return result;
      });
    } catch {
      toast.error('Could not retain your draft. Keep this window open until changes are saved.');
      void documentSaves.flush(key).catch(() => {});
    }
  }, [id, key, kind, writer, credential, empty]);

  const loaded = !!entity;
  const saveNow = useRef(save);
  useEffect(() => { saveNow.current = save; }, [save]);
  useEffect(() => {
    if (!key || !loaded) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const asked = new Map<string, string | number>();
    let closed = false;
    const restore = (found: RetainedDraft) => {
      // Its question can be answered while it's on its way out.
      if (closed) return;
      if (!documentSaves.keeps(found)) { toast.info('This draft was already restored or discarded in another window.'); return; }
      const patch = { ...found.draft.patch };
      // Clearing the text is a change to it like any other.
      if ('body' in patch) {
        // What it changed goes into the text as it is now. Someone else may have written since.
        const name = `${kind}:${id}`;
        const saved = current.current as StoredEntity | null | undefined;
        const typing = documentSaves.pendingPatch(key);
        const now = typing && 'body' in typing ? typing.body : liveBodies.stored(name)?.body ?? saved?.body;
        patch.body = liveBodies.rebase(name, String(found.draft.base.body ?? ''), String(patch.body ?? ''), String(now ?? '')) || empty;
      }
      restored.current.push({ key, draft: found });
      saveNow.current(patch as Omit<Input, 'id'>);
    };
    const offer = () => {
      try {
        // Keep old personal drafts recoverable by an explicit restore. A team
        // never reads an unscoped draft, whose original audience is unknown.
        const found = [key, ...(personal && key !== `${kind}:${id}` ? [`${kind}:${id}`] : [])].flatMap(name => documentSaves.left(name));
        // Another window may be typing in this very document. Its save clears
        // the draft in a moment, and only one nobody finishes is worth offering.
        const waits = found.map(({ draft }) => draftSettlesIn(draft, windowName())).filter(wait => wait > 0);
        if (waits.length) timer = setTimeout(offer, Math.min(...waits));
        for (const each of found) {
          if (asked.has(each.name) || draftSettlesIn(each.draft, windowName()) > 0) continue;
          const action = draftDisposition(each.draft, (current.current ?? {}) as Record<string, unknown>);
          if (action === 'saved') { documentSaves.retire(each); continue; }
          // Matching the old base does not prove the draft is still current. The
          // server may have been edited back to that value, or an acknowledged
          // draft may have survived a denied storage cleanup. Recover explicitly.
          asked.set(each.name, toast.warning(action === 'conflict'
            ? 'A retained draft differs from the saved document.'
            : 'A retained draft is available for this document.', {
            duration: Infinity,
            action: { label: 'Restore draft', onClick: () => restore(each) },
            cancel: { label: 'Discard draft', onClick: () => {
              try { documentSaves.retire(each); }
              catch { toast.error('Could not discard the retained draft. It was left in storage.'); }
            } },
          }));
        }
      } catch {
        toast.error('Could not read the retained draft. It was left in storage.');
      }
    };
    offer();
    // Answered in another window, so there's nothing left to ask here.
    const answered = (event: StorageEvent) => {
      if (event.key && event.newValue === null && asked.has(event.key)) toast.dismiss(asked.get(event.key));
    };
    window.addEventListener('storage', answered);
    // The question is about this document, so it goes when the document does, and comes back with it.
    return () => {
      closed = true;
      clearTimeout(timer);
      window.removeEventListener('storage', answered);
      for (const question of asked.values()) toast.dismiss(question);
    };
  }, [key, loaded, personal, kind, id, empty]);

  useEffect(() => () => { if (key) void documentSaves.flush(key).catch(() => {}); }, [key]);
  return save;
}

'use client';

import { useSyncExternalStore } from 'react';
import type { DocumentRef } from '@/types/dashboard';
import { readWindowOpen, writeWindowOpen } from './window-state';

/**
 * The tabs of the Notes & tasks page (docs/multi-window.md). Each window has
 * its own, in the order they show, and they come back after a restart. Which
 * one is showing is the address (`documentsView`), so Back and Forward move
 * between them. `last` is the one to come back to from somewhere else in Ri.
 */
export interface DocumentTabs { tabs: readonly DocumentRef[]; last: DocumentRef | null }

export const DOCUMENT_TABS_KEY = 'ri.documents.tabs';
const NONE: DocumentTabs = { tabs: [], last: null };

export const documentKey = (doc: DocumentRef) => `${doc.type}:${doc.id}`;
const same = (a: DocumentRef | null | undefined, b: DocumentRef | null | undefined) => !!a && !!b && a.type === b.type && a.id === b.id;

function parse(raw: string | null): DocumentTabs {
  if (!raw) return NONE;
  try {
    const { tabs, last } = JSON.parse(raw) as { tabs?: string[]; last?: string | null };
    const docs = (Array.isArray(tabs) ? tabs : []).flatMap((key) => {
      const [, type, id] = /^(note|task):(.+)$/.exec(String(key)) ?? [];
      return type ? [{ type: type as DocumentRef['type'], id }] : [];
    });
    return { tabs: docs, last: docs.find((doc) => documentKey(doc) === last) ?? docs.at(-1) ?? null };
  } catch { return NONE; }
}

// One snapshot per stored text, so React sees a change only when there is one.
let snapshot: { raw: string | null; value: DocumentTabs } = { raw: null, value: NONE };
export function documentTabs(): DocumentTabs {
  const raw = readWindowOpen(DOCUMENT_TABS_KEY);
  if (raw !== snapshot.raw) snapshot = { raw, value: parse(raw) };
  return snapshot.value;
}

const listeners = new Set<() => void>();
function write(next: DocumentTabs): void {
  writeWindowOpen(DOCUMENT_TABS_KEY, JSON.stringify({ tabs: next.tabs.map(documentKey), last: next.last ? documentKey(next.last) : null }));
  for (const listener of listeners) listener();
}

/** The document is showing: it has a tab, a new one at the end if it had none. */
export function showDocumentTab(doc: DocumentRef): void {
  const { tabs, last } = documentTabs();
  const open = tabs.some((tab) => same(tab, doc));
  if (open && same(last, doc)) return;
  write({ tabs: open ? tabs : [...tabs, doc], last: doc });
}

/** Close a tab. Returns the one to show in its place if it was showing: the next one, or the one before the end. */
export function closeDocumentTab(doc: DocumentRef): DocumentRef | null {
  const { tabs, last } = documentTabs();
  const at = tabs.findIndex((tab) => same(tab, doc));
  if (at < 0) return last;
  const left = tabs.filter((_, index) => index !== at);
  const next = left[at] ?? left.at(-1) ?? null;
  write({ tabs: left, last: same(last, doc) ? next : last });
  return next;
}

export function closeOtherDocumentTabs(doc: DocumentRef): void {
  write({ tabs: documentTabs().tabs.filter((tab) => same(tab, doc)), last: doc });
}

/** Put a tab where another one is, as dropping it there does. */
export function moveDocumentTab(from: string, to: string): void {
  const { tabs, last } = documentTabs();
  const moved = tabs.find((tab) => documentKey(tab) === from);
  const target = tabs.findIndex((tab) => documentKey(tab) === to);
  if (!moved || target < 0) return;
  const rest = tabs.filter((tab) => tab !== moved);
  write({ tabs: [...rest.slice(0, target), moved, ...rest.slice(target)], last });
}

export function useDocumentTabs(): DocumentTabs {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, documentTabs, () => NONE);
}

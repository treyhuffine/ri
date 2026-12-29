'use client';

import { useSyncExternalStore } from 'react';
import type { ArchiveOrder } from '@/lib/sessions/archive-picks';

/**
 * The Archive chats window (docs/rail.md, "Archiving many chats"): whether
 * it's open, on which agent, and what's selected in it. Module-level like the
 * chat search store, since it opens from the rail's list header, an agent's
 * menu and ⌘K.
 *
 * Closing the window lets the selection go, so nobody comes back later and
 * archives chats they forgot they had selected. Opening a chat from it keeps
 * the selection, since that's a look before coming back. The window then drops
 * chats that have gone or started working again.
 */
interface ArchiveChatsState {
  open: boolean;
  /** Only this agent's chats, when it was opened from the agent. */
  agentId: string | null;
  selected: ReadonlySet<string>;
  order: ArchiveOrder;
}

const CLOSED: ArchiveChatsState = { open: false, agentId: null, selected: new Set(), order: 'agent' };
let state = CLOSED;
const listeners = new Set<() => void>();

function update(next: Partial<ArchiveChatsState>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

export function openArchiveChats({ agentId = null }: { agentId?: string | null } = {}): void {
  update({ open: true, agentId });
}

export function closeArchiveChats({ keepSelection = false }: { keepSelection?: boolean } = {}): void {
  update({ open: false, ...(keepSelection ? {} : { selected: new Set<string>() }) });
}

export function setArchiveAgent(agentId: string | null): void {
  update({ agentId });
}

export function setArchiveOrder(order: ArchiveOrder): void {
  update({ order });
}

/** Select or deselect many at once. */
export function selectForArchive(ids: readonly string[], on: boolean): void {
  const selected = new Set(state.selected);
  for (const id of ids) {
    if (on) selected.add(id);
    else selected.delete(id);
  }
  update({ selected });
}

/** Keep only the selected chats `keep` still wants. */
export function pruneArchiveSelection(keep: (id: string) => boolean): void {
  const selected = new Set([...state.selected].filter(keep));
  if (selected.size !== state.selected.size) update({ selected });
}

export function clearArchiveSelection(): void {
  if (state.selected.size > 0) update({ selected: new Set() });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useArchiveChats(): ArchiveChatsState {
  return useSyncExternalStore(subscribe, () => state, () => CLOSED);
}

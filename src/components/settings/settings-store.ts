'use client';

import { useSyncExternalStore } from 'react';
import { DEFAULT_SECTION, type SectionId } from './settings-sections';

/**
 * Imperative open/close store for the unified settings modal.
 *
 * Module-level so any surface — a deep preview-pane CTA, the mobile "More"
 * menu, the command palette, the top-HUD gear — can open the modal (optionally
 * on a specific section) without threading a handle through the React tree.
 * Mirrors the pattern the old `openBeamdSheet()` / `openRemotePreviewSettings()`
 * helpers used, but unified behind one store. `<SettingsModal/>` is mounted once
 * and subscribes via `useSettingsStore()`.
 */
interface SettingsState {
  open: boolean;
  section: SectionId;
  /**
   * True when the modal was opened generically (the gear / palette / mobile),
   * as opposed to a CTA targeting a specific section. The modal consumes this
   * to land on "Get started" while setup is incomplete; an explicit section
   * (budget pill, preview CTA, deep link) leaves it false so the target wins.
   */
  autoLand: boolean;
  /**
   * Where within the section to land, like the Skills tab of Plugins for a
   * link that's about a skill. Reset whenever the section changes.
   */
  anchor: string | null;
  /** Repeated requests for the same destination still navigate and focus it. */
  requestId: number;
}

let state: SettingsState = { open: false, section: DEFAULT_SECTION, autoLand: false, anchor: null, requestId: 0 };
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Names the open section in the address, so Settings can be linked to and survives a refresh, or nothing. */
export function settingsInAddress(shown: Pick<SettingsState, 'section' | 'anchor'> | null): void {
  if (typeof location === 'undefined') return;
  const params = new URLSearchParams(location.search);
  if (shown) params.set('settings', shown.section);
  else params.delete('settings');
  if (shown?.section === 'plugins' && shown.anchor) params.set('plugin', shown.anchor);
  else params.delete('plugin');
  const qs = params.toString();
  history.replaceState(history.state, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
}

/** Open settings. With a section → land there. Without → let the modal choose. */
export function openSettings(section?: SectionId, opts: { anchor?: string } = {}): void {
  state = section
    ? { open: true, section, autoLand: false, anchor: opts.anchor ?? null, requestId: state.requestId + 1 }
    : { ...state, open: true, autoLand: true, anchor: null, requestId: state.requestId + 1 };
  emit();
}

export function closeSettings(): void {
  if (!state.open) return;
  // Now, not once the modal has closed: what goes somewhere in the same click carries the address along.
  settingsInAddress(null);
  state = { ...state, open: false, autoLand: false, anchor: null };
  emit();
}

/** A pane's local navigation updates its deep link without issuing another open request. */
export function setSettingsAnchor(anchor: string): void {
  if (!state.open || state.section !== 'plugins' || state.anchor === anchor) return;
  state = { ...state, anchor };
  emit();
}

export function setSettingsSection(section: SectionId): void {
  if (state.open && state.section === section && !state.autoLand) return;
  state = { ...state, section, autoLand: false, anchor: null };
  emit();
}

/** Clear the auto-land intent once the modal has resolved its landing section. */
export function consumeAutoLand(): void {
  if (!state.autoLand) return;
  state = { ...state, autoLand: false };
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): SettingsState {
  return state;
}

export function useSettingsStore(): SettingsState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

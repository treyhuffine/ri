'use client';

import { useSyncExternalStore } from 'react';
import type { LinkPairing } from '@/hooks/use-pairing-link';
import type { HarnessId } from '@/lib/harness/registry';

/** The card's lines, top to bottom. */
export const SETUP_ROWS = ['harness', 'projects', 'you', 'phone', 'voice', 'apps', 'identity'] as const;
export type SetupRowId = (typeof SETUP_ROWS)[number];

export interface ImportingProject {
  folder: string;
  name: string;
}

export interface SetupState {
  /** The line that's opened up. One at a time. */
  open: SetupRowId | null;
  /** The folders they ticked. Null until they touch one: the active ones (`project-selection.ts`). */
  projects: string[] | null;
  /** What's in the name field. Null until they type: their saved name, or what the computer calls them. */
  name: string | null;
  /** Put away with "Look around first", for this visit. */
  aside: boolean;
  /** The chat Start was pressed in. While it's empty it shows what's being set up. */
  startedIn: string | null;
  /** Opened again from there with Change. */
  reopened: boolean;
  /**
   * The projects coming in, so a page that's reloaded meanwhile still knows
   * (`import-runner.ts`). Empty while they're still being looked for.
   */
  importing: ImportingProject[] | null;

  // The rest is only for as long as the page is open.
  /** Start was pressed before there was an AI tool to run on. It goes ahead when there is. */
  starting: boolean;
  /** The AI tool is being saved, and the empty chat moved onto it. */
  savingHarness: boolean;
  /** Why the AI tool couldn't be set up, until it is. */
  harnessProblem: { harness: HarnessId; error: string } | null;
  /** Typing in the name field, so a chat that's replaced meanwhile gives the cursor back. */
  naming: boolean;
  /** The latest link made for a phone. It signs one in, so it's never stored. */
  pairing: LinkPairing | null;
  /** The phone the last link signed in, and whether that was the app on its home screen. */
  phoneIn: { id: string; app: boolean } | null;
}

const KEPT = ['open', 'projects', 'name', 'aside', 'startedIn', 'reopened', 'importing'] as const satisfies readonly (keyof SetupState)[];
const STORAGE_KEY = 'ri:setup-card';

const INITIAL: SetupState = {
  open: null, projects: null, name: null, aside: false, startedIn: null, reopened: false, importing: null,
  starting: false, savingHarness: false, harnessProblem: null, naming: false, pairing: null, phoneIn: null,
};

/**
 * What's going on in the first-run setup card (docs/main-chat-onboarding.md).
 * It lives outside the component because the card is redrawn from nothing
 * when saving the AI tool replaces the empty chat it's in. What a person
 * chose also survives a reload, such as coming back from a sign-in page.
 * Nothing here is an answer: those are saved as the settings they are.
 */
let state: SetupState | null = null;
const listeners = new Set<() => void>();

function read(): SetupState {
  if (state) return state;
  let kept: Partial<SetupState> = {};
  try {
    kept = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<SetupState>;
  } catch { /* Nothing kept, or storage is off. */ }
  state = { ...INITIAL, ...Object.fromEntries(KEPT.filter((key) => kept[key] !== undefined).map((key) => [key, kept[key]])) };
  return state;
}

export function getSetup(): SetupState {
  return typeof window === 'undefined' ? INITIAL : read();
}

export function setSetup(patch: Partial<SetupState>): void {
  state = { ...read(), ...patch };
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(KEPT.map((key) => [key, state![key]]))));
  } catch { /* It still works until the page closes. */ }
  for (const listener of listeners) listener();
}

export function useSetup(): SetupState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSetup,
    () => INITIAL,
  );
}

/** For tests: as a page that was just opened, with or without what the last one kept. */
export function resetSetup({ keep = false }: { keep?: boolean } = {}): void {
  state = null;
  if (!keep) window.sessionStorage.removeItem(STORAGE_KEY);
}

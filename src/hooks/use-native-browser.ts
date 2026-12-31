'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiErrorText } from '@/lib/api/client';
import type { ItemDetails, PageItems } from '@/lib/browser/page-items';
import type { BrowserViewCommand, BrowserViewState } from '@/lib/browser/viewer-contract';
import type { DesktopBrowserAction, DesktopBrowserAsk, DesktopBrowserState } from '@/lib/client/desktop-browser';
import { browserTRPCClient } from '@/lib/trpc/client';
import type { BrowserHandle } from './use-browser-view';
import { useClientLocation } from './use-client-location';
import { useSignInSharing } from './use-sign-in-sharing';

/** The person's own browser, made of real pages in the desktop app's window. Not a profile on the Home. */
export const HERE = '@here';
/** Another of their profiles there, by the id it has on the Home. */
export const hereOn = (profile: string) => `${HERE}:${profile}`;
/** Which of theirs a view is on there. Null is their own, and undefined is one on the Home. */
export const profileHere = (key: string): string | null | undefined => (key === HERE ? null : key.startsWith(`${HERE}:`) ? key.slice(HERE.length + 1) : undefined);

/** Only the desktop app has one, and only from the version that can. */
export const hasNativeBrowser = () => typeof window !== 'undefined' && !!window.riDesktop?.browser;
/** An older one only has their own. The others are watched from the Home, as on the web. */
export const hasNativeProfiles = () => typeof window !== 'undefined' && !!window.riDesktop?.browser?.profiles;

export interface NativeBrowserHandle extends BrowserHandle {
  failure: DesktopBrowserState['failure'];
  ask: DesktopBrowserAsk | null;
  zoom: number;
  /** What the site in front may use on this computer. */
  allowed: string[];
  act: (action: DesktopBrowserAction) => Promise<unknown>;
}

export function useNativeBrowser({ profile, onAddress, onError }: { profile: string | null; onAddress: () => void; onError: (message: string) => void }): NativeBrowserHandle {
  const [state, setState] = useState<DesktopBrowserState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const latest = useRef({ onAddress, onError });
  useEffect(() => { latest.current = { onAddress, onError }; });

  const act = useCallback(async (action: DesktopBrowserAction) => {
    const answer = await window.riDesktop!.browser!.act(action, profile);
    const wrong = answer && typeof answer === 'object' && 'error' in answer ? String(answer.error) : null;
    if (wrong) latest.current.onError(wrong);
    return wrong ? null : answer;
  }, [profile]);
  const open = useCallback(() => {
    void act({ type: 'open' }).then(state => { if (state) setState(state as DesktopBrowserState); setError(null); }, cause => setError(apiErrorText(cause)));
  }, [act]);
  useEffect(() => {
    const stop = window.riDesktop!.browser!.onEvent(event => {
      if ((event.profile ?? null) !== profile) return;
      if (event.type === 'state') setState(event.state);
      else if (event.type === 'address') latest.current.onAddress();
      else if (event.type === 'deleted') setDeleted(true);
    });
    open();
    return stop;
  }, [open, profile]);

  const run = useCallback(async (command: BrowserViewCommand) => {
    try {
      // Where they've been is the same list on every device, so the Home keeps it.
      if (command.kind === 'clear-history') { const done = await act({ type: 'run', command }); await browserTRPCClient.browserView.clearHistory.mutate(profile ? { profile } : {}); return done === true; }
      return await act({ type: 'run', command }) === true;
    } catch (cause) { latest.current.onError(apiErrorText(cause)); return false; }
  }, [act, profile]);
  const mute = useCallback((muted: boolean) => { void act({ type: 'mute', muted }); }, [act]);
  const items = useCallback(() => act({ type: 'items' }) as Promise<PageItems | null>, [act]);
  const describe = useCallback((index: number) => act({ type: 'describe', index }) as Promise<ItemDetails | null>, [act]);
  // Agents have them when the Home is on this computer, or shares them with the one that is.
  const { state: sharing } = useSignInSharing();
  const sharesSignIns = (useClientLocation().kind === 'host' || sharing === 'on') && profile === null;

  return useMemo(() => {
    const view: BrowserViewState | null = state && {
      profile: profile ? hereOn(profile) : HERE, name: profile ? '' : 'Your browser', signedInAs: null, sharesSignIns, tabs: state.tabs, activeTabId: state.activeTabId, canGoBack: state.canGoBack, canGoForward: state.canGoForward,
      loading: state.loading, page: state.page, downloads: state.downloads, playing: state.playing, dialog: null, signIn: null, passkey: state.passkey ?? false, chooser: null,
      control: { state: 'free', name: null, reason: null, requestId: null, waiting: false },
    };
    return { connection: deleted ? 'closed' : state ? 'live' : 'connecting', state: view, error, run, items, describe, muted: state?.muted ?? false, mute, open, failure: state?.failure ?? null, ask: state?.ask ?? null, zoom: state?.zoom ?? 1, allowed: state?.allowed ?? [], act };
  }, [state, profile, sharesSignIns, error, deleted, run, items, describe, mute, open, act]);
}

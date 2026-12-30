'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import type { ImportAnswer, ImportSource } from '@/lib/browser/import/sources';
import type { DesktopBrowserAction } from '@/lib/client/desktop-browser';
import { trpc, trpcClient } from '@/lib/trpc/client';
import { profileHere } from './use-native-browser';

/** The desktop app's own browser takes them from this computer. Every other one is on the Home, and takes them from there. */
async function here<T>(action: DesktopBrowserAction, profile: string | null = null): Promise<T> {
  const answer = await window.riDesktop!.browser!.act(action, profile);
  if (answer && typeof answer === 'object' && 'error' in answer) throw new Error(String(answer.error));
  return answer as T;
}

/** An older desktop app can't. */
export const canImportInto = (browser: string): boolean => profileHere(browser) === undefined || !!window.riDesktop?.browser?.imports;

/** The other browsers on the computer that this one is on. */
export function useImportSources(browser: string | null, { enabled = true } = {}) {
  const isHere = !!browser && profileHere(browser) !== undefined;
  const onHome = trpc.browserView.importSources.queryOptions();
  return useQuery<ImportSource[]>({
    queryKey: isHere ? ['browser-import-sources'] : onHome.queryKey,
    queryFn: () => (isHere ? here<ImportSource[]>({ type: 'import-sources' }) : trpcClient.browserView.importSources.query()),
    enabled: enabled && !!browser && canImportInto(browser), staleTime: 0,
  });
}

export function useImportSignIns(browser: string | null) {
  return useMutation({
    mutationFn: ({ source, site }: { source: ImportSource; site?: string }): Promise<ImportAnswer> => {
      const profile = profileHere(browser!);
      if (profile === undefined) return trpcClient.browserView.importSignIns.mutate({ profile: browser!, source: source.id, site });
      return here({ type: 'import', source: source.id, site }, profile);
    },
  });
}

/** So nothing comes in after they cancelled. */
export function stopImport(browser: string): void {
  const profile = profileHere(browser);
  void (profile === undefined ? trpcClient.browserView.stopImport.mutate({ profile: browser }) : here({ type: 'import-stop' }, profile)).catch(() => {});
}

/** Where macOS lets an app read what others keep. Only the desktop app can take them there. */
export const openDiskAccess = (browser: string): (() => void) | null => (profileHere(browser) === undefined ? null : () => { void here({ type: 'disk-access' }); });

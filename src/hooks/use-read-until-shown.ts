import { useEffect, useRef } from 'react';

/**
 * Loads the page before, for as long as the page loaded last shows nothing.
 * A chat's background work and a harness's own records can fill whole pages
 * that draw no rows. Left at one of those, the chat opens blank, or loading
 * earlier messages seems to do nothing. Asks once per page, so one that fails
 * to load waits for the person instead of looping.
 */
export function useReadUntilShown({ blank, hasOlder, isLoadingOlder, loadOlder, oldestEventId }: {
  /** The page loaded last shows nothing. */
  blank: boolean;
  hasOlder: boolean;
  isLoadingOlder: boolean;
  loadOlder: () => unknown;
  /** The first loaded event, null until the chat has loaded. */
  oldestEventId: string | null;
}): void {
  const askedFrom = useRef<string | null>(null);
  useEffect(() => {
    if (!blank || !hasOlder || isLoadingOlder || !oldestEventId || askedFrom.current === oldestEventId) return;
    askedFrom.current = oldestEventId;
    void loadOlder();
  }, [blank, hasOlder, isLoadingOlder, loadOlder, oldestEventId]);
}

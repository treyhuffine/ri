'use client';

import { useEffect, useState } from 'react';
import type { BrowserPeek } from '@/lib/browser/viewer-contract';
import { browserTRPCClient } from '@/lib/trpc/client';

const RETRY_MS = 5_000;

/** The page a chat's agent is on, as it goes. Pass no chat while nobody can see it. */
export function useBrowserPeek(chat: string | null): BrowserPeek | null {
  const [peek, setPeek] = useState<BrowserPeek | null>(null);
  useEffect(() => {
    if (!chat) return;
    let subscription: { unsubscribe: () => void } | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(retry);
      subscription?.unsubscribe();
      subscription = null;
    };
    const start = () => {
      stop();
      if (document.visibilityState === 'hidden') return;
      const again = () => { stop(); setPeek(null); retry = setTimeout(start, RETRY_MS); };
      subscription = browserTRPCClient.browserView.peek.subscribe({ chat }, { onData: setPeek, onError: again, onComplete: again });
    };
    start();
    document.addEventListener('visibilitychange', start);
    return () => {
      document.removeEventListener('visibilitychange', start);
      stop();
      setPeek(null);
    };
  }, [chat]);
  return peek;
}

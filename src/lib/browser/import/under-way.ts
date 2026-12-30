/**
 * Imports that are still going, one for each browser they go into. It can wait
 * minutes for the person to answer macOS, so cancelling one, or starting again,
 * stops it there and nothing comes in later.
 */
export function createImports() {
  const going = new Map<string, AbortController>();
  const stop = (browser: string) => { going.get(browser)?.abort(); };
  return {
    stop,
    async run<T>(browser: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
      stop(browser);
      const mine = new AbortController();
      going.set(browser, mine);
      try { return await work(mine.signal); }
      finally { if (going.get(browser) === mine) going.delete(browser); }
    },
  };
}

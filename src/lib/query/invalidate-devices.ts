import type { QueryClient } from '@tanstack/react-query';

/**
 * Read again everything that says whether a computer can take work: the
 * devices list, and each agent's Run on choices and folders, which carry the
 * same answer per computer. Only what's on screen refetches. One place, so a
 * computer never shows offline in one list and ready in another.
 */
export function invalidateDevices(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ['devices'] });
  void queryClient.invalidateQueries({
    predicate: ({ queryKey }) => queryKey[0] === 'workspaces' && (queryKey[2] === 'run-on' || queryKey[2] === 'folders'),
  });
}

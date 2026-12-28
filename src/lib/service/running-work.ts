/**
 * What an update or a restart would cut off (docs/always-on-spec.md 7.2). The
 * controller asks the server for these numbers, and the update card asks for
 * them in the page, so both name the same work the same way. An idle agent isn't
 * work: it resumes when its chat continues.
 */
export interface RunningWork { executions: number; background: number; permissions: number; terminals: number }

export const countOf = (total: number, one: string) => total ? `${total} ${one}${total === 1 ? '' : 's'}` : '';

export function describeWork(work: RunningWork): string[] {
  return [countOf(work.executions, 'chat'), countOf(work.background, 'background task'),
    countOf(work.permissions, 'pending permission'), countOf(work.terminals, 'busy terminal')].filter(Boolean);
}

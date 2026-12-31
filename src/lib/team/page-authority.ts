import { connection } from 'next/server';
import { showsTeam } from '@/lib/home/authority';

/**
 * Whether the page being rendered belongs to a team space. Read per request,
 * never from a build-time snapshot: one build serves personal homes and teams
 * (docs/homes-spec.md §9.1).
 */
export async function isTeamPage(): Promise<boolean> {
  await connection();
  return showsTeam();
}

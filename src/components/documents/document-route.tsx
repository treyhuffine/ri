import { Dashboard } from '@/components/dashboard/dashboard';
import { EntityPageBoundary } from '@/components/home/entity-page-boundary';
import { HomeBoundary } from '@/components/home/home-context';
import { isTeamPage } from '@/lib/team/page-authority';

/** `/note/<id>` and `/task/<id>`. A team opens its own over its Home. */
export async function DocumentRoute({ kind, id }: { kind: 'note' | 'task'; id: string }) {
  if (!(await isTeamPage())) return <Dashboard />;
  return <HomeBoundary><EntityPageBoundary kind={kind} id={decodeURIComponent(id)}>{null}</EntityPageBoundary></HomeBoundary>;
}

import { Dashboard } from '@/components/dashboard/dashboard';
import { isTeamPage } from '@/lib/team/page-authority';
import { TeamDocument } from './team-document';

/** `/note/<id>` and `/task/<id>`. A team opens its own over its Home. */
export async function DocumentRoute({ kind, id }: { kind: 'note' | 'task'; id: string }) {
  return (await isTeamPage()) ? <TeamDocument kind={kind} id={id} /> : <Dashboard />;
}

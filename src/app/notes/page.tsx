import { redirect } from 'next/navigation';
import { Dashboard } from '@/components/dashboard/dashboard';
import { isTeamPage } from '@/lib/team/page-authority';

/** The Notes & tasks page with nothing open (docs/multi-window.md). A team's notes are a pane of its Home. */
export default async function NotesPage() {
  if (await isTeamPage()) redirect('/?view=notes');
  return <Dashboard />;
}

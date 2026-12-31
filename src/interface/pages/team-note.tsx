import { TeamDocument } from '@/components/documents/team-document';
import { useParams } from '@/lib/navigation';

export default function TeamNotePage() {
  return <TeamDocument kind="note" id={useParams<{ id: string }>().id} />;
}

import { TeamDocument } from '@/components/documents/team-document';
import { useParams } from '@/lib/navigation';

export default function TeamTaskPage() {
  return <TeamDocument kind="task" id={useParams<{ id: string }>().id} />;
}

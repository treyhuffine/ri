import { DocumentRoute } from '@/components/documents/document-route';

/** A task's own address: a tab on the Notes & tasks page, or the whole screen on a phone. */
export default async function TaskPage({ params }: { params: Promise<{ id: string }> }) {
  return <DocumentRoute kind="task" id={(await params).id} />;
}

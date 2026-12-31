import { DocumentRoute } from '@/components/documents/document-route';

/** A note's own address: a tab on the Notes & tasks page, or the whole screen on a phone. */
export default async function NotePage({ params }: { params: Promise<{ id: string }> }) {
  return <DocumentRoute kind="note" id={(await params).id} />;
}

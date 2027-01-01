import { Suspense } from 'react';
import { HomeLink as Link } from '@/components/home/home-link';
import { useSearchParams } from '@/lib/navigation';
import { ArrowLeft } from 'lucide-react';
import { ResultList } from '@/components/results/result-list';
import { ResultsLayout } from '@/components/results/results-layout';

function SavedResultsPage() {
  const params = useSearchParams();
  const taskId = params.get('taskId') || undefined;
  const executionId = params.get('executionId') || undefined;
  const scope = taskId ? 'task' : executionId ? 'execution' : 'all';
  return <main className="min-h-dvh bg-background text-foreground">
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-6 sm:px-6">
      <Link href="/" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft size={13} />Return to Ri</Link>
      <div className="space-y-1"><h1 className="text-xl font-semibold">Results</h1>{scope !== 'all' && <p className="text-sm text-muted-foreground">From this {scope === 'task' ? 'task' : 'chat'}. <Link href="/results" className="text-primary hover:underline">All results</Link></p>}</div>
      <ResultList key={`${taskId ?? ''}:${executionId ?? ''}`} taskId={taskId} executionId={executionId} />
    </div>
  </main>;
}

export default function ResultsPage() {
  return <ResultsLayout><Suspense fallback={<main className="p-6 text-sm text-muted-foreground">Loading results</main>}><SavedResultsPage /></Suspense></ResultsLayout>;
}

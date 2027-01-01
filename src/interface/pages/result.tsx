import { HomeLink as Link } from '@/components/home/home-link';
import { useParams } from '@/lib/navigation';
import { ArrowLeft } from 'lucide-react';
import { ResultRenderer } from '@/components/chat-ui/handoffs/result-renderer';
import { ResultsLayout } from '@/components/results/results-layout';

export default function ResultPage() {
  const { id } = useParams<{ id: string }>();
  return <ResultsLayout>
    <main className="min-h-dvh bg-background text-foreground">
      <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6">
        <div className="mb-6 flex items-center gap-4"><Link href="/" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft size={13} />Return to Ri</Link><Link href="/results" className="text-xs text-muted-foreground hover:text-foreground">All results</Link></div>
        <ResultRenderer resultId={id} exact />
      </div>
    </main>
  </ResultsLayout>;
}

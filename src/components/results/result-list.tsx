'use client';

import { useDeferredValue, useState } from 'react';
import { FileCheck2, Loader2, Search } from 'lucide-react';
import { Button } from '@/components/system/button';
import { Field } from '@/components/system/field';
import { Tip } from '@/components/ui/tip';
import { useInfiniteResults } from '@/hooks/use-results';
import { apiErrorText } from '@/lib/api/client';
import type { WorkResultRecord } from '@/db/types';
import { cn } from '@/lib/utils';
import { formatAgo } from '@/lib/utils/relative-time';
import { ResultLink } from './result-link';
import { resultListTitle, uniqueResultPages } from './result-list-presentation';

/**
 * Saved handoffs, newest first: a title and when, one click to read it.
 * Filter by words, and Earlier versions brings back the ones a newer
 * handoff replaced.
 */
export function ResultList({ taskId, executionId, initialHistory = false, empty }: {
  taskId?: string;
  executionId?: string;
  initialHistory?: boolean;
  /** Said when there are none at all. */
  empty?: string;
}) {
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search.trim());
  const [history, setHistory] = useState(initialHistory);
  const results = useInfiniteResults({ taskId, executionId, query: query || undefined, includeSuperseded: history });
  const rows = uniqueResultPages(results.data?.pages ?? []);
  const replaced = new Set(rows.map((row) => row.supersedesId));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Field
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Filter results"
          aria-label="Filter results"
          leading={<Search aria-hidden />}
          className="min-w-0 flex-1 basis-40"
        />
        <Button aria-pressed={history} onClick={() => setHistory(!history)} variant="ghost" size="sm">Earlier versions</Button>
      </div>
      {results.isPending && <p role="status" className="flex items-center gap-2 px-2.5 py-3 text-xs text-muted-foreground"><Loader2 size={14} className="animate-spin" />Loading results</p>}
      {results.error && (
        <div role="alert" className="space-y-2 px-2.5 py-3 text-xs text-destructive">
          <p>{apiErrorText(results.error)}</p>
          <Button onClick={() => void results.refetch()} variant="secondary" size="sm">Try again</Button>
        </div>
      )}
      {!results.isPending && !results.error && !rows.length && (
        <div className="flex flex-col items-center gap-2 px-6 py-12 text-center text-sm text-muted-foreground">
          <FileCheck2 size={28} aria-hidden className="mb-1 opacity-60" />
          <p className="font-medium text-foreground">{query ? 'No matching results' : 'No results yet'}</p>
          <p className="max-w-xs text-xs leading-relaxed">{query ? 'Try other words.' : empty ?? 'Work an agent finishes for you to check shows here.'}</p>
        </div>
      )}
      {rows.length > 0 && (
        <ul aria-label={history ? 'Results and earlier versions' : 'Results'} className="-mx-1">
          {rows.map((result) => <li key={result.id}><ResultRow result={result} replaced={replaced.has(result.id)} /></li>)}
        </ul>
      )}
      {results.hasNextPage && (
        <Button disabled={results.isFetchingNextPage} onClick={() => void results.fetchNextPage()} variant="secondary" size="sm">
          {results.isFetchingNextPage && <Loader2 size={14} className="animate-spin" />}Show more
        </Button>
      )}
    </div>
  );
}

/** One handoff: its title, when it came, and whether a newer one replaced it. */
export function ResultRow({ result, replaced = false }: { result: WorkResultRecord; replaced?: boolean }) {
  const files = result.attachments?.length ?? 0;
  return (
    <ResultLink
      resultId={result.id}
      data-result={result.id}
      className={cn('block rounded-lg px-2.5 py-2 transition-colors hover:bg-muted/60 focus-visible:bg-muted/60', replaced && 'opacity-60')}
    >
      <span className="line-clamp-2 break-words text-[13px] font-medium leading-snug text-foreground/90">{resultListTitle(result)}</span>
      <span className="mt-0.5 block text-[11.5px] text-muted-foreground">
        <Tip label={new Date(result.createdAt).toLocaleString()}><time dateTime={result.createdAt}>{formatAgo(result.createdAt)}</time></Tip>
        {files > 0 && ` · ${files} ${files === 1 ? 'file' : 'files'}`}
        {replaced && ' · Replaced by a newer one'}
      </span>
    </ResultLink>
  );
}

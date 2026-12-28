'use client';

import { useCallback, useLayoutEffect, useRef } from 'react';
import { ChevronLeft } from 'lucide-react';
import { Button } from '@/components/system/button';
import { ResultRenderer } from '@/components/chat-ui/handoffs/result-renderer';
import type { ResultsTarget } from '@/lib/client/results-modal';
import { ResultOpenerProvider } from './result-link';
import { ResultList } from './result-list';

/**
 * Saved handoffs in one place: the list, and the one you're reading with a
 * way back to it. Links between handoffs (a newer version, the one a review
 * looked at) stay here too. It fills its container, so a chat's side panel,
 * a phone's full-width tool and the Results window all show the same thing.
 */
export function ResultsBrowser({ executionId, taskId, resultId, onSelect, empty }: {
  executionId?: string;
  taskId?: string;
  /** The handoff being read, or null for the list. */
  resultId: string | null;
  onSelect: (resultId: string | null) => void;
  empty?: string;
}) {
  const back = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const shown = useRef(resultId);
  // Only a move made in here takes the keyboard with it. One made from
  // outside (a link in the chat) leaves the focus where it was.
  const moved = useRef(false);
  const select = useCallback((id: string | null) => {
    moved.current = true;
    onSelect(id);
  }, [onSelect]);
  const open = useCallback((target: ResultsTarget) => select(target.resultId ?? null), [select]);

  useLayoutEffect(() => {
    const left = shown.current;
    shown.current = resultId;
    if (left === resultId) return;
    if (resultId) scroller.current?.scrollTo({ top: 0 });
    if (!moved.current) return;
    moved.current = false;
    if (resultId) back.current?.focus({ preventScroll: true });
    else list.current?.querySelector<HTMLElement>(`[data-result="${left}"]`)?.focus({ preventScroll: true });
  }, [resultId]);

  return (
    <ResultOpenerProvider value={open}>
      <div className="flex h-full min-h-0 flex-col">
        {resultId && (
          <>
            <div className="flex h-9 flex-shrink-0 items-center border-b border-border px-2">
              <Button ref={back} type="button" onClick={() => select(null)} variant="ghost" size="sm" className="inline-flex items-center gap-0.5">
                <ChevronLeft size={13} />
                All results
              </Button>
            </div>
            <div ref={scroller} className="min-h-0 flex-1 scrolls-down">
              <div className="mx-auto max-w-3xl px-4 py-4">
                <ResultRenderer resultId={resultId} exact />
              </div>
            </div>
          </>
        )}
        {/* Stays mounted under a handoff, so going back keeps its place and filter. */}
        <div ref={list} className={resultId ? 'hidden' : 'min-h-0 flex-1 overflow-y-auto p-3'}>
          <div className="mx-auto max-w-3xl">
            <ResultList key={`${taskId ?? ''}:${executionId ?? ''}`} taskId={taskId} executionId={executionId} empty={empty} />
          </div>
        </div>
      </div>
    </ResultOpenerProvider>
  );
}

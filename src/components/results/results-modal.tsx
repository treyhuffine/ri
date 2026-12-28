'use client';

import { useEffect, useRef } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/system/dialog';
import { useDashboard } from '@/contexts/dashboard-context';
import { viewKey } from '@/lib/client/active-view';
import { closeResultsModal, registerResultsModal, showResult, useResultsModal } from '@/lib/client/results-modal';
import { ResultsBrowser } from './results-browser';

/**
 * Saved handoffs over whatever you're doing (docs/handoffs.md): all of them
 * from ⌘K, a task's from the task, or one from a review. Closing it leaves
 * you where you were. A chat's own results open in its side panel instead.
 */
export function ResultsModal() {
  const { open, resultId, taskId } = useResultsModal();
  const { activeView } = useDashboard();
  useEffect(() => registerResultsModal(), []);

  // Going somewhere from here (a result's chat) leaves it.
  const key = viewKey(activeView);
  const keyRef = useRef(key);
  useEffect(() => {
    if (keyRef.current === key) return;
    keyRef.current = key;
    closeResultsModal();
  }, [key]);

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) closeResultsModal(); }}>
      <DialogContent height="window" padding="none" size="wide" aria-describedby={undefined} className="max-w-3xl gap-0 overflow-hidden">
        <DialogHeader padding="lg" divider closeSpace>
          <DialogTitle>{taskId ? 'Results for this task' : 'Results'}</DialogTitle>
        </DialogHeader>
        <div className="min-h-0 flex-1">
          <ResultsBrowser taskId={taskId ?? undefined} resultId={resultId} onSelect={showResult} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

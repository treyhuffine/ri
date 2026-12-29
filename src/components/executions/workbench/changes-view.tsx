'use client';

import { IconButton } from '@/components/system/icon-button';
import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2, RotateCw } from 'lucide-react';
import { ChangeRow, DiffHunks, DiffNote } from '@/components/chat-ui/artifacts/change-row';
import { useSessionDiff, useWorktreeScope } from '@/hooks/use-execution';
import { apiErrorText } from '@/lib/api/client';
import { summarizeChanges, filesLabel } from './changes-summary';
import { Tip } from '@/components/ui/tip';

interface ChangesViewProps {
  sessionId: string;
  /** The branch the worktree is compared against, for the header. */
  baseBranch: string | null;
  /** Open a file in the Files view (a drill-down, so it gets a way back). */
  onOpenFile: (path: string) => void;
}

/**
 * The Changes view: every file that differs from the base in this
 * worktree, each expandable to its diff inline. It covers the whole
 * worktree (every chat on the execution, committed or not), which the
 * header says, since one chat's turn may have touched only some of them.
 * Committing and pushing stays in the header's git chip.
 */
export function ChangesView({ sessionId, baseBranch, onOpenFile }: ChangesViewProps) {
  const qc = useQueryClient();
  const scope = useWorktreeScope(sessionId);
  const diff = useSessionDiff(sessionId);
  const summary = useMemo(() => summarizeChanges(diff.data), [diff.data]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

  const toggle = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const refresh = () => {
    if (scope) qc.invalidateQueries({ queryKey: [...scope, 'diff'] });
  };

  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex h-10 flex-shrink-0 items-center gap-2 border-b border-border px-3">
        <span className="whitespace-nowrap text-[12.5px] font-semibold text-foreground">
          {diff.data ? `${filesLabel(summary.files.length)} changed` : 'Changes'}
        </span>
        {summary.files.length > 0 && (
          <span className="whitespace-nowrap font-mono text-[11px] tabular-nums opacity-80">
            <span className="text-emerald-600 dark:text-emerald-400">+{summary.additions}</span>{' '}
            <span className="text-rose-600 dark:text-rose-400">−{summary.deletions}</span>
          </span>
        )}
        <Tip label="Every change in this worktree, from every chat on this execution, committed or not">
          <span
            className="min-w-0 truncate text-[11.5px] text-muted-foreground/80"
          >
            in this worktree{baseBranch ? ` · against ${baseBranch}` : ''}
          </span>
        </Tip>
        <span className="flex-1" />

          <IconButton
            type="button"
            onClick={refresh}
            disabled={diff.isFetching}
            label="Refresh changes"
            tooltip="Refresh"
            variant="ghost"
            size="sm"
            className="inline-flex flex-shrink-0 items-center justify-center"
          >
            {diff.isFetching ? <Loader2 size={13} className="animate-spin" /> : <RotateCw size={13} />}
          </IconButton>

      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {diff.isLoading ? (
          <div className="space-y-2 p-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-7 animate-pulse rounded bg-muted/40" />
            ))}
          </div>
        ) : diff.error ? (
          <Empty title="Couldn't load the changes" body={apiErrorText(diff.error)} />
        ) : summary.files.length === 0 ? (
          <Empty title="No changes yet" body="Nothing in this worktree differs from the base branch." />
        ) : (
          summary.files.map((f) => (
            <ChangeRow
              key={f.file.path}
              path={f.file.path}
              letter={f.letter}
              additions={f.additions}
              deletions={f.deletions}
              open={expanded.has(f.file.path)}
              onToggle={() => toggle(f.file.path)}
              onOpenFile={f.letter === 'D' ? null : () => onOpenFile(f.file.path)}
            >
              {f.file.oldPath && f.file.status === 'renamed' && <DiffNote>Renamed from {f.file.oldPath}</DiffNote>}
              {f.binary ? <DiffNote>Binary file, no text diff.</DiffNote>
                : f.file.hunks.length === 0 ? <DiffNote>No line changes.</DiffNote>
                  : <DiffHunks hunks={f.file.hunks} />}
            </ChangeRow>
          ))
        )}
      </div>
    </div>
  );
}

function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 px-6 py-10 text-center">
      <span className="text-[13px] font-medium text-foreground">{title}</span>
      <span className="max-w-sm text-[12px] text-muted-foreground">{body}</span>
    </div>
  );
}

'use client';

import type { ReactNode } from 'react';
import { ChevronRight, FileSearch } from 'lucide-react';
import { FileIcon } from '@/components/file-icon';
import { IconButton } from '@/components/system/icon-button';
import { InlineAction } from '@/components/system/inline-action';
import { Tip } from '@/components/ui/tip';
import type { StructuredDiffHunk } from '@/lib/api/sessions';
import { cn } from '@/lib/utils';
import type { ChangeLetter } from './change-letters';
import { DiffLines } from './file-chip';

const LETTER_CLASS: Record<ChangeLetter, string> = {
  M: 'text-amber-600 dark:text-amber-400',
  A: 'text-emerald-600 dark:text-emerald-400',
  D: 'text-rose-600 dark:text-rose-400',
  R: 'text-sky-600 dark:text-sky-400',
};

interface ChangeRowProps {
  path: string;
  letter?: ChangeLetter;
  additions?: number;
  deletions?: number;
  /** Words at the end of the row, such as what a restore does to it. */
  note?: ReactNode;
  open: boolean;
  onToggle: () => void;
  /** Null when the file is gone, keeping the button's place so the counts line up. */
  onOpenFile?: (() => void) | null;
  /** Its difference, shown while it's open. */
  children?: ReactNode;
}

/** One changed file, opening to its difference in place. The Changes view, a turn's changes and a restore all list files with it. */
export function ChangeRow({ path, letter, additions = 0, deletions = 0, note, open, onToggle, onOpenFile, children }: ChangeRowProps) {
  const slash = path.lastIndexOf('/') + 1;
  const name = path.slice(slash);
  return (
    <div className="border-b border-border">
      <div className="group flex h-9 items-center gap-2 pl-2 pr-2 hover:bg-muted/30">
        <Tip label={open ? 'Hide the diff' : 'Show the diff'}>
          <InlineAction
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
          >
            <ChevronRight
              size={13}
              className={cn('flex-shrink-0 text-muted-foreground/60 transition-transform', open && 'rotate-90')}
            />
            {letter && <span className={cn('w-3 flex-shrink-0 font-mono text-[11px] font-bold', LETTER_CLASS[letter])}>{letter}</span>}
            <FileIcon name={name} size={13} className="flex-shrink-0" />
            <span className="min-w-0 truncate text-[12.5px]">
              <span className="text-muted-foreground/70">{path.slice(0, slash)}</span>
              <span className="text-foreground">{name}</span>
            </span>
          </InlineAction>
        </Tip>
        {note && <span className="flex-shrink-0 text-[11px] text-muted-foreground">{note}</span>}
        <LineCounts additions={additions} deletions={deletions} className="font-mono text-[11px]" />
        {onOpenFile === null && <span className="w-6 flex-shrink-0" />}
        {onOpenFile && (
          <IconButton
            type="button"
            onClick={onOpenFile}
            label={`Open ${name} in Files`}
            tooltip="Open in Files"
            variant="ghost"
            size="sm"
            reveal
            className="inline-flex flex-shrink-0 items-center justify-center"
          >
            <FileSearch size={13} />
          </IconButton>
        )}
      </div>
      {open && <div className="border-t border-border bg-muted/10 py-1">{children}</div>}
    </div>
  );
}

/** "+N −M", without the side that is zero. */
export function LineCounts({ additions, deletions, className }: { additions: number; deletions: number; className?: string }) {
  if (!additions && !deletions) return null;
  return (
    <span className={cn('flex-shrink-0 whitespace-nowrap tabular-nums', className)}>
      {additions > 0 && <span className="text-emerald-600 dark:text-emerald-400">+{additions}</span>}
      {additions > 0 && deletions > 0 && ' '}
      {deletions > 0 && <span className="text-rose-600 dark:text-rose-400">−{deletions}</span>}
    </span>
  );
}

/** A line of text where a difference would be. */
export function DiffNote({ children }: { children: ReactNode }) {
  return <div className="px-3 py-2 text-[11.5px] text-muted-foreground">{children}</div>;
}

export function DiffHunks({ hunks }: { hunks: readonly StructuredDiffHunk[] }) {
  return hunks.map((hunk, i) => (
    <div key={i} className="mb-1">
      <div className="px-2 py-0.5 font-mono text-[10.5px] text-muted-foreground/60">
        @@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
      </div>
      <DiffLines lines={hunk.lines} className="text-[11px]" />
    </div>
  ));
}

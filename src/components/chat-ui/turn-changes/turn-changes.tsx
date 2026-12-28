'use client';

import { useState } from 'react';
import { ChevronRight, Undo2 } from 'lucide-react';
import type { TurnFileEdit } from '@/components/chat-ui/activity/transcript-grouping';
import { CHANGE_LETTERS } from '@/components/chat-ui/artifacts/change-letters';
import { ChangeRow, DiffNote, LineCounts } from '@/components/chat-ui/artifacts/change-row';
import { FileChip, TurnFilesFooter } from '@/components/chat-ui/artifacts/file-chip';
import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { InlineAction } from '@/components/system/inline-action';
import { useTurnFile, useTurnFiles } from '@/hooks/use-turn-changes';
import { apiErrorText } from '@/lib/api/client';
import { dispatchOpenFile } from '@/lib/entity-refs/open-file-event';
import type { TurnChangesView, TurnFolderView } from '@/lib/turn-changes/view';
import type { ChangedFile } from '@/lib/turn-snapshots/types';
import { cn } from '@/lib/utils';
import { useTurnChangesContext } from './context';
import { DiffAnswerBody } from './file-diff';
import { restorePoint } from './picture-turn';
import { filesText, leftOutText, MISSING, NOT_COVERED, turnNotes } from './words';

const CHIPS = 8;
const ROWS = 100;
const RESTORE = 'Restore to before this turn';
const RESTORE_EARLIER = 'Restore to before the last message';

const problemOf = (folder: TurnFolderView) => (folder.changes ? null : folder.missing ? MISSING[folder.missing] : "Ri couldn't compare the folder.");
const keyOf = (folder: TurnFolderView, file: Pick<ChangedFile, 'path'>) => `${folder.unit}\n${file.path}`;

/**
 * What changed in the chat's folders during one turn, from pictures of them
 * before and after it. It says what changed, not who changed it. Where a
 * picture is missing it says so, and what the agent's own tools reported is
 * shown as that and nothing more.
 */
export function TurnChanges({ turn, reported }: { turn: TurnChangesView; reported: TurnFileEdit[] }) {
  const { list, openRestore } = useTurnChangesContext();
  const [open, setOpen] = useState(false);
  const [diffs, setDiffs] = useState<ReadonlySet<string>>(() => new Set());
  const changed = turn.folders.filter((folder) => (folder.changes?.files ?? 0) > 0);
  const problems = turn.folders.flatMap((folder) => {
    const problem = problemOf(folder);
    return problem ? [{ folder, problem }] : [];
  });

  if (changed.length === 0) {
    if (turn.folders.length === 0 || (problems.length === 0 && reported.length === 0)) return null;
    const why = problems.length === 0
      ? "Nothing changed in this chat's folders during the turn. These files may be somewhere else, ignored by Git, or back as they were."
      : problems.map(({ folder, problem }) => (folder.label ? `${folder.label}: ${problem}` : problem)).join(' ');
    const label = problems.length > 0 ? (reported.length > 0 ? 'As the agent reported' : 'Changes not recorded') : 'As the agent reported';
    return (
      <div data-turn-changes={turn.id} className="space-y-1 text-[10.5px] text-muted-foreground/70">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          <TurnFilesFooter files={reported} />
          <InlineAction type="button" onClick={() => setOpen((was) => !was)} aria-expanded={open} className="inline-flex items-center gap-1">
            <ChevronRight size={11} className={cn('flex-shrink-0 transition-transform', open && 'rotate-90')} />
            <span>{label}</span>
          </InlineAction>
        </div>
        {open && <p className="pl-[15px] text-[11.5px] text-muted-foreground">{why}</p>}
      </div>
    );
  }

  const files = changed.reduce((n, folder) => n + folder.changes!.files, 0);
  const named = changed.flatMap((folder) => folder.changes!.first.map((file) => ({ folder, file })));
  const chips = named.slice(0, CHIPS);
  const toggle = (key: string) => setDiffs((prev) => {
    const next = new Set(prev);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const target = list?.canRestore ? restorePoint(list, turn) : null;
  const restoreLabel = target === turn ? RESTORE : RESTORE_EARLIER;

  return (
    <div data-turn-changes={turn.id} className="flex min-w-0 flex-col gap-1.5 pt-0.5 text-[10.5px] text-muted-foreground/70">
      <div className="flex flex-wrap items-center gap-1.5">
        <InlineAction type="button" onClick={() => setOpen((was) => !was)} aria-expanded={open} className="inline-flex items-center gap-1">
          <ChevronRight size={11} className={cn('flex-shrink-0 transition-transform', open && 'rotate-90')} />
          <span className="font-medium">{filesText(files)} changed</span>
        </InlineAction>
        {open ? <LineCounts additions={sum(changed, 'additions')} deletions={sum(changed, 'deletions')} /> : (
          <>
            {chips.map(({ folder, file }) => (
              <FileChip
                key={keyOf(folder, file)}
                path={file.path}
                diff={{ path: file.path, kind: 'edit', additions: file.additions, deletions: file.deletions, lines: [] }}
                onOpen={() => { setOpen(true); setDiffs(new Set([keyOf(folder, file)])); }}
              />
            ))}
            {files > chips.length && <span className="tabular-nums">+{(files - chips.length).toLocaleString()} more</span>}
          </>
        )}
        {problems.length > 0 && !open && <span>Some folders not recorded</span>}
        {target && !open && (
          <IconButton type="button" size="xs" label={restoreLabel} onClick={() => openRestore({ turnId: target.id })}><Undo2 size={12} /></IconButton>
        )}
      </div>
      {open && (
        <div className="min-w-0 overflow-hidden rounded-lg border border-border">
          {changed.map((folder) => (
            <FolderChanges key={folder.unit} turnId={turn.id} folder={folder} named={turn.folders.length > 1} diffs={diffs} onToggle={toggle} />
          ))}
          <div className="space-y-1.5 px-3 py-2.5 text-[11.5px] text-muted-foreground">
            {problems.map(({ folder, problem }) => (
              <p key={folder.unit}>{folder.label ?? "The chat's own folder"} wasn&apos;t recorded. {problem}</p>
            ))}
            {turnNotes(turn, !!target && target !== turn).map((note) => <p key={note}>{note}</p>)}
            <p>Everything that changed in {turn.folders.length > 1 ? 'these folders' : 'this folder'} during the turn, whoever changed it.</p>
            {target && <Button type="button" size="xs" variant="secondary" onClick={() => openRestore({ turnId: target.id })} className="mt-1"><Undo2 size={12} />{restoreLabel}</Button>}
          </div>
        </div>
      )}
    </div>
  );
}

const sum = (folders: TurnFolderView[], of: 'additions' | 'deletions') => folders.reduce((n, folder) => n + (folder.changes?.[of] ?? 0), 0);

function FolderChanges({ turnId, folder, named, diffs, onToggle }: { turnId: string; folder: TurnFolderView; named: boolean; diffs: ReadonlySet<string>; onToggle: (key: string) => void }) {
  const { sessionId } = useTurnChangesContext();
  const [all, setAll] = useState(false);
  const { files: total, first } = folder.changes!;
  const query = useTurnFiles(sessionId, turnId, folder.unit, total > first.length);
  const files = query.data?.files ?? first;
  const rows = all ? files : files.slice(0, ROWS);
  const leftOut = leftOutText(folder.uncovered);
  return (
    <section aria-label={folder.label ?? "The chat's own folder"}>
      {named && <h4 className="border-b border-border bg-muted/20 px-3 py-1.5 text-[11px] font-medium text-foreground/80">{folder.label ?? "This chat's folder"}</h4>}
      {rows.map((file) => (
        <ChangeRow
          key={file.path}
          path={file.path}
          letter={CHANGE_LETTERS[file.status]}
          additions={file.additions}
          deletions={file.deletions}
          open={diffs.has(keyOf(folder, file))}
          onToggle={() => onToggle(keyOf(folder, file))}
          onOpenFile={folder.label !== null || file.status === 'deleted' ? null : () => dispatchOpenFile(file.path)}
        >
          <FileChange sessionId={sessionId} turnId={turnId} unit={folder.unit} file={file} />
        </ChangeRow>
      ))}
      {rows.length < files.length && (
        <div className="border-b border-border px-3 py-1.5"><Button type="button" size="xs" variant="ghost" onClick={() => setAll(true)}>Show {(files.length - rows.length).toLocaleString()} more</Button></div>
      )}
      {query.error ? <DiffNote>Only the first {first.length} are listed. {apiErrorText(query.error)}</DiffNote>
        : query.isLoading ? <DiffNote>Loading the rest…</DiffNote>
          : query.data && query.data.total > query.data.files.length && (all || files.length <= ROWS) && <DiffNote>{(query.data.total - query.data.files.length).toLocaleString()} more changed than Ri lists.</DiffNote>}
      {leftOut && <div className="border-b border-border"><DiffNote>{leftOut}</DiffNote></div>}
    </section>
  );
}

function FileChange({ sessionId, turnId, unit, file }: { sessionId: string; turnId: string; unit: string; file: ChangedFile }) {
  const query = useTurnFile({ sessionId, turnId, unit, path: file.path, ...(file.oldPath ? { oldPath: file.oldPath } : {}) });
  return (
    <>
      {file.coverage && <DiffNote>{NOT_COVERED[file.coverage]}</DiffNote>}
      {file.oldPath && <DiffNote>Renamed from {file.oldPath}</DiffNote>}
      <DiffAnswerBody query={query} same={file.oldPath || file.status === 'added' || file.status === 'deleted' ? 'No line changes.' : 'Only its permissions changed.'} />
    </>
  );
}

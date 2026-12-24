'use client';

import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { ChangeRow, DiffNote } from '@/components/chat-ui/artifacts/change-row';
import { Button } from '@/components/system/button';
import { Callout } from '@/components/system/callout';
import { ChoiceGroup, ChoiceRow } from '@/components/system/choice-row';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/system/dialog';
import { invalidateTurnChanges, useRestore, useRestoreFile, useRestorePreview, type RestoreAim, type RestoreAnswer } from '@/hooks/use-turn-changes';
import { apiErrorText } from '@/lib/api/client';
import { harnessDefinition } from '@/lib/harness/registry';
import type { RestorePreview, RestoreView, TurnChangesList } from '@/lib/turn-changes/view';
import { InlineAction } from '@/components/system/inline-action';
import { DiffAnswerBody } from './file-diff';
import { pictureTurn } from './picture-turn';
import { RestoreTrouble } from './restore-trouble';
import { ACTION, blockersTitle, blockerText, CONFLICT, conversationLine, conversationText, count, filesText, FOLDER_PROBLEM, momentText, planNotes, planTotals, restoreLine } from './words';

type What = 'files' | 'both' | 'conversation';
interface Props {
  sessionId: string;
  aim: RestoreAim;
  /** Counts each time it's opened. */
  visit: number;
  list: TurnChangesList | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUndo: (restoreId: string) => void;
}

/** Why the home said no. Nothing was written. */
const REFUSED: Record<Extract<RestoreAnswer, { ok: false }>['refused'], string> = {
  stale: 'Something changed since you opened this',
  needs_choice: 'Something changed since you opened this',
  blocked: 'Something started working in this folder',
  nothing: 'The files are already as they were',
};

/**
 * What putting the files back would do, before anything is touched. It shows
 * every file that changes, every one that can't and why, what has to stop
 * first and what stays as it is. Restoring is for exactly what's shown: if
 * anything moved on meanwhile, the home refuses and this shows it afresh.
 */
export function RestoreDialog({ sessionId, aim, visit, list, open, onOpenChange, onUndo }: Props) {
  const queryClient = useQueryClient();
  const query = useRestorePreview(sessionId, aim, visit);
  const [notice, setNotice] = useState<string | null>(null);
  const [fresh, setFresh] = useState<RestorePreview | null>(null);
  const [what, setWhat] = useState<What>('files');
  const [trouble, setTrouble] = useState<RestoreView | null>(null);
  // Closing this doesn't stop a restore, so how it went is said elsewhere then.
  const showing = useRef(open);
  useEffect(() => {
    showing.current = open;
    return () => { showing.current = false; };
  }, [open]);
  const undoing = 'undoes' in aim;
  const turn = pictureTurn(list, aim);
  const preview = fresh ?? query.data;

  const restore = useRestore({
    onSettled: () => invalidateTurnChanges(queryClient, sessionId),
    onError: (error) => {
      if (!showing.current) toast.error('Problem restoring files', { description: apiErrorText(error) });
    },
    onSuccess: (answer) => {
      if (!answer.ok) {
        if (!showing.current) toast.warning('Nothing was restored', { description: `${REFUSED[answer.refused]}.` });
        setNotice(`${REFUSED[answer.refused]}, so nothing was restored. This is how it looks now.`);
        // The rewind isn't checked again there, and what was true of it a moment ago still is.
        setFresh((prev) => ({ ...answer.preview, conversation: (prev ?? query.data ?? answer.preview).conversation }));
        return;
      }
      const { files, conversation } = answer;
      if (files && files.state !== 'done') {
        if (!showing.current) toast.warning(restoreLine(files, null), files.state === 'needs_attention' ? { description: 'Some files are restored and some aren\'t. Choose what to do in the chat.' } : {});
        setTrouble(files);
        return;
      }
      onOpenChange(false);
      const said = conversationLine({ conversation, fileCount: files?.fileCount ?? 0 });
      const done = files ? `Restored ${filesText(files.fileCount)}` : conversation?.status === 'rewound' ? 'Took the conversation back' : 'The conversation stayed as it is';
      const show = conversation && conversation.status !== 'rewound' ? toast.warning : toast.success;
      show(done, { ...(said ? { description: said } : {}), ...(files?.canUndo ? { action: { label: 'Undo', onClick: () => onUndo(files.id) } } : {}) });
    },
  });

  const title = undoing ? 'Undo the restore' : 'Restore to before this turn';
  const again = () => {
    setNotice(null);
    setFresh(null);
    restore.reset();
    void query.refetch();
  };
  const apply = (shown: RestorePreview) => {
    setNotice(null);
    const wants = shown.conversation.supported ? what : 'files';
    restore.mutate({
      sessionId, requestId: shown.requestId, aim, planHash: shown.plan.hash, acceptPartial: shown.plan.status === 'partial',
      files: wants !== 'conversation', conversation: wants !== 'files',
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" data-restore-dialog="">
        <DialogHeader closeSpace>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{describe({ preview, undoing, startedAt: turn?.startedAt ?? null, later: undoing || !turn ? 0 : laterTurns(list, turn.id) })}</DialogDescription>
        </DialogHeader>
        <DialogBody compact className="space-y-4">
          {trouble ? <RestoreTrouble sessionId={sessionId} restore={trouble} onSettled={() => onOpenChange(false)} />
            : !preview ? (query.error
              ? <Callout tone="error" padding="sm" role="alert">{apiErrorText(query.error)}</Callout>
              : <p className="flex items-center gap-2 text-muted-foreground"><Loader2 size={13} className="animate-spin" />Checking your files…</p>)
              : (
                <>
                  {notice && <Callout tone="warning" padding="sm" role="status">{notice}</Callout>}
                  {restore.error && <Callout tone="error" padding="sm" role="alert">{apiErrorText(restore.error)}</Callout>}
                  <Plan sessionId={sessionId} preview={preview} turnId={turn?.id ?? null} messages={undoing ? 0 : Math.max(1, turn?.messages.length ?? 1)} undoing={undoing} what={what} onWhat={setWhat} />
                </>
              )}
        </DialogBody>
        <DialogFooter>
          {trouble?.state === 'put_back' ? (
            <Button type="button" variant="secondary" onClick={() => { setTrouble(null); again(); }}>Try again</Button>
          ) : !trouble && (query.error || restore.error || (preview && preview.blockers.length > 0)) && (
            <Button type="button" variant="secondary" disabled={query.isFetching || restore.isPending} onClick={again}>Check again</Button>
          )}
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{trouble || preview?.plan.status === 'nothing' ? 'Close' : 'Cancel'}</Button>
          {preview && !trouble && canApply(preview, what) && (
            <Button type="button" variant="primary" disabled={restore.isPending || query.isFetching} onClick={() => apply(preview)}>
              {restore.isPending && <Loader2 size={12} className="animate-spin" />}
              {restore.isPending ? 'Restoring…' : buttonText(preview, what)}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const laterTurns = (list: TurnChangesList | undefined, turnId: string) => {
  const at = list?.turns.findIndex((turn) => turn.id === turnId) ?? -1;
  return at <= 0 ? 0 : list!.turns.slice(0, at).filter((turn) => turn.folders.some((folder) => (folder.changes?.files ?? 0) > 0)).length;
};

function describe({ preview, undoing, startedAt, later }: { preview: RestorePreview | undefined; undoing: boolean; startedAt: string | null; later: number }): string {
  const when = undoing ? 'just before that restore' : startedAt ? `before ${momentText(startedAt)}` : 'before this turn';
  const files = preview ? planTotals(preview).files : 0;
  if (preview && files === 0) {
    return preview.plan.status === 'nothing' ? `The files are already how they were ${when}.` : `Nothing here can go back to how it was ${when}.`;
  }
  const verb = preview?.blockers.length ? 'can go' : files === 1 ? 'goes' : 'go';
  return `${preview ? filesText(files) : 'Files'} ${verb} back to how ${files === 1 ? 'it was' : 'they were'} ${when}${later > 0 ? `, including changes from ${count(later, 'later turn')}` : ''}.`;
}

const filesCanGo = ({ plan }: RestorePreview) => plan.status === 'ready' || plan.status === 'partial';
const canApply = (preview: RestorePreview, what: What) =>
  preview.conversation.supported && what === 'conversation' ? preview.blockers.length === 0 : filesCanGo(preview);

function buttonText(preview: RestorePreview, what: What): string {
  const { files } = planTotals(preview);
  if (preview.conversation.supported && what === 'conversation') return 'Take the conversation back';
  const restore = preview.plan.status === 'partial' ? `Restore the other ${files === 1 ? 'file' : filesText(files)}` : `Restore ${filesText(files)}`;
  return preview.conversation.supported && what === 'both' ? `${restore} and the conversation` : restore;
}

function Plan({ sessionId, preview, turnId, messages, undoing, what, onWhat }: { sessionId: string; preview: RestorePreview; turnId: string | null; messages: number; undoing: boolean; what: What; onWhat: (what: What) => void }) {
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set());
  const { plan, blockers, conversation } = preview;
  const totals = planTotals(preview);
  const toggle = (key: string) => setShown((prev) => {
    const next = new Set(prev);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const named = plan.roots.length > 1 || plan.roots.some((root) => root.label !== null);
  const heading = (root: (typeof plan.roots)[number]) => named && <h4 className="border-b border-border bg-muted/20 px-3 py-1.5 text-[11px] font-medium">{root.label ?? "This chat's folder"}</h4>;
  const row = (kind: string, root: (typeof plan.roots)[number], path: string, now: { id: string } | null, to: { id: string } | null, note: string) => {
    const key = `${kind}\n${root.unit}\n${path}`;
    return (
      <ChangeRow key={key} path={path} note={note} open={shown.has(key)} onToggle={() => toggle(key)}>
        {turnId ? <RestoredDiff sessionId={sessionId} turnId={turnId} unit={root.unit} now={now?.id ?? null} to={to?.id ?? null} /> : <DiffNote>This turn isn&apos;t loaded, so its differences can&apos;t be shown.</DiffNote>}
      </ChangeRow>
    );
  };
  const problems = plan.roots.filter((root) => root.problem);
  const files = plan.roots.filter((root) => root.fileCount > 0);
  const conflicts = plan.roots.filter((root) => root.conflictCount > 0);
  const notes = plan.status === 'nothing' ? [] : planNotes(preview, messages);
  return (
    <>
      {blockers.length > 0 && (
        <Callout tone="warning" padding="sm" role="status">
          <p className="font-medium">{blockersTitle(blockers)}</p>
          <ul className="mt-1 space-y-0.5 text-foreground/80">
            {blockers.map((blocker, i) => <li key={i} className="break-words">{blockerText(blocker, sessionId)}</li>)}
          </ul>
        </Callout>
      )}
      {problems.map((root) => (
        <Callout key={root.unit} tone="warning" padding="sm">
          {named && <p className="font-medium">{root.label ?? "This chat's folder"}</p>}
          <p className="text-foreground/80">{FOLDER_PROBLEM[root.problem!]}</p>
        </Callout>
      ))}
      {files.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-border [&>*:last-child]:border-b-0" role="group" aria-label="Files that go back">
          {files.map((root) => (
            <Fragment key={root.unit}>
              {heading(root)}
              <Some items={root.files}>{(file) => row('file', root, file.path, file.from, file.to, ACTION[file.action])}</Some>
            </Fragment>
          ))}
        </div>
      )}
      {conflicts.length > 0 && (
        <section className="space-y-1.5">
          <h3 className="font-medium text-foreground">{filesText(totals.conflicts)} {totals.conflicts === 1 ? 'stays' : 'stay'} as {totals.conflicts === 1 ? 'it is' : 'they are'}</h3>
          <p className="text-muted-foreground">Restoring {totals.conflicts === 1 ? 'it' : 'them'} could lose something this chat didn&apos;t make.</p>
          <div className="overflow-hidden rounded-lg border border-border [&>*:last-child]:border-b-0" role="group" aria-label="Files that stay as they are">
            {conflicts.map((root) => (
              <Fragment key={root.unit}>
                {heading(root)}
                <Some items={root.conflicts}>
                  {(conflict) => (
                    <div key={conflict.path} className="border-b border-border last:border-b-0">
                      <div className="[&>*]:border-b-0">{row('conflict', root, conflict.path, conflict.now, conflict.to, '')}</div>
                      <p className="px-3 pb-2 pl-[29px] text-[11px] text-muted-foreground">{CONFLICT[conflict.reason]}</p>
                    </div>
                  )}
                </Some>
                {root.conflictCount > root.conflicts.length && <DiffNote>And {(root.conflictCount - root.conflicts.length).toLocaleString()} more.</DiffNote>}
              </Fragment>
            ))}
          </div>
        </section>
      )}
      {notes.length > 0 && <ul className="space-y-1 text-muted-foreground">{notes.map((note) => <li key={note}>{note}</li>)}</ul>}
      {conversation.supported ? (
        <ChoiceGroup aria-label="What to take back" value={what} onValueChange={(value) => onWhat(value as What)}>
          <ChoiceRow selection="radio" value="files" title="Files only" description={conversationText(preview, undoing)} />
          <ChoiceRow selection="radio" value="both" title="Files, then the conversation" description={`Two steps. If ${harnessDefinition(preview.harness).name} can't take the conversation back, the files still go back.`} />
          <ChoiceRow selection="radio" value="conversation" title="The conversation only" description={`${harnessDefinition(preview.harness).name} forgets this turn and everything after it. Files stay as they are.${conversation.stopsBackgroundTasks ? ' Its background tasks may stop.' : ''}`} />
        </ChoiceGroup>
      ) : filesCanGo(preview) && <p className="text-muted-foreground">{conversationText(preview, undoing)}</p>}
    </>
  );
}

const AT_ONCE = 200;

/** A long list, a part at a time, so all of it can be read before anything is restored. */
function Some<T>({ items, children }: { items: readonly T[]; children: (item: T) => ReactNode }) {
  const [shown, setShown] = useState(AT_ONCE);
  const left = items.length - shown;
  return (
    <>
      {items.slice(0, shown).map(children)}
      {left > 0 && (
        <div className="border-b border-border px-3 py-1.5">
          <InlineAction type="button" onClick={() => setShown(shown + AT_ONCE)}>Show {Math.min(left, AT_ONCE).toLocaleString()} more of {left.toLocaleString()}</InlineAction>
        </div>
      )}
    </>
  );
}

function RestoredDiff(props: { sessionId: string; turnId: string; unit: string; now: string | null; to: string | null }) {
  const query = useRestoreFile(props);
  return <DiffAnswerBody query={query} same="Same content. Only its permissions change." />;
}

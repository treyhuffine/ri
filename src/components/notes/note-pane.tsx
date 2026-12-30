'use client';

import { useCallback, useMemo, useRef } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { useDocumentChat } from '@/components/ai-elements/slideout-chat';
import { EntityChangeBanner } from '@/components/chat-ui/edits/entity-change-banner';
import { NoteEditor } from '@/components/editor/rich-editor';
import { EntityActionsMenu } from '@/components/entities/entity-detail-header';
import { EntityPane, type EntityFrame } from '@/components/entities/entity-pane';
import { useOptionalHomeContext } from '@/components/home/home-context';
import { NoteKindHeading, NoteKindMenuItem } from '@/components/notes/note-kind';
import { AreaSelect } from '@/components/shared/area-select';
import { LinkedReferences } from '@/components/shared/linked-references';
import { removeFromMyNotes } from '@/components/spaces/my-work';
import { SaveNoteControl } from '@/components/spaces/my-work-control';
import { SharedNoteBody } from '@/components/spaces/shared-note-body';
import { useConfirm } from '@/components/system/confirm-dialog';
import { MenuAction } from '@/components/system/menu-action';
import { SaveStatus, SharedBodyState, useSharedBody } from '@/components/team/shared-body-editor';
import { TeamAreaSelect } from '@/components/team/team-areas';
import type { Attachment } from '@/db/types';
import { useDocumentAutosave, useLiveText, usePendingDocument } from '@/hooks/use-document-autosave';
import { useDeleteNote, useNote, useNoteViewed, useUpdateNote } from '@/hooks/use-notes';
import { apiErrorStatus } from '@/lib/api/client';
import { countWords } from '@/lib/notes/word-count';

const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** One note, wherever it shows (`EntityFrame`): the slide-over and a tab on the Notes & tasks page save it the same way. */
export function NotePane({ noteId, frame }: { noteId: string | null; frame: EntityFrame }) {
  const { onDone } = frame;
  const home = useOptionalHomeContext();
  const team = home?.home.kind === 'team';
  const confirm = useConfirm();
  const { data: savedNote, error } = useNote(noteId ?? '');
  useNoteViewed(noteId, !team && !frame.behind);
  const note = usePendingDocument('notes', noteId, savedNote);
  const updateNote = useUpdateNote();
  const liveText = useLiveText('notes', noteId);
  const autosave = useDocumentAutosave('notes', noteId, savedNote, updateNote.mutateAsync);
  const deleteNote = useDeleteNote();
  // A saved team note (docs/homes-spec.md §9.3) is the team's to edit: it
  // opens as a reference, with no document chat writing it.
  const shared = !!note?.sourceTeamId;
  const chat = useDocumentChat('note', note ?? null, !team && !shared);
  const sharedBody = useSharedBody('note', team ? savedNote : undefined);
  const aiBusy = chat.status === 'streaming' || chat.status === 'submitted';

  // Attachments uploaded while editing, so their details go with the save. The
  // server keeps the ones the text names, and an upload that never lands in the
  // text is collected later by the reconciler.
  const pendingAttachments = useRef<Attachment[]>([]);
  const handleAttachment = useCallback((attachment: Attachment) => {
    pendingAttachments.current = [...pendingAttachments.current, attachment];
  }, []);
  const handleTitleChange = useCallback((title: string) => autosave({ title }), [autosave]);
  const handleBodyChange = useCallback((body: string) => {
    const attachments = pendingAttachments.current;
    autosave({ body, ...(attachments.length > 0 ? { attachments } : {}) });
  }, [autosave]);
  const handleFoldedHeadingsChange = useCallback((foldedHeadings: string[]) => autosave({ foldedHeadings }), [autosave]);

  const { wordCount, charCount } = useMemo(() => {
    const body = note?.body ?? '';
    return { wordCount: countWords(body), charCount: body.length };
  }, [note?.body]);

  const handleAreaChange = (areaId: string | null) => { if (noteId) updateNote.mutate({ id: noteId, areaId }); };
  const handleArchive = () => {
    if (!noteId) return;
    updateNote.mutate({ id: noteId, status: 'archived' });
    onDone();
  };
  const handleDelete = async () => {
    if (!noteId) return;
    if (!team) {
      deleteNote.mutate(noteId);
      onDone();
      return;
    }
    if (!(await confirm({
      title: 'Delete this note for everyone?',
      description: 'It leaves the team for good. Archive keeps it findable.',
      confirmLabel: 'Delete',
      tone: 'destructive',
    }))) return;
    await deleteNote.mutateAsync(noteId);
    onDone();
  };

  return (
    <EntityPane doc={noteId ? { type: 'note', id: noteId } : null} frame={frame} record={note ?? null} gone={apiErrorStatus(error) === 404}
      shared={shared} team={team} chat={chat}
      actions={<>
        {team && note && <>
          <SaveStatus status={sharedBody.status} />
          <SaveNoteControl noteId={note.id} />
        </>}
        <EntityActionsMenu
          record={note && { kind: 'note', id: note.id, title: note.title }}
          deleteLabel={team ? 'Delete for everyone' : 'Delete'}
          onArchive={shared ? undefined : handleArchive}
          onDelete={shared || (team && !home?.capabilities.deletePermanently) ? undefined : () => void handleDelete()}
        >
          {note?.url && (
            <MenuAction kind="menu" asChild>
              <a href={note.url} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={12} /> Open link
              </a>
            </MenuAction>
          )}
          {shared && note?.sourceTeamId && note.sourceNoteId && (
            <MenuAction kind="menu" onSelect={() => void removeFromMyNotes(note.sourceTeamId!, note.sourceNoteId!).then(onDone)}>
              <X size={12} /> Remove from my notes
            </MenuAction>
          )}
          {!shared && note && (
            <NoteKindMenuItem kind={note.kind} onChange={(kind) => updateNote.mutate({ id: note.id, kind })} />
          )}
        </EntityActionsMenu>
      </>}
    >
      {note && shared ? (
        <SharedNoteBody note={note} />
      ) : note && (
        <>
          <EntityChangeBanner entityType="note" entityId={note.id} />
          <div data-slot="entity-kind" className="px-4 md:px-12 py-0 flex items-center gap-2">
            <NoteKindHeading kind={note.kind} />
            <span className="text-muted-foreground/30">·</span>
            {team
              ? <TeamAreaSelect value={note.areaId} onChange={handleAreaChange} />
              : <AreaSelect value={note.areaId} onChange={handleAreaChange} />}
          </div>
          <div className="px-4 md:px-12">
            {team && <SharedBodyState shared={sharedBody} />}
            {(!team || sharedBody.ready) && (
              <NoteEditor
                key={team ? `${note.id}:${sharedBody.editorKey}` : note.id}
                title={note.title ?? ''}
                body={team ? sharedBody.initial : note.body}
                onTitleChange={handleTitleChange}
                onBodyChange={team ? sharedBody.edit : handleBodyChange}
                applyExternalContent={team ? sharedBody.applyExternalContent : undefined}
                live={team ? undefined : liveText}
                onAttachment={team ? sharedBody.onAttachment : handleAttachment}
                foldedHeadings={team ? undefined : (note.foldedHeadings ?? [])}
                onFoldedHeadingsChange={team ? undefined : handleFoldedHeadingsChange}
                autoFocusTitle={!note.title && note.body.trim().length === 0}
                hideFooter
                disabled={aiBusy}
                metadata={
                  <p className="text-[10px] text-muted-foreground/50 mt-1">
                    Created {day(note.createdAt)}
                    {note.updatedAt !== note.createdAt && <> &middot; Edited {day(note.updatedAt)}</>}
                    {' '}&middot; {wordCount} words &middot; {charCount} chars
                  </p>
                }
              />
            )}
          </div>
          <div className="px-4 md:px-12 pb-8">
            <LinkedReferences entityType="note" entityId={note.id} />
          </div>
        </>
      )}
    </EntityPane>
  );
}

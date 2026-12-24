'use client';

import { SegmentedRoot, SegmentedPanel } from '@/components/system/segmented-control';

import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { EntityPageBoundary } from '@/components/home/entity-page-boundary';
import { HomeBoundary } from '@/components/home/home-context';

import { use, useEffect, useCallback, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronLeft, Trash2, MoreHorizontal, ExternalLink, Archive, X } from 'lucide-react';
import { NoteEditor } from '@/components/editor/rich-editor';
import { useNote, useUpdateNote, useDeleteNote } from '@/hooks/use-notes';
import { SlideoutChat, useDocumentChat } from '@/components/ai-elements/slideout-chat';
import { EntityHistoryButton } from '@/components/chat-ui/edits/entity-history-button';
import { EntityChangeBanner } from '@/components/chat-ui/edits/entity-change-banner';
import { EntityViewToggle } from '@/components/entities/entity-view-toggle';
import { ENTITY_HEADER } from '@/components/entities/entity-header';
import { EntityAgentView } from '@/components/entities/entity-agent-view';
import { useEntityViewMode, resolveEntityView, type EntityViewMode } from '@/lib/client/entity-view-mode';
import { AreaSelect } from '@/components/shared/area-select';
import { NoteKindHeading, NoteKindMenuItem } from '@/components/notes/note-kind';
import { SharedNoteBody } from '@/components/spaces/shared-note-body';
import { removeFromMyNotes } from '@/components/spaces/my-work';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/system/menu';
import { cn } from '@/lib/utils';
import { useDocumentAutosave, usePendingDocument } from '@/hooks/use-document-autosave';
import type { Attachment } from '@/db/types';
import { countWords } from '@/lib/notes/word-count';

function NotePageContent({ params }: { params: Promise<{ id: string }> }) {
  const { id: noteId } = use(params);
  const router = useRouter();
  const { data: savedNote } = useNote(noteId);
  const note = usePendingDocument('notes', noteId, savedNote);
  const updateNote = useUpdateNote();
  const autosave = useDocumentAutosave('notes', noteId, savedNote, updateNote.mutateAsync);
  const deleteNote = useDeleteNote();
  const chat = useDocumentChat('note', note ?? null);
  const aiBusy = chat.status === 'streaming' || chat.status === 'submitted';

  // Agent-first trial (Settings > General > Notes and tasks). Resolved after
  // mount so the server render never disagrees with localStorage.
  const { agentFirst } = useEntityViewMode();
  const [viewOverride, setViewOverride] = useState<{ id: string; view: EntityViewMode } | null>(null);
  // A saved team note (docs/homes-spec.md §9.3) is the team's to edit: it
  // opens as a reference, with no document chat writing it.
  const shared = !!note?.sourceTeamId;
  const view = shared ? 'editor' : resolveEntityView(agentFirst, viewOverride, noteId);
  const setView = useCallback((next: EntityViewMode) => setViewOverride({ id: noteId, view: next }), [noteId]);

  const [wordCount, setWordCount] = useState(0);
  const [charCount, setCharCount] = useState(0);
  // Counts start from the note as it loads, then follow typing. Set while
  // rendering when another note arrives, so the footer never shows the last one's.
  const [countedNoteId, setCountedNoteId] = useState<string | null>(null);
  if (note && note.id !== countedNoteId) {
    setCountedNoteId(note.id);
    setWordCount(countWords(note.body));
    setCharCount(note.body.length);
  }
  const pendingAttachmentsRef = useRef<Attachment[]>([]);

  const handleAttachment = useCallback((attachment: Attachment) => {
    pendingAttachmentsRef.current = [...pendingAttachmentsRef.current, attachment];
  }, []);

  // Debounced save
  const handleTitleChange = useCallback(
    (title: string) => {
      if (!noteId) return;

      autosave({ title });
    },
    [noteId, autosave],
  );

  const handleBodyChange = useCallback(
    (body: string) => {
      if (!noteId) return;
      setWordCount(countWords(body));
      setCharCount(body.length);

      const attachments = pendingAttachmentsRef.current;
      autosave({
        body,
        ...(attachments.length > 0 ? { attachments } : {}),
      });
    },
    [noteId, autosave],
  );

  const handleAreaChange = useCallback(
    (areaId: string | null) => {
      if (!noteId) return;
      updateNote.mutate({ id: noteId, areaId: areaId });
    },
    [noteId, updateNote],
  );

  const handleFoldedHeadingsChange = useCallback(
    (folded: string[]) => {
      if (!noteId) return;

      autosave({ foldedHeadings: folded });
    },
    [noteId, autosave],
  );

  const handleArchive = useCallback(() => {
    if (!noteId) return;
    updateNote.mutate({ id: noteId, status: 'archived' });
    router.push('/');
  }, [noteId, updateNote, router]);

  const handleDelete = useCallback(() => {
    if (!noteId) return;
    deleteNote.mutate(noteId);
    router.push('/');
  }, [noteId, deleteNote, router]);

  const goBack = useCallback(() => {
    if (window.history.length > 1) router.back();
    else router.push('/');
  }, [router]);

  // Escape → back to main app (skips if another handler already consumed it)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) {
        el.blur();
        return;
      }
      goBack();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [goBack]);

  const header = (
    <div
      data-entity-header
      className={cn(
        'flex items-center justify-between gap-2 h-11 sticky top-0 z-10 bg-background/80 backdrop-blur-sm',
        ENTITY_HEADER,
      )}
    >
      <Button
        onClick={goBack}
        aria-label="Back"
        variant="ghost"
        size="sm"
        className="flex items-center gap-1.5 shrink-0"
      >
        <ChevronLeft size={16} />
        <span className="text-xs">Back</span>
      </Button>

      <div className="flex items-center gap-3 min-w-0 overflow-x-auto no-scrollbar [&>*]:shrink-0">
        {agentFirst && !shared && <EntityViewToggle />}
        {note && !shared && <EntityHistoryButton entityType="note" entityId={note.id} />}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton label="More note actions" variant="ghost" size="xs">
              <MoreHorizontal size={16} />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            {note?.url && (
              <>
                <DropdownMenuItem asChild className="">
                  <a href={note.url} target="_blank" rel="noopener noreferrer">
                    <ExternalLink size={12} className="mr-2" /> Open link
                  </a>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            {shared ? (
              note?.sourceTeamId &&
              note.sourceNoteId && (
                <DropdownMenuItem
                  onClick={() =>
                    void removeFromMyNotes(note.sourceTeamId!, note.sourceNoteId!).then(() =>
                      router.push('/'),
                    )
                  }
                  className=""
                >
                  <X size={12} className="mr-2" /> Remove from my notes
                </DropdownMenuItem>
              )
            ) : (
              <>
                {note && (
                  <>
                    <NoteKindMenuItem
                      kind={note.kind}
                      onChange={(kind) => updateNote.mutate({ id: note.id, kind })}
                    />
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuItem onClick={handleArchive} className="">
                  <Archive size={12} className="mr-2" /> Archive
                </DropdownMenuItem>
                <DropdownMenuItem onClick={handleDelete} className="">
                  <Trash2 size={12} className="mr-2" /> Delete
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );

  return (
    <SegmentedRoot mode="tabs" value={view} onChange={setView}>
      <div className="h-screen flex flex-col bg-background pb-[env(safe-area-inset-bottom)] text-foreground font-sans overflow-hidden">
        {/* Content + Chat */}
        <div className="flex-1 flex overflow-hidden">
          {view === 'agent' && note ? (
            <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
              <div className="max-w-3xl mx-auto w-full px-6 flex-shrink-0">{header}</div>
              <SegmentedPanel value="agent" className="flex min-h-0 flex-1 flex-col">
                <EntityAgentView
                  entityType="note"
                  entityId={note.id}
                  chat={chat}
                  onOpenDocument={() => setView('editor')}
                />
              </SegmentedPanel>
            </div>
          ) : (
            <>
              <div className="flex-1 overflow-y-auto min-w-0">
                <div className="max-w-3xl mx-auto px-6">
                  {header}
                  <SegmentedPanel value="editor" className="contents">
                    {note && shared ? (
                      <div className="-mx-4 md:-mx-12">
                        <SharedNoteBody note={note} />
                      </div>
                    ) : note ? (
                      <>
                        <EntityChangeBanner entityType="note" entityId={note.id} />
                        <div className="pt-6 flex items-center gap-2">
                          <NoteKindHeading kind={note.kind} />
                          <span className="text-muted-foreground/30">&middot;</span>
                          <AreaSelect value={note.areaId} onChange={handleAreaChange} />
                        </div>
                        <div className="pb-16">
                          <NoteEditor
                            key={note.id}
                            title={note.title ?? ''}
                            body={note.body}
                            onTitleChange={handleTitleChange}
                            onBodyChange={handleBodyChange}
                            onAttachment={handleAttachment}
                            foldedHeadings={note.foldedHeadings ?? []}
                            onFoldedHeadingsChange={handleFoldedHeadingsChange}
                            autoFocusTitle={!note.title && note.body.trim().length === 0}
                            disabled={aiBusy}
                            hideFooter
                            metadata={
                              <p className="text-[10px] text-muted-foreground/50 mt-1">
                                Created{' '}
                                {new Date(note.createdAt).toLocaleDateString('en-US', {
                                  month: 'short',
                                  day: 'numeric',
                                  year: 'numeric',
                                })}
                                {note.updatedAt !== note.createdAt && (
                                  <>
                                    {' '}
                                    &middot; Edited{' '}
                                    {new Date(note.updatedAt).toLocaleDateString('en-US', {
                                      month: 'short',
                                      day: 'numeric',
                                      year: 'numeric',
                                    })}
                                  </>
                                )}
                                <>
                                  {' '}
                                  &middot; {wordCount} words &middot; {charCount} chars
                                </>
                              </p>
                            }
                          />
                        </div>
                      </>
                    ) : (
                      <div className="flex items-center justify-center h-64 text-muted-foreground text-sm">
                        Loading...
                      </div>
                    )}
                  </SegmentedPanel>
                </div>
              </div>

              {!shared && (
                <SlideoutChat slideoutWidth={9999} contextLabel="this note" chat={chat} disabled={!note} />
              )}
            </>
          )}
        </div>
      </div>
    </SegmentedRoot>
  );
}

export default function NotePage(props: Parameters<typeof NotePageContent>[0]) {
  const { id } = use(props.params);
  return <HomeBoundary><EntityPageBoundary kind="note" id={id}><NotePageContent {...props} /></EntityPageBoundary></HomeBoundary>;
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, NotebookText, Plus } from 'lucide-react';
import type { EntityFrame } from '@/components/entities/entity-pane';
import { NotePane } from '@/components/notes/note-pane';
import { Button } from '@/components/system/button';
import { TaskPane } from '@/components/tasks/task-pane';
import { HOTKEYS, matchesHotkey } from '@/constants/commands';
import { useDashboard } from '@/contexts/dashboard-context';
import { useDragResize } from '@/hooks/use-drag-resize';
import { useElementWidth } from '@/hooks/use-element-width';
import { useCreateNote } from '@/hooks/use-notes';
import { useCreateTask } from '@/hooks/use-tasks';
import { documentsView } from '@/lib/client/active-view';
import { closeDocumentTab, closeOtherDocumentTabs, documentKey, showDocumentTab, useDocumentTabs } from '@/lib/client/document-tabs';
import { useWindowChoice } from '@/lib/client/window-state';
import { cn } from '@/lib/utils';
import type { DocumentRef } from '@/types/dashboard';
import { DocumentList, type DocumentKind } from './document-list';
import { DocumentTabsBar } from './document-tabs-bar';

/** Narrower than this, the list opens over the document instead of beside it. */
const LIST_BESIDE = 760;
/**
 * Tabs whose text stays as you left it (where you were in it, what undo takes
 * back) while another shows. One left longer opens again from the top.
 */
const KEPT_OPEN = 8;

/**
 * Notes & tasks (docs/multi-window.md): the list on the left, what you have
 * open as tabs across the top, and one of them below. The address names the one
 * showing, so a window can stay here, and Back returns to the last one. Every
 * link, search result and row opens as a tab, and what's already open is shown
 * rather than opened twice.
 */
export function DocumentsPage({ doc }: { doc: DocumentRef | null }) {
  const { setActiveView } = useDashboard();
  const { tabs } = useDocumentTabs();
  const [measure, width] = useElementWidth<HTMLDivElement>();
  const [kind, setKind] = useWindowChoice('ri.documents.list', 'note');
  const [area, setArea] = useWindowChoice('ri.documents.area', 'all');
  const [listChoice, setListChoice] = useWindowChoice('ri.documents.listOpen', '1');
  const [listOver, setListOver] = useState(false);
  const list = useDragResize({ edge: 'right', min: 200, max: 420, defaultSize: 260, storageKey: 'ri.documents.listWidth' });
  const createNote = useCreateNote();
  const createTask = useCreateTask();

  const key = doc && documentKey(doc);
  useEffect(() => { if (doc) showDocumentTab(doc); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- `key` is the document.

  // The tabs shown lately, newest first. Set while rendering, so the one just
  // picked is there at once.
  const [lately, setLately] = useState<readonly string[]>([]);
  if (key && lately[0] !== key) setLately([key, ...lately.filter((entry) => entry !== key)].slice(0, KEPT_OPEN));
  const open = doc && !tabs.some((tab) => documentKey(tab) === key) ? [...tabs, doc] : tabs;
  // In an order of their own, so moving a tab never moves its text about.
  const kept = open.filter((tab) => documentKey(tab) === key || lately.includes(documentKey(tab)))
    .sort((a, b) => documentKey(a).localeCompare(documentKey(b)));

  const show = useCallback((next: DocumentRef | null, replace = false) => {
    setListOver(false);
    setActiveView(documentsView(next ?? undefined), { replace });
  }, [setActiveView]);
  const close = useCallback((closing: DocumentRef) => {
    const next = closeDocumentTab(closing);
    // In place of the closed one, which Back would only open again.
    if (documentKey(closing) === key) show(next, true);
  }, [key, show]);
  const closeOthers = (keep: DocumentRef) => {
    closeOtherDocumentTabs(keep);
    if (documentKey(keep) !== key) show(keep, true);
  };

  const creating = createNote.isPending || createTask.isPending;
  const areaId = area === 'all' ? {} : { areaId: area };
  const createHere = () => {
    if (kind === 'task') createTask.mutate({ title: ' ', rawInput: ' ', ...areaId }, { onSuccess: ({ id }) => show({ type: 'task', id }) });
    else createNote.mutate({ body: ' ', ...areaId }, { onSuccess: ({ id }) => show({ type: 'note', id }) });
  };

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !doc) return;
      // Something open over the page has these keys first.
      if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="alertdialog"]')) return;
      // Escape leaves a title. It never leaves the page, where tabs close on a key of their own.
      if (event.key === 'Escape' && event.target instanceof HTMLTextAreaElement) { event.target.blur(); return; }
      if (matchesHotkey(event, HOTKEYS.closeTab)) {
        event.preventDefault();
        close(doc);
        return;
      }
      const step = matchesHotkey(event, HOTKEYS.nextTab) ? 1 : matchesHotkey(event, HOTKEYS.previousTab) ? -1 : 0;
      if (!step || tabs.length < 2) return;
      event.preventDefault();
      const at = tabs.findIndex((tab) => documentKey(tab) === key);
      show(tabs[(at + step + tabs.length) % tabs.length]);
    };
    document.addEventListener('keydown', keydown);
    return () => document.removeEventListener('keydown', keydown);
  }, [doc, key, tabs, close, show]);

  const beside = (width ?? LIST_BESIDE) >= LIST_BESIDE;
  const listOpen = beside ? listChoice === '1' : listOver;
  const room = (width ?? 0) - (beside && listOpen ? list.size : 0);
  const newLabel = kind === 'task' ? 'New task' : 'New note';

  return (
    <div ref={measure} className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background">
      {listOpen && (
        <>
          {/* Over the document, a click outside puts the list away. */}
          {!beside && <div aria-hidden className="absolute inset-0 top-9 z-10 bg-background/60" onClick={() => setListOver(false)} />}
          <div className={cn('flex shrink-0', !beside && 'absolute bottom-0 left-0 top-9 z-20 border-t border-border shadow-lg')}
            style={{ width: beside ? list.size : Math.min(list.size, (width ?? list.size) - 48) }}>
            <DocumentList kind={kind === 'task' ? 'task' : 'note'} onKindChange={(next: DocumentKind) => setKind(next)} area={area} onAreaChange={setArea}
              showing={doc} onOpen={(next) => show(next)} className="min-w-0 flex-1" />
            <div onPointerDown={list.handleResizeStart} style={{ touchAction: 'none' }}
              className={cn('relative w-px shrink-0 cursor-col-resize bg-border transition-colors hover:bg-primary/40', list.isResizing && 'bg-primary/40')}>
              <div className="absolute inset-y-0 -left-1 -right-1" />
            </div>
          </div>
        </>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <DocumentTabsBar tabs={open} showing={doc} onShow={(next) => { if (documentKey(next) !== key) show(next); }} onClose={close} onCloseOthers={closeOthers}
          listOpen={listOpen} onToggleList={() => { if (beside) setListChoice(listOpen ? '0' : '1'); else setListOver(!listOver); }}
          newLabel={newLabel} onNew={createHere} creating={creating} />
        {kept.map((tab) => {
          const showing = documentKey(tab) === key;
          return (
            <div key={documentKey(tab)} data-document={documentKey(tab)} hidden={!showing} inert={!showing} className={cn('min-h-0 flex-1 flex-col', showing ? 'flex' : 'hidden')}>
              <Document doc={tab} frame={{ width: room, page: true, behind: !showing, onDone: () => close(tab) }} />
            </div>
          );
        })}
        {!doc && (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-muted-foreground">
            <NotebookText size={22} className="opacity-40" />
            <p className="text-sm">Pick a note or task to open it here.</p>
            <Button size="sm" variant="secondary" onClick={createHere} disabled={creating}><Plus /> {newLabel}</Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** A note or task filling a phone, which has no tabs. Back returns to where you were. */
export function PhoneDocument({ doc }: { doc: DocumentRef }) {
  const { goHome } = useDashboard();
  const [measure, width] = useElementWidth<HTMLDivElement>();
  const back = useCallback(() => {
    if (window.history.length > 1) window.history.back();
    else goHome();
  }, [goHome]);
  return (
    <div ref={measure} className="flex min-h-0 flex-1 flex-col bg-background">
      <Document key={documentKey(doc)} doc={doc} frame={{
        width: width ?? 0, page: true, onDone: back,
        nav: <Button onClick={back} aria-label="Back" variant="ghost" size="sm" className="flex items-center gap-1.5"><ChevronLeft size={16} /> Back</Button>,
      }} />
    </div>
  );
}

function Document({ doc, frame }: { doc: DocumentRef; frame: EntityFrame }) {
  return doc.type === 'note' ? <NotePane noteId={doc.id} frame={frame} /> : <TaskPane taskId={doc.id} frame={frame} />;
}

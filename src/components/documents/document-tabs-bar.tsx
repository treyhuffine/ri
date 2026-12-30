'use client';

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { AppWindow, File, FileText, ListTodo, PanelLeftClose, PanelLeftOpen, Plus, X } from 'lucide-react';
import { DndContext, KeyboardSensor, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, horizontalListSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { PointMenu, type MenuPoint } from '@/components/shared/point-menu';
import { openWindowLabel } from '@/components/shared/window-links';
import { IconButton } from '@/components/system/icon-button';
import { MenuAction } from '@/components/system/menu-action';
import { Tip } from '@/components/ui/tip';
import { HOTKEYS } from '@/constants/commands';
import { usePendingDocument } from '@/hooks/use-document-autosave';
import { useNote } from '@/hooks/use-notes';
import { useTask } from '@/hooks/use-tasks';
import { documentsView, viewHref } from '@/lib/client/active-view';
import { documentKey, moveDocumentTab } from '@/lib/client/document-tabs';
import { canOpenWindow, openWindow } from '@/lib/client/open-window';
import { noteLabel } from '@/lib/notes/label';
import { cn } from '@/lib/utils';
import type { DocumentRef } from '@/types/dashboard';

interface TabsProps {
  tabs: readonly DocumentRef[];
  showing: DocumentRef | null;
  onShow: (doc: DocumentRef) => void;
  onClose: (doc: DocumentRef) => void;
  onCloseOthers: (doc: DocumentRef) => void;
}

/** The open notes and tasks, across the top of the page. Drag one to move it, middle-click or × closes it. */
export function DocumentTabsBar({ tabs, showing, onShow, onClose, onCloseOthers, listOpen, onToggleList, newLabel, onNew, creating }: TabsProps & {
  listOpen: boolean;
  onToggleList: () => void;
  newLabel: string;
  onNew: () => void;
  creating: boolean;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const [menu, setMenu] = useState<(MenuPoint & { doc: DocumentRef }) | null>(null);
  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const next = { left: el.scrollLeft > 1, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 };
    setEdges((now) => now.left === next.left && now.right === next.right ? now : next);
  }, []);
  const shown = showing && documentKey(showing);
  useEffect(() => {
    scroller.current?.querySelector('[data-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    measure();
  }, [shown, tabs, measure]);
  useEffect(() => {
    if (!scroller.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller.current);
    return () => observer.disconnect();
  }, [measure]);
  const sensors = useSensors(
    // A small drag moves the tab, a click still shows it.
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const keys = tabs.map(documentKey);
  return (
    <div data-slot="document-tabs" className="flex h-9 shrink-0 items-center gap-1 border-b border-border bg-background px-1.5">
      <IconButton type="button" label={listOpen ? 'Hide list' : 'Show list'} size="xs" variant="ghost" onClick={onToggleList} aria-expanded={listOpen}>
        {listOpen ? <PanelLeftClose /> : <PanelLeftOpen />}
      </IconButton>
      <div ref={scroller} onScroll={measure} role="group" aria-label="Open notes and tasks"
        className="no-scrollbar flex min-w-0 shrink items-center gap-0.5 overflow-x-auto" style={fade(edges)}>
        <DndContext id="document-tabs" sensors={sensors} collisionDetection={closestCenter}
          onDragEnd={({ active, over }) => { if (over && active.id !== over.id) moveDocumentTab(String(active.id), String(over.id)); }}>
          <SortableContext items={keys} strategy={horizontalListSortingStrategy}>
            {tabs.map((doc) => {
              const props = {
                doc, current: documentKey(doc) === shown, onShow: () => onShow(doc), onClose: () => onClose(doc),
                onMenu: (point: MenuPoint) => setMenu({ ...point, doc }),
              };
              return doc.type === 'note' ? <NoteTab key={documentKey(doc)} {...props} /> : <TaskTab key={documentKey(doc)} {...props} />;
            })}
          </SortableContext>
        </DndContext>
      </div>
      <IconButton type="button" label={newLabel} size="xs" variant="ghost" onClick={onNew} disabled={creating}><Plus /></IconButton>
      <PointMenu at={menu} onClose={() => setMenu(null)} label="Tab">
        <MenuAction kind="menu" onSelect={() => { if (menu) onClose(menu.doc); }}><X size={12} /> Close</MenuAction>
        {tabs.length > 1 && <MenuAction kind="menu" onSelect={() => { if (menu) onCloseOthers(menu.doc); }}><X size={12} /> Close other tabs</MenuAction>}
        {canOpenWindow() && <MenuAction kind="menu" onSelect={() => { if (menu) openWindow(viewHref(documentsView(menu.doc))); }}><AppWindow size={12} /> {openWindowLabel()}</MenuAction>}
      </PointMenu>
    </div>
  );
}

interface TabProps { doc: DocumentRef; current: boolean; onShow: () => void; onClose: () => void; onMenu: (point: MenuPoint) => void }

/** Named as it's typed, before the save. */
function NoteTab(props: TabProps) {
  const { data } = useNote(props.doc.id);
  const note = usePendingDocument('notes', props.doc.id, data);
  return <Tab {...props} title={note ? noteLabel(note.title, note.body) : 'Note'} icon={note?.body.trim() ? FileText : File} />;
}
function TaskTab(props: TabProps) {
  const { data } = useTask(props.doc.id);
  const task = usePendingDocument('tasks', props.doc.id, data);
  return <Tab {...props} title={task ? task.title.trim() || 'Untitled task' : 'Task'} icon={ListTodo} done={task?.status === 'done'} />;
}

function Tab({ doc, current, onShow, onClose, onMenu, title, icon: Icon, done = false }: TabProps & { title: string; icon: typeof File; done?: boolean }) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: documentKey(doc) });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-slot="document-tab"
      data-current={current || undefined}
      onContextMenu={(event) => { event.preventDefault(); onMenu({ x: event.clientX, y: event.clientY }); }}
      // The middle button closes a tab, as everywhere with tabs.
      onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); onClose(); } }}
      onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
      className={cn(
        'group flex h-7 shrink-0 items-center rounded transition-colors',
        current ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
        isDragging && 'z-10 opacity-60 shadow-lg',
      )}
    >
      <Tip label={title} onlyWhenTextHidden>
        <button type="button" aria-current={current ? 'page' : undefined} onClick={onShow} {...listeners}
          className="flex h-full min-w-0 touch-manipulation items-center gap-1.5 pl-2 pr-1 text-[12px] font-medium">
          <Icon size={12} className="shrink-0 opacity-60" />
          <span className={cn('max-w-[11rem] truncate', done && 'line-through')}>{title}</span>
        </button>
      </Tip>
      <IconButton type="button" label={`Close ${title}`} tooltip="Close tab" shortcut={current && typeof window !== 'undefined' && window.riDesktop ? HOTKEYS.closeTab.label : undefined}
        size="xs" focus="inside" variant="ghost" onClick={onClose} reveal={!current} className="mr-1"><X /></IconButton>
    </div>
  );
}

/** Tabs run under a soft edge where there are more. */
function fade({ left, right }: { left: boolean; right: boolean }): CSSProperties | undefined {
  if (!left && !right) return undefined;
  const mask = `linear-gradient(to right, ${left ? 'transparent 0, #000 28px' : '#000 0'}, ${right ? '#000 calc(100% - 28px), transparent 100%' : '#000 100%'})`;
  return { maskImage: mask, WebkitMaskImage: mask };
}

'use client';

import { useDeferredValue, useRef, useState, type ReactNode } from 'react';
import { ExternalLink, FileText, Filter, ListTodo, Loader2, Search, X } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { CompletionControl } from '@/components/tasks/completion-control';
import { NoteIcon } from '@/components/shared/note-icon';
import { ToolbarActiveDot } from '@/components/shared/list-toolbar';
import { ChipButton } from '@/components/system/chip-button';
import { Field } from '@/components/system/field';
import { IconButton } from '@/components/system/icon-button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/system/menu';
import { MenuAction } from '@/components/system/menu-action';
import { SegmentedControl } from '@/components/system/segmented-control';
import { Tip } from '@/components/ui/tip';
import { useAreas } from '@/hooks/use-areas';
import { useNotes } from '@/hooks/use-notes';
import { useSearch } from '@/hooks/use-search';
import { useTaskLifecycle } from '@/hooks/use-task-lifecycle';
import { useTasks } from '@/hooks/use-tasks';
import { opensInWindow } from '@/lib/client/open-window';
import { calendarDaysUntil, formatLocalDate } from '@/lib/dates';
import { noteLabel } from '@/lib/notes/label';
import { ACTIVE_STATUSES, TASK_LANES } from '@/lib/tasks/lanes';
import type { TaskStatus } from '@/lib/tasks/lifecycle';
import { cn } from '@/lib/utils';
import type { DocumentRef } from '@/types/dashboard';

export type DocumentKind = DocumentRef['type'];

interface NoteItem { type: 'note'; id: string; title: string; body: string | null; link: boolean }
interface TaskItem { type: 'task'; id: string; title: string; status: TaskStatus; deadline: string | null }
type Row = { type: 'heading'; id: string; title: string; count: number } | NoteItem | TaskItem;

const ROW_HEIGHT = 30;

/**
 * The Notes & tasks page's list: slim rows, one kind at a time, narrowed by an
 * area or by words anywhere in the text. A row opens as a tab.
 */
export function DocumentList({ kind, onKindChange, area, onAreaChange, showing, onOpen, className }: {
  kind: DocumentKind;
  onKindChange: (kind: DocumentKind) => void;
  /** An area's id, or `all`. */
  area: string;
  onAreaChange: (area: string) => void;
  showing: DocumentRef | null;
  onOpen: (doc: DocumentRef) => void;
  className?: string;
}) {
  const [query, setQuery] = useState('');
  const { data: areas } = useAreas();
  // An area deleted since stops narrowing, rather than hiding everything.
  const areaName = areas?.find((entry) => entry.id === area)?.name;
  const areaId = area !== 'all' && (!areas || areaName) ? area : null;
  const words = query.trim();

  return (
    <div data-slot="document-list" className={cn('flex min-h-0 flex-col bg-background', className)}>
      <div className="flex shrink-0 flex-col gap-1.5 px-2 pt-2 pb-1.5">
        <SegmentedControl<DocumentKind>
          mode="choice"
          ariaLabel="List"
          stretch
          value={kind}
          onChange={onKindChange}
          options={[{ value: 'note', label: 'Notes', icon: <FileText /> }, { value: 'task', label: 'Tasks', icon: <ListTodo /> }]}
        />
        <div className="flex items-center gap-1">
          <Field
            type="search"
            aria-label={kind === 'note' ? 'Search notes' : 'Search tasks'}
            placeholder={kind === 'note' ? 'Search notes' : 'Search tasks'}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape' && query) { event.preventDefault(); setQuery(''); } }}
            leading={<Search />}
            trailing={query ? <IconButton type="button" label="Clear search" size="xs" variant="ghost" onClick={() => setQuery('')}><X /></IconButton> : undefined}
            size="sm"
            className="min-w-0 flex-1"
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Tip label={areaName ?? 'Filter by area'}>
                <ChipButton type="button" variant="ghost" size="compact" pressed={!!areaId} aria-label={areaName ? `Area: ${areaName}` : 'Filter by area'}>
                  <Filter className="size-3.5 shrink-0" />
                  {areaId && <ToolbarActiveDot />}
                </ChipButton>
              </Tip>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuLabel>Area</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={areaId ?? 'all'} onValueChange={onAreaChange}>
                <DropdownMenuRadioItem value="all">All areas</DropdownMenuRadioItem>
                {areas?.map((entry) => <DropdownMenuRadioItem key={entry.id} value={entry.id}>{entry.name}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {words
        ? <Found key={kind} kind={kind} words={words} areaId={areaId} showing={showing} onOpen={onOpen} />
        : kind === 'note'
          ? <Notes areaId={areaId} showing={showing} onOpen={onOpen} />
          : <Tasks areaId={areaId} showing={showing} onOpen={onOpen} />}
    </div>
  );
}

interface ListProps { areaId: string | null; showing: DocumentRef | null; onOpen: (doc: DocumentRef) => void }

/** Every note not archived, the last changed first. */
function Notes({ areaId, ...props }: ListProps) {
  const { data, isLoading, error } = useNotes({ status: 'active', ...(areaId ? { areaId } : {}), orderBy: 'updatedAt' });
  const rows = data?.map((note): Row => ({
    type: 'note', id: note.id, title: noteLabel(note.title, note.bodyExcerpt), body: note.bodyExcerpt, link: !!note.url,
  }));
  return <Rows {...props} rows={rows} loading={isLoading} failed={!!error} empty={areaId ? 'No notes in this area.' : 'No notes yet.'} />;
}

/** The tasks still open, by status and in their own order. */
function Tasks({ areaId, ...props }: ListProps) {
  const { data, isLoading, error } = useTasks({ status: ACTIVE_STATUSES, ...(areaId ? { areaId } : {}), orderBy: 'sortKey' });
  const rows = data && TASK_LANES.flatMap((lane): Row[] => {
    const tasks = data.filter((task) => task.status === lane.status);
    return tasks.length ? [
      { type: 'heading', id: lane.key, title: lane.label, count: tasks.length },
      ...tasks.map((task): Row => ({ type: 'task', id: task.id, title: task.title.trim() || 'Untitled task', status: task.status, deadline: task.hardDeadline })),
    ] : [];
  });
  return <Rows {...props} rows={rows} loading={isLoading} failed={!!error} empty={areaId ? 'No open tasks in this area.' : 'No open tasks.'} />;
}

/** The same search as ⌘K, one kind of record at a time. Done tasks are found too, archived ones aren't. */
function Found({ kind, words, areaId, ...props }: ListProps & { kind: DocumentKind; words: string }) {
  const deferred = useDeferredValue(words);
  const { data, isFetching, error } = useSearch(deferred, undefined, undefined, kind);
  const rows = data?.flatMap((hit): Row[] => {
    if (hit.entityType !== kind || hit.status === 'archived' || (areaId && hit.areaId !== areaId)) return [];
    if (hit.entityType === 'note') return [{ type: 'note', id: hit.id, title: noteLabel(hit.title, hit.body), body: hit.body, link: !!hit.url }];
    if (hit.entityType === 'task') return [{ type: 'task', id: hit.id, title: hit.title.trim() || 'Untitled task', status: hit.status, deadline: hit.hardDeadline }];
    return [];
  });
  const searching = isFetching || deferred !== words;
  return <Rows {...props} rows={rows?.length || !searching ? rows : undefined} loading={searching} failed={!!error}
    empty={kind === 'note' ? 'No notes match.' : 'No tasks match.'} />;
}

function Rows({ rows, loading, failed, empty, showing, onOpen }: Omit<ListProps, 'areaId'> & {
  rows: Row[] | undefined;
  loading: boolean;
  failed: boolean;
  empty: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const lifecycle = useTaskLifecycle();
  // eslint-disable-next-line react-hooks/incompatible-library -- Virtual rows are drawn here and passed nowhere.
  const virtualizer = useVirtualizer({
    count: rows?.length ?? 0,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
    getItemKey: (index) => rows?.[index] ? `${rows[index].type}:${rows[index].id}` : index,
  });
  let message: ReactNode = null;
  if (!rows && loading) message = <Loader2 size={16} className="animate-spin" />;
  else if (!rows && failed) message = 'This list could not be loaded.';
  else if (rows?.length === 0) message = empty;

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
      {message && <div className="flex h-24 items-center justify-center text-center text-[11px] text-muted-foreground">{message}</div>}
      {!!rows?.length && (
        <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map(({ index, start, key }) => {
            const row = rows[index];
            return (
              <div key={key} className="absolute inset-x-0 top-0" style={{ height: ROW_HEIGHT, transform: `translateY(${start}px)` }}>
                {row.type === 'heading' ? (
                  <div className="flex h-full items-end gap-1.5 px-2 pb-1 text-[10.5px] font-semibold text-muted-foreground/80">
                    {row.title}<span className="font-normal tabular-nums">{row.count}</span>
                  </div>
                ) : (
                  <DocumentRow row={row} selected={showing?.type === row.type && showing.id === row.id} onOpen={onOpen}
                    onToggle={() => { if (row.type === 'task') lifecycle.toggle(row.id, row.status); }} />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function DocumentRow({ row, selected, onOpen, onToggle }: { row: NoteItem | TaskItem; selected: boolean; onOpen: (doc: DocumentRef) => void; onToggle: () => void }) {
  const doc: DocumentRef = { type: row.type, id: row.id };
  const late = row.type === 'task' && row.status !== 'done' ? calendarDaysUntil(row.deadline) : null;
  return (
    <div className="relative flex h-[28px] items-stretch" {...opensInWindow({ kind: 'documents', doc })}>
      <Tip label={row.title} onlyWhenTextHidden side="right">
        <MenuAction type="button" density="compact" selected={selected} aria-current={selected ? 'page' : undefined} onClick={() => onOpen(doc)}
          className="flex w-full items-center gap-2 text-left">
          {row.type === 'note'
            ? row.link ? <ExternalLink size={13} className="shrink-0 text-muted-foreground/60" /> : <NoteIcon body={row.body} size={13} className="shrink-0 text-muted-foreground/60" />
            // The circle sits over this gap. A button can't hold another.
            : <span aria-hidden className="w-4 shrink-0" />}
          <span className={cn('min-w-0 flex-1 truncate', row.type === 'task' && row.status === 'done' && 'text-muted-foreground line-through')}>{row.title}</span>
          {row.type === 'task' && row.deadline && row.status !== 'done' && (
            <span className={cn('shrink-0 text-[10px] tabular-nums text-muted-foreground', late !== null && late < 0 && 'text-destructive')}>
              {late === 0 ? 'Today' : formatLocalDate(row.deadline, { month: 'short', day: 'numeric' })}
            </span>
          )}
        </MenuAction>
      </Tip>
      {row.type === 'task' && <CompletionControl status={row.status} onToggle={onToggle} className="absolute left-2.5 top-1.5" />}
    </div>
  );
}

'use client';
import { MetaItem } from '@/components/system/meta';

import { Button } from '@/components/system/button';
import { TextArea } from '@/components/system/text-area';

import { useCallback, useEffect, useRef, type ComponentProps, type ReactNode } from 'react';
import { ChevronLeft } from 'lucide-react';
import { TaskDateField } from './task-date-field';
import { RichEditor } from '@/components/editor/rich-editor';
import { AreaSelect } from '@/components/shared/area-select';
import { LifecycleStatusControl } from './lifecycle-status-control';
import { useAutosizeTextarea } from '@/hooks/use-autosize-textarea';
import type { TaskRecord } from '@/db/types';

/** The task a subtask belongs to, above its title. */
export function ParentTaskButton({ title, onOpen }: { title: string; onOpen: () => void }) {
  return <Button onClick={onOpen} variant="ghost" size="sm" className="mt-1 flex max-w-full items-center gap-1">
    <ChevronLeft size={12} /><span className="max-w-[300px] truncate leading-normal">{title}</span>
  </Button>;
}

/** Common task document. Audiences and private planning are contextual slots. */
export function TaskDocument({ task, onTitleChange, onAreaChange, onDeadlineChange, properties, afterProperties, breadcrumb, notice, footer, bodyEditor, bodyKey, areaControl, bodyContent }: {
  task: TaskRecord;
  onTitleChange: (title: string) => void;
  onAreaChange: (id: string | null) => void;
  onDeadlineChange: (date: string | null) => void;
  properties?: ReactNode;
  afterProperties?: ReactNode;
  breadcrumb?: ReactNode;
  notice?: ReactNode;
  footer?: ReactNode;
  bodyEditor?: ComponentProps<typeof RichEditor>;
  bodyContent?: ReactNode;
  bodyKey?: string | number;
  areaControl?: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const { ref: attachTitle, resize } = useAutosizeTextarea();
  const empty = !task.title.trim() && !task.body;
  const showTitle = useCallback(() => {
    const element = root.current?.querySelector<HTMLTextAreaElement>('[data-entity-title]');
    if (!element) return;
    if (element.value.trim() !== task.title.trim()) element.value = task.title.trim() ? task.title : '';
    resize();
  }, [task.title, resize]);
  // A new title waits while this one is being typed in, and shows on leaving
  // it. One clicked into in a window someone has since left follows along.
  useEffect(() => {
    if (document.activeElement?.matches('[data-entity-title]') && root.current?.contains(document.activeElement) && document.hasFocus()) return;
    showTitle();
  }, [showTitle]);
  useEffect(() => {
    if (!empty) return;
    const frame = requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[data-entity-title]')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [task.id, empty]);
  return (
    <div ref={root} className="min-w-0 space-y-0">
      <div className="px-4 pt-4 md:px-12">
        <div data-slot="entity-kind" className="flex items-center gap-2 text-xs">
          <MetaItem kind="entity">{task.parentId ? 'Subtask' : 'Task'}</MetaItem>
          <span className="text-muted-foreground/30">·</span>
          {areaControl ?? <AreaSelect value={task.areaId} onChange={onAreaChange} />}
        </div>
        {breadcrumb}
      </div>
      <div className="px-4 pt-1 md:px-12">
        <TextArea
          ref={attachTitle}
          data-entity-title
          aria-label="Task title"
          placeholder="Task title"
          defaultValue={empty ? '' : task.title}
          rows={1}
          disabled={bodyEditor?.editable === false}
          className="w-full"
          onInput={(event) => {
            resize();
            onTitleChange(event.currentTarget.value.trim() || ' ');
          }}
          onBlur={showTitle}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            if (event.metaKey || event.ctrlKey) return;
            root.current?.querySelector<HTMLElement>('.rich-editor-body')?.focus();
          }}
          purpose="title"
          titleSize="entity"
          completed={task.status === 'done'}
          autoSize
        />
        <p className="mt-1 text-[10px] text-muted-foreground/50">Created {new Date(task.createdAt).toLocaleDateString()}{task.updatedAt !== task.createdAt && <> · Edited {new Date(task.updatedAt).toLocaleDateString()}</>}{task.completedAt && <> · Completed {new Date(task.completedAt).toLocaleDateString()}</>}</p>
      </div>
      <div className="px-4 pb-2 pt-4 md:px-12">
        <div data-slot="properties" className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-6 gap-y-2 border-b border-border pb-4 text-xs">
          <span className="font-medium text-muted-foreground">Status</span>
          <LifecycleStatusControl taskId={task.id} status={task.status} className="-ml-1.5" />
          <span className="font-medium text-muted-foreground">Deadline</span>
          <TaskDateField label="Deadline" value={task.hardDeadline} onChange={onDeadlineChange} highlightOverdue={task.status !== 'done'} />
          {properties}
        </div>
        {notice}
      </div>
      {afterProperties}
      <div className="task-slideout-editor px-4 pb-8 pt-2 md:px-12">{bodyContent ?? (bodyEditor ? <RichEditor key={bodyKey ?? task.id} {...bodyEditor} /> : null)}</div>
      {footer}
    </div>
  );
}

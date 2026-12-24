'use client';
import { useState } from 'react';
import { MetaItem } from '@/components/system/meta';
import { Button } from '@/components/system/button';
import { MenuAction } from '@/components/system/menu-action';
import { Sheet, SheetContent, SheetTitle } from '@/components/system/sheet';
import { StatusShelfPill } from '@/components/chat-ui/mobile-status-shelf';

import { useWorkNavigation } from '@/contexts/work-context';
import { trpc } from '@/lib/trpc/client';

import { useQuery } from '@tanstack/react-query';
import { ChevronRight, ListTodo } from 'lucide-react';
import { Tip } from '@/components/ui/tip';

/**
 * "Working on" — the tasks an execution is associated with, shown in the header
 * so the link is obvious the moment the workstream opens. An execution can work
 * SEVERAL tasks (the many-to-many model), so this lists each non-terminal one as
 * a clickable chip. Taskless quick work, or an execution whose tasks are all
 * finished, shows nothing.
 */
export function ExecutionTaskChips({
  executionId,
  presentation = 'row',
}: {
  executionId: string;
  /** Phone layout renders a single compact pill on the status shelf instead of a header row. */
  presentation?: 'row' | 'pill';
}) {
  const { openTask } = useWorkNavigation();
  const [open, setOpen] = useState(false);
  const { data } = useQuery({
    ...trpc.executions.tasksGet.queryOptions({ params: { id: executionId } }),
    staleTime: 10_000,
    refetchInterval: 20_000,
  });

  const active = (data ?? []).filter((t) => t.status !== 'done' && t.status !== 'archived');
  if (active.length === 0) return null;

  if (presentation === 'pill') {
    const single = active.length === 1 ? active[0] : null;
    if (single) {
      return (
        <StatusShelfPill
          onClick={() => openTask(single.id)}
          aria-label={`Open task: ${single.title || 'Untitled'}`}
        >
          <ListTodo size={12} aria-hidden />
          {single.status === 'in_progress' && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-working" />}
          <span className="max-w-[9rem] truncate">{single.title || 'Untitled'}</span>
        </StatusShelfPill>
      );
    }
    return (
      <>
        <StatusShelfPill
          onClick={() => setOpen(true)}
          aria-label={`Working on ${active.length} tasks`}
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          <ListTodo size={12} aria-hidden />
          <span>{active.length} tasks</span>
        </StatusShelfPill>
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent side="bottom" showCloseButton={false} padding="md" className="space-y-2">
            <SheetTitle className="sr-only">Linked tasks</SheetTitle>
            <div aria-hidden className="mx-auto mb-2 h-1 w-9 rounded-full bg-muted-foreground/30" />
            <div className="border-b border-border pb-2 text-[15px] font-semibold text-foreground">
              Working on
            </div>
            <div className="space-y-1">
              {active.map((t) => (
                <MenuAction
                  key={t.id}
                  type="button"
                  size="touch"
                  onClick={() => {
                    setOpen(false);
                    openTask(t.id);
                  }}
                  className="flex w-full items-center gap-2.5 text-left"
                >
                  {t.status === 'in_progress' ? (
                    <span aria-hidden className="size-2 shrink-0 rounded-full bg-working" />
                  ) : (
                    <ListTodo size={14} className="shrink-0 text-muted-foreground" aria-hidden />
                  )}
                  <span className="min-w-0 flex-1 truncate font-medium">{t.title || 'Untitled'}</span>
                  <ChevronRight size={15} className="shrink-0 text-muted-foreground/70" aria-hidden />
                </MenuAction>
              ))}
            </div>
          </SheetContent>
        </Sheet>
      </>
    );
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-2 pb-1.5 pt-0.5">
      <MetaItem kind="context" className="inline-flex flex-shrink-0 items-center gap-1">
        <ListTodo size={11} aria-hidden />
        {active.length > 1 ? 'Working on' : 'Task'}
      </MetaItem>
      {active.map((t) => (
        <Tip key={t.id} label={t.title || 'Untitled'} onlyWhenTextHidden>
          <Button variant="secondary" size="xs"
            onClick={() => openTask(t.id)}

            data-status={t.status}
            className="inline-flex max-w-[16rem] items-center gap-1"
          >
              {t.status === 'in_progress' && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-working" />}
            <span className="truncate">{t.title || 'Untitled'}</span>
          </Button>
        </Tip>
      ))}
    </div>
  );
}

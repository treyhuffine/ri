'use client';

import { useCallback, useRef } from 'react';
import { Check, X } from 'lucide-react';
import { useDocumentChat } from '@/components/ai-elements/slideout-chat';
import { EntityChangeBanner } from '@/components/chat-ui/edits/entity-change-banner';
import { EntityActionsMenu } from '@/components/entities/entity-detail-header';
import { ENTITY_HEADER_LABEL } from '@/components/entities/entity-header';
import { EntityPane, type EntityFrame } from '@/components/entities/entity-pane';
import { useOptionalHomeContext } from '@/components/home/home-context';
import { removeFromMyWork } from '@/components/spaces/my-work';
import { MyWorkControl } from '@/components/spaces/my-work-control';
import { SharedTaskBody } from '@/components/spaces/shared-task-body';
import { Button } from '@/components/system/button';
import { useConfirm } from '@/components/system/confirm-dialog';
import { MenuAction } from '@/components/system/menu-action';
import { StartWithAgentButton } from '@/components/tasks/start-with-agent-button';
import { SaveStatus, useSharedBody } from '@/components/team/shared-body-editor';
import { TeamTaskAgentAction } from '@/components/team/team-task-agent-action';
import { TeamTaskDocument } from '@/components/team/team-task-document';
import { useWorkNavigation } from '@/contexts/work-context';
import type { Attachment } from '@/db/types';
import { useDocumentAutosave, useLiveText, usePendingDocument } from '@/hooks/use-document-autosave';
import { useTaskLifecycle } from '@/hooks/use-task-lifecycle';
import { useDeleteTask, useTask, useTaskViewed, useUpdateTask } from '@/hooks/use-tasks';
import { apiErrorStatus } from '@/lib/api/client';
import { PersonalTaskDocument } from './personal-task-document';

/** One task, wherever it shows (`EntityFrame`): the slide-over and a tab on the Notes & tasks page save it the same way. */
export function TaskPane({ taskId, frame }: { taskId: string | null; frame: EntityFrame }) {
  const { onDone } = frame;
  const home = useOptionalHomeContext();
  const team = home?.home.kind === 'team';
  const confirm = useConfirm();
  const { openTask } = useWorkNavigation();
  const { data: savedTask, error } = useTask(taskId);
  useTaskViewed(taskId, !team && !frame.behind);
  const task = usePendingDocument('tasks', taskId, savedTask);
  const { data: parentTask } = useTask(task?.parentId ?? null);
  const updateTask = useUpdateTask();
  const liveText = useLiveText('tasks', taskId);
  const autosave = useDocumentAutosave('tasks', taskId, savedTask, updateTask.mutateAsync);
  const deleteTask = useDeleteTask();
  const lifecycle = useTaskLifecycle();
  // A shared task (docs/homes-spec.md §9.4) has its own body: the team's
  // part and Only you. Its document chat stays off: its agent would be
  // writing the team's text.
  const shared = !!task?.sourceTeamId;
  const chat = useDocumentChat('task', task ?? null, !team && !shared);
  const sharedBody = useSharedBody('task', team ? savedTask : undefined);
  const aiBusy = chat.status === 'streaming' || chat.status === 'submitted';

  const pendingAttachments = useRef<Attachment[]>([]);
  const handleAttachment = useCallback((attachment: Attachment) => {
    pendingAttachments.current = [...pendingAttachments.current, attachment];
  }, []);
  const handleBodyChange = useCallback((markdown: string) => {
    const attachments = pendingAttachments.current;
    autosave({ body: markdown || null, ...(attachments.length > 0 ? { attachments } : {}) });
  }, [autosave]);
  const handleFoldedHeadingsChange = useCallback((foldedHeadings: string[]) => autosave({ foldedHeadings }), [autosave]);

  // Open subtasks and running work are confirmed by the server and asked about
  // by the lifecycle hooks' own dialogs, so every surface behaves the same.
  const handleComplete = () => { if (task) lifecycle.toggle(task.id, task.status); };
  const handleArchive = () => {
    if (!task) return;
    lifecycle.archive(task.id);
    onDone();
  };
  const handleDelete = async () => {
    if (!taskId) return;
    if (!team) {
      deleteTask.mutate(taskId);
      onDone();
      return;
    }
    if (!(await confirm({
      title: 'Delete this task for everyone?',
      description: 'It leaves the team for good. Archive keeps it findable.',
      confirmLabel: 'Delete',
      tone: 'destructive',
    }))) return;
    await deleteTask.mutateAsync(taskId);
    onDone();
  };

  const isDone = task?.status === 'done';
  const save = (patch: Parameters<typeof autosave>[0]) => { if (task) updateTask.mutate({ id: task.id, ...patch }); };
  return (
    <EntityPane doc={taskId ? { type: 'task', id: taskId } : null} frame={frame} record={task ?? null} gone={apiErrorStatus(error) === 404}
      shared={shared} team={team} chat={chat} onOpenTask={openTask}
      actions={<>
        {team && task && <>
          <SaveStatus status={sharedBody.status} />
          <MyWorkControl taskId={task.id} />
        </>}
        {task && task.status !== 'done' && task.status !== 'archived' &&
          (team ? <TeamTaskAgentAction task={task} /> : <StartWithAgentButton task={task} />)}
        {/* Complete or reopen only where it is the real action. Consider isn't
            committed work and Archived is history, so those change with the
            status control. */}
        {task && task.status !== 'consider' && task.status !== 'archived' && (
          <Button onClick={handleComplete} aria-label={isDone ? 'Completed' : 'Complete'} variant="secondary" size="sm" pressed={isDone}
            className="inline-flex shrink-0 items-center gap-1.5">
            <Check size={12} />
            <span className={ENTITY_HEADER_LABEL}>{isDone ? 'Completed' : 'Complete'}</span>
          </Button>
        )}
        <EntityActionsMenu
          record={task && { kind: 'task', id: task.id, title: task.title }}
          onArchive={handleArchive}
          onDelete={shared || (team && !home?.capabilities.deletePermanently) ? undefined : () => void handleDelete()}
          deleteLabel={team ? 'Delete for everyone' : 'Delete'}
          archiveLabel={shared ? 'Archive for the team' : 'Archive'}
        >
          {shared && task?.source?.addedAt && task.sourceTeamId && task.sourceTaskId && (
            <MenuAction kind="menu" onSelect={() => void removeFromMyWork(task.sourceTeamId!, task.sourceTaskId!).then(onDone)}>
              <X size={12} /> Remove from my work
            </MenuAction>
          )}
        </EntityActionsMenu>
      </>}
    >
      {task && team ? (
        <TeamTaskDocument task={task} parentTask={parentTask} openTask={openTask} save={save} autosave={autosave} shared={sharedBody} />
      ) : task && shared ? (
        <SharedTaskBody task={task} onOpenTask={openTask} />
      ) : task && (
        <div className="space-y-0">
          <EntityChangeBanner entityType="task" entityId={task.id} />
          <PersonalTaskDocument
            task={task}
            parentTask={parentTask}
            openTask={openTask}
            save={save}
            autosave={autosave}
            bodyEditor={{
              content: task.body ?? '',
              live: liveText,
              onChange: handleBodyChange,
              onAttachment: handleAttachment,
              editable: !aiBusy,
              placeholder: "Type '/' for commands, @ to link a task or note...",
              hideFooter: true,
              foldedHeadings: task.foldedHeadings ?? [],
              onFoldedHeadingsChange: handleFoldedHeadingsChange,
            }}
          />
        </div>
      )}
    </EntityPane>
  );
}

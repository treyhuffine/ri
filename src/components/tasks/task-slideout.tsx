'use client';

import { EntitySlideout, type EntitySlideoutProps } from '@/components/entities/entity-slideout';
import { TaskPane } from './task-pane';

/** A task over whatever you were doing. */
export function TaskSlideout({ taskId, ...props }: EntitySlideoutProps & { taskId: string | null }) {
  return <EntitySlideout type="task" id={taskId} {...props}>{(frame) => <TaskPane taskId={taskId} frame={frame} />}</EntitySlideout>;
}

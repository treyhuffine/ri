'use client';

import { Button } from '@/components/system/button';

import type { ComponentProps } from 'react';
import type { TaskRecord, UpdateTaskInput } from '@/db/types';
import { Lock } from 'lucide-react';
import { ParentTaskButton, TaskDocument } from './task-document';
import { TaskDateField } from './task-date-field';
import { TaskRecurrenceField } from './task-recurrence-picker';
import { TaskPlanningProperties } from './task-planning-properties';
import { SubtaskSection } from './subtask-section';
import { TaskResults } from '@/components/results/task-results';
import { LinkedReferences } from '@/components/shared/linked-references';

/** One personal document composition for sheets and full-page routes. */
export function PersonalTaskDocument({ task, parentTask, openTask, save, autosave, bodyEditor }: {
  task: TaskRecord; parentTask?: TaskRecord; openTask: (id: string) => void;
  save: (patch: UpdateTaskInput) => void; autosave: (patch: UpdateTaskInput) => void;
  bodyEditor: ComponentProps<typeof TaskDocument>['bodyEditor'];
}) {
  const saveField = (field: string, value: unknown) => save({ [field]: value });
  return <TaskDocument task={task}
                      onTitleChange={(title) => autosave({ title })}
                      onAreaChange={(areaId) => saveField('areaId', areaId)}
                      onDeadlineChange={(value) => saveField('hardDeadline', value)}
                      breadcrumb={task.parentId && parentTask ? <ParentTaskButton title={parentTask.title} onOpen={() => openTask(task.parentId!)} /> : null}
                      properties={<>
                        <TaskPlanningProperties task={task} save={save} />

                        {/* Repeat. Consider is a possibility, not a commitment, so it can't repeat. */}
                        <span className="text-muted-foreground font-medium">Repeat</span>
                        {task.status === 'consider'
                          ? <span className="text-muted-foreground/60">Move to Todo to set a repeat</span>
                          : <TaskRecurrenceField value={task.recurrence} onChange={(recurrence) => save({ recurrence })} />}
                        {task.recurrence && task.status !== 'consider' && (
                          <>
                            <span className="text-muted-foreground font-medium">Next</span>
                            <TaskDateField label="Next" value={task.nextRecurrenceAt} emptyLabel="Due now" highlightOverdue
                              onChange={(nextRecurrenceAt) => save({ nextRecurrenceAt })} />
                          </>
                        )}

                        {/* Blocked */}
                        {task.blockedOn && (
                          <>
                            <span className="text-muted-foreground font-medium">Blocked on</span>
                            <div className="flex items-center gap-2">
                              <span className="inline-flex items-center gap-1 text-amber-500 font-medium wrap-anywhere">
                                <Lock size={10} className="shrink-0" /> {task.blockedOn}
                              </span>
                              <Button
                                onClick={() => {
                                  saveField('blockedOn', null);
                                  saveField('blockedSince', null);
                                }}
                                variant="link"
                                size="sm"
                              >
                                Unblock
                              </Button>
                            </div>
                          </>
                        )}

                      </>}
                      afterProperties={<SubtaskSection parentId={task.id} onOpenTask={openTask} />}
                      bodyEditor={bodyEditor}
                      footer={<>
                    <div className="px-4 md:px-12"><TaskResults key={task.id} taskId={task.id} /></div>
                    <div className="px-4 md:px-12 pb-8">
                      <LinkedReferences entityType="task" entityId={task.id} />
                    </div>
                      </>}
  />;
}

import path from 'node:path';
import type { WorkResultLink, WorkResultRecord } from '@/db/types';
import { createPreviewTarget, getExecution, getHome, getPreviewTarget, getWorkspace, placementOf } from '@/lib/db/queries';
import { ActionError } from '@/lib/actions/types';
import { previewName } from '@/lib/preview/preview-name';

/** The signed producer may refer to its own configured app before anyone
 * has opened Preview. Resolving context must never allocate a port or start it. */
export function configuredHandoffPreview(executionId: string | null, userId: string) {
  if (!executionId) return null;
  const execution = getExecution(executionId);
  if (!execution || execution.userId !== userId || execution.status === 'archived') return null;
  const workspace = getWorkspace(execution.workspaceId);
  if (!workspace?.startCommand?.trim() || workspace.status !== 'active') return null;
  if ((workspace.isGit && !execution.worktreePath) || execution.setupError) return null;
  const placement = placementOf(executionId);
  if (placement?.placementId && placement.deviceId !== getHome()?.hostDeviceId) return null;
  return { executionId, previewName: previewName(execution.worktreePath ? path.basename(execution.worktreePath) : workspace.slug) };
}

/** Called inside the handoff transaction after the retry check. Only a real
 * target ID is ever persisted. The server allocates its port on first open. */
export function bindHandoffPreviews(links: WorkResultLink[], executionId: string | null, userId: string) {
  return links.map(link => {
    if (link.kind !== 'preview' || link.previewTargetId !== 'current') return link;
    const config = configuredHandoffPreview(executionId, userId);
    if (!config) throw new ActionError('invalid_params', 'This chat needs a preview start command on this Home. For a standalone demo, attach the HTML file.');
    const target = getPreviewTarget(config.executionId, null) ?? createPreviewTarget(config);
    return { ...link, previewTargetId: target.id };
  });
}

export function hasHandoffPreview(result: Pick<WorkResultRecord, 'links' | 'walkthrough'>, targetId: string) {
  const matches = (link: WorkResultLink) => link.kind === 'preview' && link.previewTargetId === targetId;
  return result.links.some(matches) || !!result.walkthrough?.tryIt?.some(matches);
}

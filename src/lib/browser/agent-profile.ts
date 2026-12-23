/**
 * The browser profile an agent's chats use, kept apart from the person's
 * signed-in one. The one definition: what its chats are given, what its token
 * may reach and what the Browser view opens beside it all ask here.
 */
export const AGENT_PREFIX = 'ws-';
/** A chat with no agent still never browses as the person. */
export const UNASSIGNED_PROFILE = 'execution';

export function agentBrowserProfile(workspaceId: string | null | undefined): string {
  return workspaceId ? `${AGENT_PREFIX}${workspaceId}` : UNASSIGNED_PROFILE;
}

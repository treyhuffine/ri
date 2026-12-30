/**
 * The browser profile an agent's chats use, with tabs apart from the person's.
 * Which browser those are in, and so whose sign-ins they have, is `browserOf`'s
 * to say (profiles.ts). The one definition: what its chats are given, what its token
 * may reach and what the Browser view opens beside it all ask here.
 */
export const AGENT_PREFIX = 'ws-';
/** A chat with no agent never uses the person's tabs either. */
export const UNASSIGNED_PROFILE = 'execution';
/** The person's private browser. What happens in it is forgotten as it closes. */
export const INCOGNITO = 'incognito';
/** One the person made and named, by the id it was given. */
export const isNamedProfile = (profile: string): boolean => /^p-[0-9a-f-]{36}$/.test(profile);

export function agentBrowserProfile(workspaceId: string | null | undefined): string {
  return workspaceId ? `${AGENT_PREFIX}${workspaceId}` : UNASSIGNED_PROFILE;
}

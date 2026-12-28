/** Whose browser is whose, by the names the person knows them by. */
import { getChatSession, getWorkspace, listWorkspaces } from '@/lib/db/queries';
import { isTeamAuthority } from '@/lib/home/authority';
import { getDefaultProfile, listBrowserProfiles, resolveProfile } from './config';
import { AGENT_PREFIX, agentBrowserProfile, UNASSIGNED_PROFILE } from './agent-profile';

export interface BrowserIdentity {
  profile: string;
  /** What the person calls it: "Your browser", or the agent's name. */
  name: string;
  workspaceId: string | null;
}

export const YOUR_BROWSER = 'Your browser';

/**
 * The browser a profile's tabs are open in, by the profile folder it runs on.
 * The person and their agents share one, so a sign-in there is everyone's. An
 * agent they gave sign-ins of its own has a separate one, and so does any
 * other name.
 */
export function browserOf(profile: string): string {
  if (isTeamAuthority()) return profile;
  if (profile === UNASSIGNED_PROFILE) return getDefaultProfile();
  if (!profile.startsWith(AGENT_PREFIX)) return profile;
  return getWorkspace(profile.slice(AGENT_PREFIX.length))?.ownSignIns ? profile : getDefaultProfile();
}

/** Whether signing in here signs in the person and their other agents too. */
export const sharesSignIns = (profile: string): boolean => !isTeamAuthority() && browserOf(profile) === getDefaultProfile();

export function browserIdentity(profile: string): BrowserIdentity {
  if (profile === getDefaultProfile()) return { profile, name: YOUR_BROWSER, workspaceId: null };
  const workspaceId = profile.startsWith(AGENT_PREFIX) ? profile.slice(AGENT_PREFIX.length) : null;
  const workspace = workspaceId ? getWorkspace(workspaceId) : undefined;
  if (workspace) return { profile, name: workspace.name, workspaceId: workspace.id };
  return { profile, name: profile === UNASSIGNED_PROFILE || workspaceId ? 'Another browser' : profile, workspaceId: null };
}

/** The browser a view opens: an agent's own beside that agent, otherwise the person's. */
export function browserFor(target: { workspaceId?: string; profile?: string }): BrowserIdentity {
  return browserIdentity(resolveProfile(target.workspaceId ? agentBrowserProfile(target.workspaceId) : target.profile));
}

/** The browser a chat's agent uses unless it names another: its agent's own, or the person's from the Home's main chat. */
export function chatBrowserProfile(chat: string): string {
  const session = getChatSession(chat);
  return session?.workspaceId || session?.type === 'execution' ? agentBrowserProfile(session.workspaceId) : getDefaultProfile();
}

/** The person's browser first, then each agent that has browsed, by name. */
export function listBrowserIdentities(): BrowserIdentity[] {
  const active = new Set(listWorkspaces().map(workspace => workspace.id));
  const others = listBrowserProfiles()
    .filter(({ name, isDefault }) => !isDefault && name !== UNASSIGNED_PROFILE)
    .map(({ name }) => browserIdentity(name))
    // An archived or deleted agent's folder can stay on disk. It isn't a browser anyone picks.
    .filter(identity => !identity.profile.startsWith(AGENT_PREFIX) || (identity.workspaceId !== null && active.has(identity.workspaceId)));
  return [browserIdentity(getDefaultProfile()), ...others.sort((a, b) => a.name.localeCompare(b.name))];
}

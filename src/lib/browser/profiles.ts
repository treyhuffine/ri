/** Whose browser is whose, by the names the person knows them by. */
import { getNamedBrowserProfile, listNamedBrowserProfiles } from '@/lib/db/browser-profile-queries';
import { getChatSession, getWorkspace, listWorkspaces } from '@/lib/db/queries';
import { isTeamAuthority } from '@/lib/home/authority';
import { getDefaultProfile, listBrowserProfiles, resolveProfile } from './config';
import { ActionError } from '@/lib/actions/types';
import { AGENT_PREFIX, agentBrowserProfile, INCOGNITO, isNamedProfile, UNASSIGNED_PROFILE } from './agent-profile';

export interface BrowserIdentity {
  /** Whose tabs. The person's own in each of their profiles go by the profile's id. */
  profile: string;
  /** What the person calls it: "Your browser", "Work", or the agent's name. */
  name: string;
  workspaceId: string | null;
  /** The profile an agent is signed in with, when it isn't the person's own. */
  signedInAs: string | null;
}

export const YOUR_BROWSER = 'Your browser';
export const INCOGNITO_NAME = 'Incognito';

/**
 * The browser a profile's tabs are open in, by the folder it runs on. The
 * person and their agents share one, so a sign-in there is everyone's. Each
 * profile they made is another, shared by the agents they gave it to.
 */
export function browserOf(profile: string): string {
  if (isTeamAuthority()) return profile;
  if (profile === UNASSIGNED_PROFILE) return getDefaultProfile();
  if (!profile.startsWith(AGENT_PREFIX)) return profile;
  return getWorkspace(profile.slice(AGENT_PREFIX.length))?.browserProfileId ?? getDefaultProfile();
}

/** Whether these are the person's own tabs, rather than an agent's or a name an agent made up. */
export const isTheirs = (profile: string): boolean => profile === getDefaultProfile() || profile === INCOGNITO || !!getNamedBrowserProfile(profile);

/** Whether the desktop app has the same one, and shares its sign-ins. Nothing in Incognito leaves it. */
export const isInApp = (profile: string): boolean => profile !== INCOGNITO && isTheirs(profile);

/** Whether signing in here signs in the person and their other agents too. */
export const sharesSignIns = (profile: string): boolean => !isTeamAuthority() && browserOf(profile) === getDefaultProfile();

const nameOf = (browser: string): string => (browser === getDefaultProfile() ? YOUR_BROWSER : browser === INCOGNITO ? INCOGNITO_NAME : getNamedBrowserProfile(browser)?.name ?? browser);

export function browserIdentity(profile: string): BrowserIdentity {
  const workspaceId = profile.startsWith(AGENT_PREFIX) ? profile.slice(AGENT_PREFIX.length) : null;
  const workspace = workspaceId ? getWorkspace(workspaceId) : undefined;
  if (workspace) {
    // One that's missing is a browser of its own, signed out of everything.
    const signedInAs = workspace.browserProfileId ? getNamedBrowserProfile(workspace.browserProfileId)?.name ?? null : null;
    return { profile, name: workspace.name, workspaceId: workspace.id, signedInAs };
  }
  return { profile, name: profile === UNASSIGNED_PROFILE || workspaceId ? 'Another browser' : nameOf(profile), workspaceId: null, signedInAs: null };
}

/** Another device, an old request or a chat can still be on one that was deleted. Opening it would make it again. */
export function refuseDeleted(profile: string): void {
  if (isNamedProfile(profile) && !getNamedBrowserProfile(profile)) throw new ActionError('not_found', 'That profile was deleted.');
}

/** The browser a view opens: an agent's own beside that agent, otherwise the person's. */
export function browserFor(target: { workspaceId?: string; profile?: string }): BrowserIdentity {
  const profile = resolveProfile(target.workspaceId ? agentBrowserProfile(target.workspaceId) : target.profile);
  refuseDeleted(profile);
  return browserIdentity(profile);
}

/** The browser a chat's agent uses unless it names another: its agent's own, or the person's from the Home's main chat. */
export function chatBrowserProfile(chat: string): string {
  const session = getChatSession(chat);
  return session?.workspaceId || session?.type === 'execution' ? agentBrowserProfile(session.workspaceId) : getDefaultProfile();
}

/** One of the person's profiles by what they call it, for an agent they told to use it. */
export function theirProfileCalled(name: string): string | null {
  const wanted = name.trim().toLowerCase();
  // First, since one they call "Agent" isn't the browser Ri calls that among agents.
  const made = listNamedBrowserProfiles().find((known) => known.id === name || known.name.toLowerCase() === wanted);
  if (made) return made.id;
  if ([YOUR_BROWSER.toLowerCase(), getDefaultProfile()].includes(wanted)) return getDefaultProfile();
  return wanted === INCOGNITO ? INCOGNITO : null;
}

/**
 * The profile a call from an agent's chat uses. It has its own tabs, and goes
 * to another browser only by the name of one of the person's. A name that's
 * nobody's is refused: going on in its own would be going on in another account.
 */
export function profileInReach(own: string, name: unknown): string {
  if (typeof name !== 'string' || !name.trim() || name === own || isTeamAuthority()) return own;
  const asked = theirProfileCalled(name);
  if (!asked) {
    const theirs = [YOUR_BROWSER, ...listNamedBrowserProfiles().map(known => known.name), INCOGNITO_NAME].map(known => JSON.stringify(known)).join(', ');
    throw new ActionError('not_found', `There is no browser profile called ${JSON.stringify(name)}. The person has ${theirs}.`, 'Use one of those names. Leave profile out to use your own tabs.');
  }
  return browserOf(asked) !== browserOf(own) ? asked : own;
}

export interface ListedBrowser extends BrowserIdentity { kind: 'default' | 'profile' | 'incognito' | 'agent' | 'other' }

/** The person's own, the profiles they made, a private one, then each agent that has browsed, by name. */
export function listBrowserIdentities(): ListedBrowser[] {
  const active = new Set(listWorkspaces().map(workspace => workspace.id));
  const own = [getDefaultProfile(), ...listNamedBrowserProfiles().map(({ id }) => id), INCOGNITO];
  const others = listBrowserProfiles()
    // The folder of a profile they deleted takes a moment to go.
    .filter(({ name }) => !own.includes(name) && name !== UNASSIGNED_PROFILE && !isNamedProfile(name))
    .map(({ name }) => browserIdentity(name))
    // An archived or deleted agent's folder can stay on disk. It isn't a browser anyone picks.
    .filter(identity => !identity.profile.startsWith(AGENT_PREFIX) || (identity.workspaceId !== null && active.has(identity.workspaceId)));
  return [
    ...own.map(profile => ({ ...browserIdentity(profile), kind: profile === INCOGNITO ? 'incognito' as const : profile === getDefaultProfile() ? 'default' as const : 'profile' as const })),
    ...others.sort((a, b) => a.name.localeCompare(b.name)).map(identity => ({ ...identity, kind: identity.workspaceId ? 'agent' as const : 'other' as const })),
  ];
}

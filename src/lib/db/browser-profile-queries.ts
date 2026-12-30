/** Browser profiles the person named (docs/shared-home-browser.md, "Profiles"). */
import { asc, eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { BrowserProfileRecord } from '@/db/types';
import { getDb } from './index';
import { browserProfiles, workspaces } from './schema';

export function listNamedBrowserProfiles(): BrowserProfileRecord[] {
  return getDb().select().from(browserProfiles).orderBy(asc(browserProfiles.createdAt), asc(browserProfiles.id)).all();
}

export function getNamedBrowserProfile(id: string): BrowserProfileRecord | undefined {
  return getDb().select().from(browserProfiles).where(eq(browserProfiles.id, id)).get();
}

/** Its id is also the name of the folder its cookies are in. */
export function createNamedBrowserProfile({ name }: { name: string }): BrowserProfileRecord {
  return getDb().insert(browserProfiles).values({ id: `p-${uuidv7()}`, name }).returning().get();
}

export function renameNamedBrowserProfile(id: string, name: string): BrowserProfileRecord | undefined {
  return getDb().update(browserProfiles).set({ name }).where(eq(browserProfiles.id, id)).returning().get();
}

/** The agents that used it go back to the person's own. Returns which those were. */
export function deleteNamedBrowserProfile(id: string): string[] {
  return getDb().transaction((tx) => {
    const agents = tx.update(workspaces).set({ browserProfileId: null, updatedAt: new Date().toISOString() }).where(eq(workspaces.browserProfileId, id)).returning({ id: workspaces.id }).all();
    tx.delete(browserProfiles).where(eq(browserProfiles.id, id)).run();
    return agents.map((agent) => agent.id);
  });
}

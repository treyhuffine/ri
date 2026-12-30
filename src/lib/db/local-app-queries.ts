/** Whose folder a program runs in, for the apps running on this computer (src/lib/local-apps/list.ts). */
import { eq, sql } from 'drizzle-orm';
import { getDb } from './index';
import { executions, workspaces } from './schema';

/** Every open chat, by the name the person knows it by, and the folder it works in when that's its own. */
export function listChatFolders(): Array<{ id: string; name: string; folder: string | null }> {
  return getDb()
    .select({ id: executions.id, name: sql<string>`coalesce(${executions.label}, ${workspaces.name})`, folder: executions.worktreePath })
    .from(executions)
    .innerJoin(workspaces, eq(executions.workspaceId, workspaces.id))
    .where(eq(executions.status, 'active'))
    .all();
}

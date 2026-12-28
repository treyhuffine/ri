/**
 * Server-side hydration of `[[task:id]]` / `[[note:id]]` / `[[agent:id]]` /
 * `[[scratchpad]]` markers. Counterpart to `src/lib/attachments/expand-markers.ts`
 * for the file path — same idea, just resolved against rows in the DB instead
 * of bytes on disk.
 *
 * Each marker is replaced inline with the entity's title + body wrapped
 * in `<task>` / `<note>` / `<agent>` / `<scratchpad>` XML-ish tags. Format
 * chosen to match the `<attachment>` tag the file extractor already emits,
 * so the agent sees a single consistent shape regardless of reference kind.
 *
 * An agent mention carries who it is, what it's for and its coordination
 * address, not its folder: the chat reaches another agent through
 * `message_agent` / `delegate_work` (docs/agent-coordination.md), where that
 * agent's own scope, permission and Hold apply.
 *
 * A record in a connected team has no body to inline without a network call,
 * so unless this Home holds a shared copy, its tag says how to read it. A send
 * never waits on a team.
 *
 * Unknown ids fall through as the literal marker — same approach as
 * file markers, so the agent / user can see something went sideways
 * rather than the reference silently disappearing.
 */
import { getTask, getNote, getWorkspace, getTaskProjection, getNoteProjection, getTeamConnection } from '@/lib/db/queries';
import { ENTITY_BODY_CHAR_CAP } from './limits';

const MARKER_RE = /\[\[(?:(task|note|area):([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+)|(task|note|agent|scratchpad)(?::([A-Za-z0-9_.-]+))?)\]\]/g;

/** Truncate the body inlined into a turn so a 50k-char note doesn't blow context. */

function trim(s: string | null | undefined, cap = ENTITY_BODY_CHAR_CAP): string {
  if (!s) return '';
  if (s.length <= cap) return s;
  return s.slice(0, cap) + `\n\n[…truncated at ${cap} chars]`;
}

function escapeXmlAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function renderTaskMarker(id: string): string | null {
  const t = getTask(id);
  if (!t) return null;
  const status = t.status ?? 'active';
  const titleAttr = escapeXmlAttr(t.title ?? '');
  const bodySource = [t.description, t.body].filter(Boolean).join('\n\n');
  const body = trim(bodySource);
  // Skip the body block entirely when empty so short tasks stay compact.
  return body
    ? `<task id="${id}" title="${titleAttr}" status="${status}">\n${body}\n</task>`
    : `<task id="${id}" title="${titleAttr}" status="${status}" />`;
}

function renderNoteMarker(id: string): string | null {
  const n = getNote(id);
  if (!n) return null;
  const titleAttr = escapeXmlAttr(n.title ?? '');
  const body = trim(n.body);
  return body
    ? `<note id="${id}" title="${titleAttr}">\n${body}\n</note>`
    : `<note id="${id}" title="${titleAttr}" />`;
}

function renderAgentMarker(id: string): string | null {
  const w = getWorkspace(id);
  if (!w) return null;
  const nameAttr = escapeXmlAttr(w.name);
  // An archived agent can't be reached, so the tag says so rather than
  // leaving the chat to find out from a refused send.
  const statusAttr = w.status === 'active' ? '' : ` status="${w.status}"`;
  const open = `<agent id="${id}" name="${nameAttr}" address="agent:${id}"${statusAttr}`;
  const purpose = trim(w.purpose?.trim());
  return purpose ? `${open}>\n${purpose}\n</agent>` : `${open} />`;
}

function renderRemoteMarker(kind: string, homeId: string, id: string): string | null {
  const connection = getTeamConnection(homeId);
  if (!connection) return null;
  const copy = kind === 'task' ? getTaskProjection(homeId, id) : kind === 'note' ? getNoteProjection(homeId, id) : null;
  if (copy) return kind === 'task' ? renderTaskMarker(copy.id) : renderNoteMarker(copy.id);
  return `<${kind} id="${id}" target_home_id="${homeId}" team="${escapeXmlAttr(connection.name)}" read_with="get_${kind}" />`;
}

/**
 * `[[scratchpad]]` as the agent sees it: the pad as the person shared it with
 * this message (`sharedScratchpadFor`), never the live pad. A message that
 * shared none (one an agent wrote, or one from before shares were kept) says
 * so, so an agent can't pull the person's working memory by writing the
 * marker itself (docs/scratchpad.md, "A workstream's pad").
 */
function renderScratchpadMarker(shared: string | undefined): string {
  if (shared === undefined) return `<scratchpad status="not shared" />`;
  const body = trim(shared);
  return body.trim()
    ? `<scratchpad>\n${body}\n</scratchpad>`
    : `<scratchpad status="empty" />`;
}

/**
 * Resolve only `[[scratchpad]]`, for a team chat's turn: a team resolves task
 * and note links its own way (`src/lib/spaces/team-links.ts`), but the pad is
 * the team chat's shared one, so the agent sees what the member shared.
 */
export function expandScratchpadMarkers(content: string, shared: string | undefined): string {
  if (!content.includes('[[scratchpad]]')) return content;
  return content.replaceAll('[[scratchpad]]', () => renderScratchpadMarker(shared));
}

/**
 * Resolve every task/note/agent/scratchpad marker in `content` into its
 * inlined body form. `[[scratchpad]]` takes `sharedScratchpad`, the pad as
 * the person shared it with this message, and says "not shared" without one.
 * File markers are handled by the sibling module — this one passes them
 * through untouched.
 */
export function expandEntityMarkers(content: string, sharedScratchpad?: string): string {
  if (!content) return content;
  return content.replace(MARKER_RE, (raw, remoteKind?: string, homeId?: string, remoteId?: string, kind?: string, id?: string) => {
    if (remoteKind && homeId && remoteId) return renderRemoteMarker(remoteKind, homeId, remoteId) ?? raw;
    if (kind === 'scratchpad') return renderScratchpadMarker(sharedScratchpad);
    if (!id) return raw;
    if (kind === 'task') return renderTaskMarker(id) ?? raw;
    if (kind === 'note') return renderNoteMarker(id) ?? raw;
    if (kind === 'agent') return renderAgentMarker(id) ?? raw;
    return raw;
  });
}

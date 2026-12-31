import { setTimeout as sleep } from 'node:timers/promises';
import { getRequestKey } from '@/lib/auth/request-key';
import { sessionAuthority, executionOperationFailure } from '@/lib/workspaces/access';
import { chatChanges, getChatSession, settleChatTurnStatus } from '@/lib/db/queries';
import { pullStates, type Address, type PullState } from '@/lib/github/review/github';
import { isTeamAuthority } from '@/lib/home/authority';
import { processState } from '@/lib/process-state';
import { publishSessionLifecycle } from '@/lib/realtime/bus';
import { askedPulls, asksOnlyToMerge } from '@/lib/sessions/turn-status';
import { reply, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';

/** How long an answer from GitHub stands. A merge is final, so it stands for good. */
const FRESH_MS = 20_000;
/** A board asks for all its cards at once. This gathers them into one request to GitHub. */
const GATHER_MS = 60;

const state = processState('board.askPulls', () => ({
  seen: new Map<string, { at: number; pull: PullState | null }>(),
  asked: new Map<string, Address>(),
  next: null as Promise<void> | null,
}));

async function readTogether() {
  await sleep(GATHER_MS);
  const refs = [...state.asked];
  state.asked.clear();
  state.next = null;
  const found = new Map((await pullStates(refs.map(([, ref]) => ref))).map((pull) => [`${pull.repo}#${pull.number}`, pull]));
  for (const [key] of refs) state.seen.set(key, { at: Date.now(), pull: found.get(key) ?? null });
}

/** One was just merged from Ri, so what GitHub said a moment ago is out of date. */
export function forgetPull(number: number | null): void {
  for (const key of state.seen.keys()) if (key.endsWith(`#${number}`)) state.seen.delete(key);
}

async function whereItStands(ref: Address): Promise<PullState | null> {
  const key = `${ref.repo}#${ref.number}`;
  const known = state.seen.get(key);
  if (known && (known.pull?.state === 'MERGED' || Date.now() - known.at < FRESH_MS)) return known.pull;
  state.asked.set(key, ref);
  await (state.next ??= readTogether());
  return state.seen.get(key)?.pull ?? null;
}

/**
 * The pull requests a chat's ask is about, and where each stands on GitHub
 * (docs/chat-status-lines.md, "Asks that are already done"). `over` once every
 * one it names is merged or closed: there may be nothing left to do.
 *
 * This is also where Ri learns one was merged somewhere else, so an ask that
 * was only waiting on that settles here. Without GitHub there's nothing to
 * say, which is not an error: the card shows the ask as it is.
 */
export async function GET(rpcInput: rpcZ.infer<typeof GETInput>, request: OperationContext) {
  try {
    const { id } = rpcInput.params;
    sessionAuthority(getRequestKey(request.headers), id, 'read');
    const ask = getChatSession(id)?.turnStatus;
    // GitHub is read with the account signed in on this computer, which isn't a team member's.
    if (!ask?.needsYou || isTeamAuthority()) return reply({ pulls: [], over: false });
    const asked = askedPulls(ask.line, chatChanges(id));
    const pulls = (await Promise.all(asked.pulls.map((ref) => whereItStands(ref).catch(() => null)))).filter((pull) => pull !== null);
    const all = asked.known && pulls.length === asked.pulls.length;
    if (all && asksOnlyToMerge(ask.line) && pulls.every((pull) => pull.state === 'MERGED') && settleChatTurnStatus(id, ask.at, true)?.settledAt) publishSessionLifecycle(id);
    return reply({ pulls, over: all && pulls.every((pull) => pull.state !== 'OPEN') });
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    console.error('[sessions.askPullsGet]', err);
    return reply({ error: String(err) }, { status: 500 });
  }
}

export const GETInput = rpcZ.object({ params: rpcZ.object({ id: rpcZ.string().min(1) }).strict() }).strict();

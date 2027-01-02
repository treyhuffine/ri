import { invalidateWorkspaceViews } from '@/lib/query/work-view-invalidation';
import { entityKeys } from '@/lib/query/entity-keys';
import { carryInput } from '@/lib/query/mutation-meta';
import { clearStandInTitle, showStandInTitle } from '@/lib/query/stand-in-title';
import type { QueryClient } from '@tanstack/react-query';
import { uuidv7 } from 'uuidv7';
import { toast } from 'sonner';
import { workspacesApi } from '@/lib/api/workspaces';
import { sessionsApi } from '@/lib/api/sessions';
import { apiErrorText } from '@/lib/api/client';
import type { Attachment, EffortLevel } from '@/db/types';
import { markLaunchPending, clearLaunchPending } from './pending-launch';

export interface StartExecutionArgs {
  workspaceId: string;
  label?: string | null;
  baseBranch?: string | null;
  prNumber?: number | null;
  liveMode?: boolean;
  harness?: string | null;
  model?: string | null;
  modelVariant?: string | null;
  effort?: EffortLevel | null;
  serviceTier?: string | null;
  ultracode?: boolean;
  /**
   * Sent as the first message once the row exists. Kept inside this call so
   * the caller doesn't have to stay mounted to chain it — the launcher closes
   * immediately, and the rail's ➕ never had a prompt to begin with.
   */
  message?: { content: string; attachments?: Attachment[]; eventId?: string } | null;
  /** "Start with agent": the task this workstream is associated with. The server
   *  records the association and atomically Starts the task (Consider/Todo -> In progress). */
  taskId?: string | null;
  /** Run on this device. Omitted: the agent's default (P3.1). */
  deviceId?: string | null;
  /**
   * The chat's id, for a caller that stays on screen and can try again. The
   * same id (and `message.eventId`) finds the chat and message a first try
   * made, where a new one would start a second chat.
   */
  sessionId?: string;
  /**
   * The chat or its first message didn't go. Puts the message back where it
   * can be sent from again: the chat's own box when the chat is there, and
   * where it was written when it isn't. Returns where that is, to say so.
   */
  putBack?: (chatStarted: boolean) => PutBack | null;
}

/** Where a message that didn't go is now, in a sentence, and a way there. */
export interface PutBack { says: string; action?: { label: string; onClick: () => void } }

/**
 * Say that a chat or a message didn't go. Whoever asked for it has already been
 * sent somewhere else, so there is no form left to put an inline error on. A
 * toast is the only surface that still exists, and it has to be shown: the view
 * they're looking at is the one that will never fill in.
 */
export function sayItDidNotGo(what: string, err: unknown, back: PutBack | null): void {
  const why = apiErrorText(err);
  toast.error(what, {
    description: back ? `${/[.!?]$/.test(why) ? why : `${why}.`} ${back.says}` : why,
    // Long enough to read why, and then reach for it.
    ...(back?.action ? { action: back.action, duration: 12_000 } : {}),
  });
}

export interface StartedExecution {
  /** Navigate here now. The row lands under the view a moment later. */
  sessionId: string;
  /** Resolves once the row (and its first message, if any) has landed, or false when it didn't. Rejects never — failures are toasted. */
  done: Promise<boolean>;
}

/**
 * Create an execution without making the user watch.
 *
 * Every caller of this did the same thing before: await the create, read
 * `session.id` off the response, then navigate. That put the whole round-trip
 * in front of the user for no reason other than not knowing the id yet — and
 * this particular round-trip queues behind the app's open SSE streams, so it
 * ran anywhere from a second to long enough that the launcher read as hung.
 *
 * The id is the only thing navigation ever needed, so we mint it here and send
 * it along. The server uses it verbatim, which means the destination is valid
 * the instant this returns and the create can finish underneath a view that's
 * already on screen. See `pending-launch.ts` for how the view is taught to
 * wait out the gap.
 *
 * Deliberately not a hook: the launcher unmounts the moment it navigates, and
 * work that outlives its caller shouldn't be owned by that caller's lifecycle.
 * `qc` is the app-wide singleton, so cache seeding and invalidation still land.
 */
export function startExecution(qc: QueryClient, args: StartExecutionArgs): StartedExecution {
  const sessionId = args.sessionId ?? uuidv7();
  markLaunchPending(sessionId);

  const done = (async () => {
    let started = false;
    const start = async () => {
      const session = await workspacesApi.createSession(args.workspaceId, {
        sessionId,
        label: args.label ?? null,
        baseBranch: args.baseBranch ?? null,
        prNumber: args.prNumber ?? null,
        liveMode: args.liveMode ?? false,
        harness: args.harness ?? null,
        model: args.model ?? null,
        modelVariant: args.modelVariant ?? null,
        effort: args.effort ?? null,
        serviceTier: args.serviceTier ?? null,
        ultracode: args.ultracode,
        taskId: args.taskId ?? null,
        deviceId: args.deviceId ?? null,
      });

      // Seed before invalidating. The execution view is already mounted and
      // polling for this row; handing it the response directly is the
      // difference between rendering now and rendering on the next retry.
      qc.setQueryData(['session', session.id], session);
      started = true;
      const content = args.message?.content?.trim();
      // Its first message names it from the start, before it's even sent.
      if (content) showStandInTitle(qc, sessionId, { content }, args.message?.attachments);
      qc.invalidateQueries({ queryKey: ['workspaces', args.workspaceId, 'sessions'] });
      invalidateWorkspaceViews(qc);
      qc.invalidateQueries({ queryKey: ['sessions', 'rail'] });
      // Recent refreshes once a minute on its own, too late for a chat just started.
      qc.invalidateQueries({ queryKey: ['sessions', 'history'] });
      // Start-with-agent moved the task to In progress + recorded ownership.
      if (args.taskId) qc.invalidateQueries({ queryKey: entityKeys.tasks.all });

      if (content) {
        await sessionsApi.sendMessage(sessionId, content, {
          eventId: args.message?.eventId ?? uuidv7(),
          attachments: args.message?.attachments,
        });
      }
    };
    try {
      // The box it was written in is already empty, so this page has the only copy.
      await (args.message ? carryInput(qc, start) : start());
      return true;
    } catch (err) {
      const back = (args.message && args.putBack?.(started)) || null;
      sayItDidNotGo(started ? "Couldn't send that message" : "Couldn't start that chat", err, back);
      if (args.message) clearStandInTitle(qc, sessionId, args.message, args.message.attachments);
      return false;
    } finally {
      // Either the row exists or it never will. Either way, stop `useSession`
      // from treating 404s on this id as "still coming".
      clearLaunchPending(sessionId);
    }
  })();

  return { sessionId, done };
}

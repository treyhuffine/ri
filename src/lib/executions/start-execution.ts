import { invalidateWorkspaceViews } from '@/lib/query/work-view-invalidation';
import { entityKeys } from '@/lib/query/entity-keys';
import { withRunningStatus, type SessionRuntimeStatus } from '@/lib/executor/runtime-status';
import { trpc } from '@/lib/trpc/client';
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
  message?: { content: string; attachments?: Attachment[] } | null;
  /** "Start with agent": the task this workstream is associated with. The server
   *  records the association and atomically Starts the task (Consider/Todo -> In progress). */
  taskId?: string | null;
  /** Run on this device. Omitted: the agent's default (P3.1). */
  deviceId?: string | null;
}

export interface StartedExecution {
  /** Navigate here now. The row lands under the view a moment later. */
  sessionId: string;
  /** Resolves when the row (and its first message, if any) has landed, rejects never — failures are toasted. */
  done: Promise<void>;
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
  const sessionId = uuidv7();
  const runtimeKey = trpc.sessions.runtimeStatusGet.queryKey({ params: { id: sessionId } });
  markLaunchPending(sessionId);

  const done = (async () => {
    try {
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
      const content = args.message?.content?.trim();
      if (content) {
        // Its first message names it, and its turn is starting, before the
        // message is even sent, as in `useSendMessage`.
        showStandInTitle(qc, sessionId, content, args.message?.attachments);
        qc.setQueryData<SessionRuntimeStatus>(runtimeKey, (prev) => withRunningStatus(prev, true));
      }
      qc.invalidateQueries({ queryKey: ['workspaces', args.workspaceId, 'sessions'] });
      invalidateWorkspaceViews(qc);
      qc.invalidateQueries({ queryKey: ['sessions', 'rail'] });
      // Recent refreshes once a minute on its own, too late for a chat just started.
      qc.invalidateQueries({ queryKey: ['sessions', 'history'] });
      // Start-with-agent moved the task to In progress + recorded ownership.
      if (args.taskId) qc.invalidateQueries({ queryKey: entityKeys.tasks.all });

      if (content) {
        await sessionsApi.sendMessage(sessionId, content, {
          eventId: uuidv7(),
          attachments: args.message?.attachments,
        });
      }
    } catch (err) {
      // Whoever asked for this has already been sent somewhere else, so there
      // is no form left to put an inline error on. A toast is the only surface
      // that still exists, and it has to be shown: the view the user is
      // looking at right now is the one that will never fill in.
      toast.error("Couldn't start that chat", { description: apiErrorText(err) });
      clearStandInTitle(qc, sessionId, args.message?.content ?? null, args.message?.attachments);
      void qc.invalidateQueries({ queryKey: runtimeKey });
    } finally {
      // Either the row exists or it never will. Either way, stop `useSession`
      // from treating 404s on this id as "still coming".
      clearLaunchPending(sessionId);
    }
  })();

  return { sessionId, done };
}

import type { ChatEventRecord as Event, ChatSessionWithExecution as ExecutionSession, ChatSessionRecord as Session } from '@/db/types';
import type { Serialize } from '@trpc/server/unstable-core-do-not-import';
/** JSON may omit undefined provider payloads. Rail projections also omit
 * large scratchpad and transcript-path fields that detail reads retain. */
export type ChatSessionRecord = Serialize<Session>;
export type ChatSessionWithExecution = Omit<Serialize<ExecutionSession>, 'scratchPad' | 'externalTranscriptPath' | 'planClosedId'> & Partial<Pick<Serialize<ExecutionSession>, 'scratchPad' | 'externalTranscriptPath' | 'planClosedId'>>;
export type ChatEventRecord = Serialize<Event> & {
  /** Lifted by `toChatEventDTO`: a provider's usage limit stopped the turn here (docs/send-later.md). */
  limitFailure?: true;
  /** Lifted by `toChatEventDTO`: a scheduled message sent when its time came, and that time. */
  sentLaterAt?: string;
  /** Lifted by `toChatEventDTO`: that message was the Continue for a usage limit's reset. */
  sentAfterLimit?: true;
  /** Lifted by `toChatEventDTO`: Ri sent it to take a goal up again after a restart (docs/goals.md). */
  sentAfterRestart?: true;
  /** Lifted by `toChatEventDTO`: the person changed this message, and this chat has what it replaced. */
  earlierVersion?: string;
  /** Lifted by `toChatEventDTO`: a schedule sent it. */
  fromSchedule?: { name: string; triggerId: string };
};

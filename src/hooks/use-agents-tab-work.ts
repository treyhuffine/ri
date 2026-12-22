'use client';

import { useMemo } from 'react';
import { useWorkActivity } from '@/contexts/work-context';
import { agentAttentionItems, type AgentAttentionItem } from '@/hooks/use-agent-attention';
import { useInactivity } from '@/hooks/use-inactivity';
import { useNeedsReviewSessions, useRailSessions, useWorkspaces } from '@/hooks/use-workspaces';
import type { RailResponse, RailSession } from '@/lib/api/sessions';
import { bucketChats, foldTabsIntoChats } from '@/lib/sessions/chat-rollup';
import { partitionListedChats } from '@/lib/sessions/inactive';

type UnreadChat = NonNullable<ReturnType<typeof useNeedsReviewSessions>['data']>[number];
type FoldedChat = ReturnType<typeof foldTabsIntoChats<UnreadChat>>[number];
type ReviewAttention = NonNullable<RailResponse['resultReviewAttention']>[number];

export interface AgentsTabWork {
  /** Agents whose own chat wants you: waiting on you first, then new replies. */
  agents: AgentAttentionItem[];
  /** Chats blocked on your answer or approval, newest first. */
  blocked: RailSession[];
  /** Chats with output you haven't read, newest first, past the inactive line apart. A chat's tabs fold into one entry. */
  unread: FoldedChat[];
  unreadInactive: FoldedChat[];
  /** Chats with a turn running right now, newest first. */
  working: RailSession[];
  /** AI reviews that need your answer or failed, and ones still running. */
  reviewsWaiting: ReviewAttention[];
  reviewsWorking: ReviewAttention[];
  counts: {
    /** Everything blocked on you: agents and chats waiting, reviews waiting on an answer. */
    blocked: number;
    /** The Unread tab: every row in it but the inactive ones. */
    unread: number;
    /** The Working tab. */
    working: number;
  };
}

/**
 * The phone's Agents tab, sorted by what each chat wants (docs/chat-lenses.md).
 * One reading for its tabs, their counts and the tab bar's badge, so all three
 * always agree.
 *
 * Unread is everything that wants you: agents whose own chat is waiting on you
 * or has replied, chats blocked on you, then chats with output you haven't
 * read. A chat blocked on you counts here even after you've looked at it,
 * since it can't go on without you. A chat mid-turn waits for its outcome
 * (it'll be unread soon), unless it's blocked. Inactive unread chats fold, the
 * one rule every list hides by.
 *
 * Working is every chat whose turn is running now. A turn blocked on you is
 * under Unread instead, so each chat is in one place. Background tasks (a dev
 * server left running) aren't the agent working, so they stay out, as on the
 * header's Working pill.
 *
 * A chat is one entry however many tabs it has. A question or new reply in
 * any of its tabs lists it under Unread rather than Working (chat-rollup.ts),
 * and its row opens that tab.
 */
export function useAgentsTabWork(): AgentsTabWork {
  const { data: rail } = useRailSessions();
  const { data: candidates } = useNeedsReviewSessions();
  const { streamingSessionIds, pendingInputSessionIds } = useWorkActivity();
  const { isInactive } = useInactivity();
  const { data: workspaces } = useWorkspaces({ status: 'active' });

  return useMemo(() => {
    const agents = agentAttentionItems(rail?.mainChats, workspaces, pendingInputSessionIds, streamingSessionIds);
    const buckets = bucketChats(rail?.sessions ?? [], pendingInputSessionIds, streamingSessionIds);
    const blocked = buckets.needsApproval.map(({ session }) => session);
    const working = buckets.working.map(({ session }) => session);
    // In the server's order (newest activity first), which the rail's Unread
    // keeps too. A chat already under its question isn't listed twice.
    const asking = new Set(blocked.map((s) => s.executionId));
    const waiting = foldTabsIntoChats((candidates ?? []).filter(
      (s) => !pendingInputSessionIds.has(s.id) && !streamingSessionIds.has(s.id),
    )).filter((s) => !s.executionId || !asking.has(s.executionId));
    const { active: unread, inactive: unreadInactive } = partitionListedChats(waiting, rail?.sessions ?? [], isInactive);

    const pending = new Set(rail?.pendingSessionIds ?? []);
    const reviews = rail?.resultReviewAttention ?? [];
    const reviewsWaiting = reviews.filter((r) => pending.has(r.sessionId) || r.status === 'failed');
    const reviewsWorking = reviews.filter(
      (r) => !pending.has(r.sessionId) && (r.status === 'queued' || r.status === 'running'),
    );

    const agentsBlocked = agents.filter((a) => a.activity === 'waiting').length;
    const reviewsBlocked = reviewsWaiting.filter((r) => pending.has(r.sessionId)).length;
    return {
      agents,
      blocked,
      unread,
      unreadInactive,
      working,
      reviewsWaiting,
      reviewsWorking,
      counts: {
        blocked: agentsBlocked + blocked.length + reviewsBlocked,
        unread: agents.length + blocked.length + unread.length + reviewsWaiting.length,
        working: working.length + reviewsWorking.length,
      },
    };
  }, [rail, candidates, workspaces, streamingSessionIds, pendingInputSessionIds, isInactive]);
}

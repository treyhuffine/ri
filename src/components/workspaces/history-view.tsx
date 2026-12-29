'use client';

import { Button } from '@/components/system/button';
import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useHistorySessions, useRailSessions } from '@/hooks/use-workspaces';
import { openLauncher } from './launcher/launcher-store';
import { useDashboard } from '@/contexts/dashboard-context';
import { coverAttachmentUrl } from '@/lib/attachments/view';
import { scrollParent } from '@/lib/client/scroll-parent';
import { cn } from '@/lib/utils';
import { normalizeTimestamp } from '@/lib/utils/timestamps';
import type { RailSession } from '@/lib/api/sessions';
import { HistoryRow } from './history-row';
import { InactiveFold } from './inactive-fold';
import { NearScreen } from './near-screen';
import { useInactivity } from '@/hooks/use-inactivity';
import { Tip } from '@/components/ui/tip';
import { entryNewest, entrySessions, groupRecentSessions, type RecentEntry } from '@/lib/sessions/started-by';
import { useOpenStartedGroups } from '@/lib/client/started-folds';
import { RecentGroup } from './started-group';

const PILL_SCROLL_PRESETS = {
  bar: 'flex gap-1 overflow-x-auto -mx-2 px-2 py-1 scrollbar-thin',
} as const;

/**
 * The rail's Recent tab. Cross-workspace chronological feed of
 * executions, grouped into Today / Yesterday / N-days-ago / weeks-ago /
 * months-ago buckets. Includes active AND archived sessions — this is
 * the only rail tab that surfaces past work, so archived rows belong
 * here even though they're invisible in the Agents tab.
 *
 * Controls:
 *   - Workspace pill row for multi-select scoping. Pills derive from
 *     the sessions actually present in the history feed (not the
 *     workspaces table) so an empty workspace never gets a chip. The
 *     server scopes the feed, so an agent's older chats are there
 *     without loading everyone else's first.
 *
 * Inactive work folds away like every other list: what was touched within
 * the inactive threshold shows, whatever its status (archived included), and
 * the rest sits behind "N inactive" · Show at the foot, in its own date
 * groups. The chat open right now always shows.
 *
 * Only the rows near the screen are drawn (`NearScreen`).
 *
 * The feed loads 200 chats at a time and the end of the list brings in the
 * next ones as it comes on screen (`OlderChats`), all the way back to the
 * first. Behind a folded Show nothing older loads.
 *
 * Full-text search over transcripts lives in the chat search modal (the
 * rail's Search button, `ChatSearchModal`), not here — it searches every chat's
 * content, not just this feed's labels.
 */
export function HistoryView() {
  const [selectedWs, setSelectedWs] = useState<ReadonlySet<string>>(new Set());
  const scope = useMemo(() => [...selectedWs], [selectedWs]);
  const everyone = useHistorySessions();
  const scoped = useHistorySessions({ enabled: scope.length > 0, workspaceIds: scope });
  const feed = scope.length > 0 ? scoped : everyone;
  // Also while the feed's first page is on its way or failed, when what shows
  // is at most the chats already loaded for everyone.
  const more = feed.hasNextPage || !feed.data;
  // The history feed refreshes once a minute, while the rail's record of an
  // active execution is live (the session stream, read and unread, pins). Use
  // it wherever there is one, so Recent shows the same status and order as
  // the agent tree. Archived work only lives in the feed.
  const { data: rail } = useRailSessions();
  const live = useMemo(() => {
    // History already has a row for each tab. Overlay only that tab's
    // receipt so a group here doesn't count the same reply twice.
    const rows = new Map<string, Partial<RailSession>>();
    for (const { otherTabs, ...row } of rail?.sessions ?? []) {
      rows.set(row.id, row);
      for (const tab of otherTabs ?? []) rows.set(tab.id, tab);
    }
    return rows;
  }, [rail?.sessions]);
  const loading = everyone.isLoading && !everyone.data;
  const { openAgent, activeSessionId } = useDashboard();
  const { isInactive } = useInactivity();
  // Session row menus open the agent's setup: its view, on the Setup tab.
  const openSetup = (id: string) => openAgent(id, 'setup');

  // Workspaces represented in this feed. Order by first-appearance
  // (which the server already sorted by recency) so the most-recently
  // touched workspace's chip sits leftmost — the same place the user
  // expects to find it in the by-workspace tree.
  const workspacePills = useMemo(() => {
    const seen = new Map<string, { id: string; name: string; emoji: string | null; image: string | null }>();
    for (const s of everyone.data ?? []) {
      if (!s.workspaceId || seen.has(s.workspaceId)) continue;
      seen.set(s.workspaceId, {
        id: s.workspaceId,
        name: s.workspaceName ?? 'Agent',
        emoji: s.workspaceEmoji,
        image: coverAttachmentUrl(s.workspaceAttachments),
      });
    }
    return Array.from(seen.values());
  }, [everyone.data]);

  // Until the picked agents' own feed arrives, theirs among the loaded chats.
  const sessions = useMemo(() => {
    const rows = feed.data ?? (everyone.data ?? []).filter((s) => s.workspaceId && selectedWs.has(s.workspaceId));
    return rows.map((s) => live.has(s.id) ? { ...s, ...live.get(s.id) } : s);
  }, [feed.data, everyone.data, selectedWs, live]);

  // Re-sort before bucketing. The server orders by `last_activity_at`, but
  // this is the one rail surface that used to render the server list
  // verbatim, which meant it inherited every ordering quirk the SQL had.
  // Running the shared key here keeps Recent agreeing with the header's
  // status pills and the workspace tree.
  //
  // Every started chat sits under the chat that started it
  // (docs/started-chats.md), so an entry is a row or a group.
  const { grouped, older, olderCount } = useMemo(() => {
    const entries = groupRecentSessions(sessions, selectedWs.size > 0 ? selectedWs : null);
    const recent: RecentEntry<RailSession>[] = [];
    const folded: RecentEntry<RailSession>[] = [];
    for (const entry of entries) {
      // An entry folds away as inactive only when everything in it has.
      const members = entrySessions(entry);
      const inactive = members.every((s) => isInactive(s) && s.id !== activeSessionId);
      (inactive ? folded : recent).push(entry);
    }
    return {
      grouped: groupEntriesByDateBucket(recent),
      older: groupEntriesByDateBucket(folded),
      olderCount: folded.reduce((n, entry) => n + entrySessions(entry).length, 0),
    };
  }, [sessions, isInactive, activeSessionId, selectedWs]);

  const togglePill = (id: string) => {
    const next = new Set(selectedWs);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedWs(next);
  };

  return (
    <>
      {workspacePills.length > 0 && (
        <div className="flex flex-col gap-1.5 px-2 pt-1.5 pb-2 border-b border-border/40">
          <div className={PILL_SCROLL_PRESETS.bar}>
            {workspacePills.map((ws) => (
              <WorkspacePill
                key={ws.id}
                name={ws.name}
                emoji={ws.emoji}
                image={ws.image}
                selected={selectedWs.has(ws.id)}
                onClick={() => togglePill(ws.id)}
              />
            ))}
            {selectedWs.size > 0 && (
              <Button
                onClick={() => setSelectedWs(new Set())}
                variant="secondary"
                size="sm"
                className="flex items-center gap-1 flex-shrink-0"
              >
                <X size={9} /> Clear
              </Button>
            )}
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex flex-col gap-1 px-1 pt-1">
          <HistoryRowSkeleton />
          <HistoryRowSkeleton />
          <HistoryRowSkeleton />
        </div>
      ) : sessions.length === 0 && !more ? (
        <div className="px-3 py-4 text-center text-[10px] text-muted-foreground/70 leading-relaxed">
          {selectedWs.size > 0 ? 'Nothing matches your filter.' : 'No chats yet.'}
        </div>
      ) : (
        <div className="flex flex-col pt-1">
          <DateGroups groups={grouped} more={more && olderCount === 0} onOpenWorkspaceSettings={openSetup} />
          {/* Nothing loaded is inactive yet, so what's next may be recent too. */}
          {more && olderCount === 0 && <OlderChats feed={feed} />}
          <InactiveFold sectionId="recent" count={olderCount} more={more} keepsHide className="pl-3">
            {/* Dimmed so the list reads as its recent work first. */}
            <div className="opacity-60 transition-opacity hover:opacity-100">
              <DateGroups groups={older} more={more} inactive onOpenWorkspaceSettings={openSetup} />
            </div>
            {more && <OlderChats feed={feed} />}
          </InactiveFold>
        </div>
      )}
    </>
  );
}

/**
 * The end of the loaded chats, while there are older ones: brings in the next
 * page as it nears the screen, and again for as long as it's still there. Also
 * stands in for a first page that's still loading, or says it failed.
 */
function OlderChats({ feed }: { feed: ReturnType<typeof useHistorySessions> }) {
  const node = useRef<HTMLDivElement>(null);
  const { fetchNextPage, refetch, isFetching, isLoadingError } = feed;
  const failed = isLoadingError || feed.isFetchNextPageError;
  useEffect(() => {
    // Loading the next page would cut off a refetch of the ones here, so wait for it.
    if (isFetching || failed || !node.current) return;
    const watch = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void fetchNextPage();
    }, { root: scrollParent(node.current), rootMargin: '800px 0px' });
    watch.observe(node.current);
    return () => watch.disconnect();
  }, [isFetching, failed, fetchNextPage]);

  if (failed) {
    return (
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-[11px] text-muted-foreground">
        <span>{isLoadingError ? "Couldn't load these chats." : "Couldn't load older chats."}</span>
        <Button variant="secondary" size="sm" onClick={() => void (isLoadingError ? refetch() : fetchNextPage())}>Try again</Button>
      </div>
    );
  }
  return (
    <div ref={node} className="flex flex-col gap-1 px-1 pt-1" role="status" aria-label="Loading older chats">
      <HistoryRowSkeleton />
      <HistoryRowSkeleton />
    </div>
  );
}

/** Entries drawn, or left out, together as the list scrolls (`NearScreen`). */
const STRETCH = 20;
/** A row's height, near enough to hold its place until it's drawn. */
const ROW_HEIGHT = 40;

function stretches<T>(entries: readonly T[]): T[][] {
  return Array.from({ length: Math.ceil(entries.length / STRETCH) }, (_, i) => entries.slice(i * STRETCH, (i + 1) * STRETCH));
}

function DateGroups({
  groups,
  more,
  inactive = false,
  onOpenWorkspaceSettings,
}: {
  groups: EntryDateGroup[];
  /** Older chats aren't loaded yet, so the last group may be missing some. */
  more: boolean;
  /** These are the ones behind the inactive fold. */
  inactive?: boolean;
  onOpenWorkspaceSettings: (id: string) => void;
}) {
  const [openGroups, toggleGroup] = useOpenStartedGroups();
  return (
    <>
      {groups.map((group) => (
        <section key={group.id} className="flex flex-col">
          <h3 className="px-3 pt-2 pb-1 text-[11px] leading-[1.4] font-medium text-muted-foreground/70">
            {group.label}
            <span className="ml-1.5 text-muted-foreground/50 font-normal lowercase tracking-normal">
              {group.entries.length}{more && group === groups[groups.length - 1] && '+'}
            </span>
          </h3>
          <div className="flex flex-col px-1">
            {stretches(group.entries).map((entries, i) => (
              <NearScreen key={i} estimate={entries.length * ROW_HEIGHT}>
                {() => entries.map((entry) => entry.kind === 'row' ? (
                  <HistoryRow
                    key={entry.key}
                    session={entry.session}
                    inactive={inactive}
                    onOpenWorkspaceSettings={onOpenWorkspaceSettings}
                    onOpenLauncher={openLauncher}
                  />
                ) : (
                  <RecentGroup
                    key={entry.key}
                    parent={entry.parent}
                    startedBy={entry.startedBy}
                    childSessions={entry.children}
                    newest={entryNewest(entry)}
                    // The group reveals the chat on screen until explicitly folded.
                    open={openGroups.has(entry.key)}
                    onToggle={() => toggleGroup(entry.key)}
                    renderRow={(session, groupAddress) => <HistoryRow
                      session={session}
                      inactive={inactive}
                      groupAddress={groupAddress}
                      onOpenWorkspaceSettings={onOpenWorkspaceSettings}
                      onOpenLauncher={openLauncher}
                    />}
                  />
                ))}
              </NearScreen>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

// ─── Workspace pill ───────────────────────────────────────────

function WorkspacePill({
  name,
  emoji,
  image,
  selected,
  onClick,
}: {
  name: string;
  emoji: string | null;
  image: string | null;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <Tip label={name} onlyWhenTextHidden>
      <Button
        onClick={onClick}
        variant="secondary"
        size="sm"
        pressed={selected}
        className="flex items-center gap-1 flex-shrink-0 max-w-[120px]"
      >
        <span className="w-3 h-3 flex items-center justify-center flex-shrink-0">
          {image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={image} alt="" className="w-3 h-3 rounded-sm object-cover" />
          ) : emoji ? (
            <span className="text-[10px] leading-none">{emoji}</span>
          ) : (
            <span className={cn(
              'w-3 h-3 rounded-sm flex items-center justify-center text-[7px] font-bold',
              selected ? 'bg-background/20' : 'bg-background/60',
            )}>
              {name.charAt(0).toUpperCase()}
            </span>
          )}
        </span>
        <span className="truncate">{name}</span>
      </Button>
    </Tip>
  );
}

// ─── Date bucketing ───────────────────────────────────────────

interface DateGroup {
  id: string;
  label: string;
  sessions: RailSession[];
}

/**
 * Conductor-style date buckets. `now` is parameterizable so tests can
 * pin the clock; production callers omit it. Order returned is
 * "most recent first" — matches the input ordering.
 *
 *   Today          (same calendar day)
 *   Yesterday      (1 calendar day back)
 *   N days ago     (2-6)
 *   1 week ago     (7-13)
 *   N weeks ago    (14-27)
 *   1 month ago    (28-59)
 *   N months ago   (60-364)
 *   Older          (one bucket for everything past a year)
 */
export function groupByDateBucket(sessions: RailSession[], now: Date = new Date()): DateGroup[] {
  return bucketByDate(sessions, (s) => s, now).map(({ id, label, items }) => ({ id, label, sessions: items }));
}

interface EntryDateGroup {
  id: string;
  label: string;
  entries: RecentEntry<RailSession>[];
}

/** Recent's entries by date. A group dates by its newest chat, as it sorts. */
export function groupEntriesByDateBucket(entries: RecentEntry<RailSession>[], now: Date = new Date()): EntryDateGroup[] {
  return bucketByDate(entries, entryNewest, now).map(({ id, label, items }) => ({ id, label, entries: items }));
}

function bucketByDate<T>(items: T[], sessionOf: (item: T) => RailSession, now: Date): { id: string; label: string; items: T[] }[] {
  const groups = new Map<string, { id: string; label: string; items: T[] }>();

  for (const item of items) {
    const s = sessionOf(item);
    // Bucket on activity, not outcome. A month-old execution worked on today
    // belongs under "Today" — keying off `lastOutcomeEventAt` filed it by
    // when the agent last spoke, so a session you spent the afternoon in the
    // terminal on (or explicitly marked unread) sat weeks down the feed.
    const ts = s.lastActivityAt ?? s.lastOutcomeEventAt ?? s.startedAt;
    const bucket = describeBucket(ts, now);
    const existing = groups.get(bucket.id);
    if (existing) {
      existing.items.push(item);
    } else {
      groups.set(bucket.id, { id: bucket.id, label: bucket.label, items: [item] });
    }
  }

  // Sort bucket entries by their canonical position so a session that
  // moves from "today" to "yesterday" doesn't reorder its siblings.
  // The bucket id is `idx`-prefixed (e.g. `0|today`, `2|days|3`) — a
  // simple lexicographic sort is enough.
  return Array.from(groups.values()).sort((a, b) => a.id.localeCompare(b.id));
}

function describeBucket(iso: string, now: Date): { id: string; label: string } {
  // Normalize first: a SQLite space-format value parses as LOCAL time even
  // though `datetime('now')` is UTC, which skewed the bucket by the viewer's
  // offset and could file an evening session under the wrong calendar day.
  const then = new Date(normalizeTimestamp(iso));
  if (Number.isNaN(then.getTime())) return { id: '99|unknown', label: 'Unknown' };

  const days = calendarDaysBetween(then, now);

  if (days <= 0) return { id: '00|today', label: 'Today' };
  if (days === 1) return { id: '01|yesterday', label: 'Yesterday' };
  if (days < 7) return { id: `02|days|${pad(days)}`, label: `${days} days ago` };
  if (days < 14) return { id: '03|week|1', label: '1 week ago' };
  if (days < 28) {
    const weeks = Math.floor(days / 7);
    return { id: `04|weeks|${pad(weeks)}`, label: `${weeks} weeks ago` };
  }
  if (days < 60) return { id: '05|month|1', label: '1 month ago' };
  if (days < 365) {
    const months = Math.floor(days / 30);
    return { id: `06|months|${pad(months)}`, label: `${months} months ago` };
  }
  return { id: '99|older', label: 'Older' };
}

function calendarDaysBetween(then: Date, now: Date): number {
  // Compare at calendar-day granularity so "5 minutes ago but past
  // midnight" reads as Yesterday — matches what a human means by "X
  // days ago" without dragging in a date library.
  const a = Date.UTC(then.getFullYear(), then.getMonth(), then.getDate());
  const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.floor((b - a) / 86_400_000);
}

function pad(n: number): string {
  return n.toString().padStart(2, '0');
}

// ─── Skeleton ─────────────────────────────────────────────────

function HistoryRowSkeleton() {
  return (
    <div className="flex items-start gap-1.5 px-2 py-1.5">
      <div className="w-5 h-5 rounded bg-muted/60 animate-pulse flex-shrink-0 mt-px" />
      <div className="flex-1 min-w-0 space-y-1">
        <div className="h-2.5 w-3/5 rounded bg-muted/60 animate-pulse" />
        <div className="h-2 w-2/5 rounded bg-muted/40 animate-pulse" />
      </div>
    </div>
  );
}

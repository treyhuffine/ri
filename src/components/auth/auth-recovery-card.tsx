'use client';
import { OverlaySurface } from '@/components/system/overlay';
import { InlineAction } from '@/components/system/inline-action';

import { IconButton } from '@/components/system/icon-button';
import { Button } from '@/components/system/button';
import { useDashboard } from '@/contexts/dashboard-context';
import { useClaudeAuthStatus } from '@/hooks/use-claude-login';
import { sessionsApi } from '@/lib/api/sessions';
import { executionView } from '@/lib/client/active-view';
import type { StuckSession } from '@/lib/server/operations/claude-auth/stuck-sessions';
import { trpcClient } from '@/lib/trpc/client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Loader2, RefreshCw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Tip } from '@/components/ui/tip';

const STUCK_KEY = ['claude-auth-stuck-sessions'] as const;

/**
 * Floating bottom-right card listing active sessions whose latest event
 * is `auth_required`. Shown after the user is logged in (the in-chat
 * banner handles the unauthenticated case), so the actions on this card
 * are all "Resend" — the natural recovery now that auth is restored.
 *
 * Mounted globally in the root layout. Hides itself when there are no
 * stuck sessions or the user has dismissed it. Dismissal is undone the
 * moment a new session appears in the list — opening another stuck chat
 * brings the card back without nagging.
 *
 * Shares the ordered harness authentication cache with Models and the top
 * bar through `useClaudeAuthStatus`, including focus and login recovery.
 */
export function AuthRecoveryCard() {
  const { data: authStatus } = useClaudeAuthStatus();
  const { activeSessionId } = useDashboard();
  const isLoggedIn = authStatus?.loggedIn === true;

  const { data, refetch } = useQuery({
    queryKey: STUCK_KEY,
    queryFn: () => trpcClient.claudeAuth.stuckSessionsGet.query({}),
    refetchOnWindowFocus: true,
    refetchInterval: 30_000,
    staleTime: 10_000,
    // Only fetch when there's any auth status known. The card doesn't
    // need to run before the user has even hit a chat.
    enabled: authStatus !== undefined,
  });

  // Exclude the chat the user is currently viewing — its in-chat banner
  // already offers the Resend action, so listing it here would duplicate
  // the affordance and add noise. The card is purely the "other stuck
  // chats" surface.
  const allSessions = data?.sessions ?? [];
  const sessions = allSessions.filter((s) => s.id !== activeSessionId);
  const sessionIdsKey = sessions.map((s) => s.id).join(',');

  // Dismissal is per-set-of-stuck-sessions: once the user closes the
  // card, it stays gone for THAT set. If a new session joins the list,
  // we reset dismissal so the card pops back up.
  // Cleared while rendering, so a newly stuck chat brings the card back in the
  // same paint.
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  if (dismissedKey !== null && dismissedKey !== sessionIdsKey) setDismissedKey(null);

  // After login flips to logged-in, refetch immediately to populate the
  // card. Polling would catch it within 30s anyway, but this avoids the
  // visible lag.
  useEffect(() => {
    if (isLoggedIn) refetch();
  }, [isLoggedIn, refetch]);

  const visible = isLoggedIn && sessions.length > 0 && dismissedKey !== sessionIdsKey;
  if (!visible) return null;

  // At the end of the document with Ri's other corner cards, where a page of the Browser makes room for it.
  return createPortal(
    <OverlaySurface kind="popover" padding="none"
      role="dialog"
      data-corner-card
      aria-label="Sessions paused for login"
      className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] right-4 z-50 w-[340px] max-w-[calc(100vw-2rem)]"
    >
      <CardHeader
        count={sessions.length}
        onClose={() => setDismissedKey(sessionIdsKey)}
      />
      <div className="max-h-[360px] overflow-y-auto">
        {sessions.map((s) => (
          <StuckSessionRow key={s.id} session={s} />
        ))}
      </div>
      {sessions.length > 1 && <CardFooter sessions={sessions} />}
    </OverlaySurface>,
    document.body,
  );
}

function CardHeader({ count, onClose }: { count: number; onClose: () => void }) {
  return (
    <div className="flex items-center justify-between border-b border-border px-3 py-2">
      <div className="text-[12px] font-medium">
        {count} session{count === 1 ? '' : 's'} paused
      </div>
      <IconButton
        type="button"
        onClick={onClose}
        label="Dismiss"
        variant="ghost"
        size="sm"
        className="inline-flex items-center justify-center"
      >
        <X size={12} />
      </IconButton>
    </div>
  );
}

function StuckSessionRow({ session }: { session: StuckSession }) {
  const { setActiveView } = useDashboard();
  const qc = useQueryClient();
  const resend = useMutation({
    mutationFn: () =>
      sessionsApi.sendMessage(session.id, session.lastUserMessage?.content ?? '', {
        attachments: session.lastUserMessage?.attachments ?? undefined,
        // Shares what the original shared for @scratchpad, never the pad now.
        resendOf: session.lastUserMessage?.eventId,
      }),
    onSuccess: () => {
      // Drop this session from the card by refetching. The new user
      // message + agent reply will push the auth_required event out of
      // "latest event" position.
      qc.invalidateQueries({ queryKey: STUCK_KEY });
      qc.invalidateQueries({ queryKey: ['session', session.id] });
    },
  });

  const label = session.label?.trim() || 'Untitled session';
  const preview = session.lastUserMessage?.content?.trim() ?? '';
  const canResend = !!session.lastUserMessage && !!preview;

  return (
    <div className="flex items-start gap-2 border-b border-border/60 px-3 py-2 last:border-b-0">
      <InlineAction
        type="button"
        onClick={() => setActiveView(executionView(session.id))}
        className="flex-1 min-w-0 text-left"
      >
        <div className="flex items-center gap-1 text-[12px] font-medium text-foreground truncate">
          <ChevronRight size={11} className="shrink-0 text-muted-foreground/60" />
          <span className="truncate">{label}</span>
        </div>
        {preview && (
          <div className="mt-0.5 ml-3.5 text-[11px] text-muted-foreground line-clamp-2">
            &ldquo;{preview}&rdquo;
          </div>
        )}
      </InlineAction>
      {canResend && (
        <Tip label="Resend the last message in this session">
          <Button
            type="button"
            onClick={() => resend.mutate()}
            disabled={resend.isPending}
            variant="primary"
            size="md"
            className="shrink-0 inline-flex items-center gap-1"
          >
            {resend.isPending ? (
              <Loader2 size={10} className="animate-spin" />
            ) : (
              <RefreshCw size={10} />
            )}
            <span>Resend</span>
          </Button>
        </Tip>
      )}
    </div>
  );
}

function CardFooter({ sessions }: { sessions: StuckSession[] }) {
  const qc = useQueryClient();
  const resendAll = useMutation({
    mutationFn: async () => {
      // Sequential rather than parallel — each dispatch flips
      // runningSessions on the executor, and sending two messages into
      // the same session simultaneously would 409 the second one. They
      // ARE different sessions here so parallel would technically work,
      // but sequential is friendlier to the executor and keeps error
      // semantics clean.
      for (const s of sessions) {
        if (!s.lastUserMessage || !(s.lastUserMessage.content ?? '').trim()) continue;
        try {
          await sessionsApi.sendMessage(s.id, s.lastUserMessage.content, {
            attachments: s.lastUserMessage.attachments,
            resendOf: s.lastUserMessage.eventId,
          });
        } catch {
          // One failure shouldn't abort the rest. The card will refresh
          // and show the survivors.
        }
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: STUCK_KEY });
      qc.invalidateQueries({ queryKey: ['session'] });
    },
  });

  return (
    <div className="border-t border-border px-3 py-2">
      <Button
        type="button"
        onClick={() => resendAll.mutate()}
        disabled={resendAll.isPending}
        variant="secondary"
        size="sm"
        className="w-full inline-flex items-center justify-center gap-1.5"
      >
        {resendAll.isPending ? (
          <>
            <Loader2 size={11} className="animate-spin" />
            <span>Resending all…</span>
          </>
        ) : (
          <>
            <RefreshCw size={11} />
            <span>Resend all</span>
          </>
        )}
      </Button>
    </div>
  );
}

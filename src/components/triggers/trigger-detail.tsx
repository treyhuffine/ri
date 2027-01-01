'use client';
import { AlertDialog, AlertDialogContent, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter } from '@/components/system/alert-dialog';
import { Callout } from '@/components/system/callout';
import { Card } from '@/components/system/card';

import { Button } from '@/components/system/button';
/**
 * One schedule, everything about it: the failure banner when it keeps
 * failing, Run now / Pause / Delete, the managed-by-the-app notice, the
 * whole form (`TriggerForm`, edited in place), the webhook endpoint and its
 * recent runs. Shown in the Schedules window beside the schedule's builder
 * chat, and on the /triggers/<id> page.
 */

import { useRef, useState } from 'react';
import Link from '@/lib/navigation/link';
import { AlertTriangle, PauseCircle, Play, PlayCircle, RotateCcw, Trash2 } from 'lucide-react';
import type { RunRecord, TriggerView } from '@/db/types';
import {
  useDeleteTrigger,
  useResetTriggerFailures,
  useRunTrigger,
  useRuns,
  useUpdateTrigger,
} from '@/hooks/use-triggers';
import { openSettings } from '@/components/settings/settings-store';
import { RunActivityBadge } from '@/components/runs/run-activity-badge';
import { APP_NAME } from '@/constants/app';
import { isWaitingForChat, lateBy, overdueLabel } from '@/lib/triggers/lateness';
import { isReservedTrigger, lockedFieldsFor, RESERVED_TRIGGER_IDS, type ReservedLockableField } from '@/lib/triggers/reserved';
import { TriggerForm } from './trigger-form';

export function TriggerDetail({ trigger, onDeleted, onNavigateAway }: {
  trigger: TriggerView;
  onDeleted: () => void;
  onNavigateAway?: () => void;
}) {
  const id = trigger.id;
  const { data: recentRuns } = useRuns({ triggerId: id, limit: 20 });
  const update = useUpdateTrigger();
  const deleteTrigger = useDeleteTrigger();
  const runTrigger = useRunTrigger();
  const resetFailures = useResetTriggerFailures();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const deleteReturn=useRef<HTMLButtonElement|null>(null);

  const failing = trigger.consecutiveFailures >= 3;
  const lastFailedRun = (recentRuns ?? []).find((r) => r.status === 'failed');
  const managed = isReservedTrigger(id);
  const isHeartbeat = id === RESERVED_TRIGGER_IDS.heartbeat;
  const overdue = overdueLabel(trigger);

  return (
    <div className="space-y-6">
      {overdue && (
        <Callout as="p" padding="md" density="row" tone={"warning"} >
          {overdue}.{' '}
          {isWaitingForChat(trigger)
            ? 'It goes when the chat is free or its Hold is released.'
            : `Check the computer has free disk space. If this stays, restart ${APP_NAME}.`}
        </Callout>
      )}
      {failing && (
        <Callout padding="md" density="comfortable" tone={"error"} className="flex items-start gap-3">
          <AlertTriangle size={16} className="text-destructive mt-0.5 flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-destructive">
              This schedule has failed {trigger.consecutiveFailures} times in a row.
            </p>
            {(trigger.disabledReason || lastFailedRun?.errorMessage) && (
              <p className="text-[12px] text-muted-foreground mt-1">
                Last error: <span className="font-mono">{trigger.disabledReason ?? lastFailedRun?.errorMessage}</span>
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2 mt-2">
              {lastFailedRun && (
                <Button asChild variant="secondary" size="sm"><Link href={`/runs/${lastFailedRun.id}`}
                  onNavigate={onNavigateAway}>
                  View last failed run
                </Link></Button>
              )}
              {trigger.enabled && (
                <Button
                  onClick={() => update.mutate({ id, enabled: false })}
                  variant="secondary"
                  size="sm"
                >
                  Pause it
                </Button>
              )}
              <Button
                onClick={() => resetFailures.mutate(id)}
                variant="secondary"
                size="sm"
                className="flex items-center gap-1"
              >
                <RotateCcw size={11} />
                Reset failure count
              </Button>
            </div>
          </div>
        </Callout>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={() => runTrigger.mutate(id)}
          disabled={runTrigger.isPending}
          variant="primary"
          size="md"
          className="flex items-center gap-1.5"
        >
          <Play size={14} />
          {runTrigger.isPending ? 'Starting…' : 'Run now'}
        </Button>
        <Button
          onClick={() => update.mutate({ id, enabled: !trigger.enabled })}
          variant="secondary"
          size="sm"
          className="flex items-center gap-1.5"
        >
          {trigger.enabled ? <PauseCircle size={14} /> : <PlayCircle size={14} />}
          {trigger.enabled ? 'Pause' : 'Resume'}
        </Button>
        {!managed && (
          <Button
            onClick={(event) => { deleteReturn.current=event.currentTarget; setConfirmingDelete(true); }}
            variant="secondary"
            size="sm"
            tone="danger"
            className="flex items-center gap-1.5 ml-auto"
          >
            <Trash2 size={14} />
            Delete
          </Button>
        )}
      </div>

      {managed && (
        <Card padding="md" density="row" className="flex items-center gap-2">
          <span className="flex-1">
            This schedule is managed by the app. {describeLocks(lockedFieldsFor(id))} It is turned off
            rather than deleted.{isHeartbeat ? ' More options are in Settings > Heartbeat.' : ''}
          </span>
          <Button
            onClick={() => openSettings(isHeartbeat ? 'heartbeat' : 'general')}
            variant="link"
            size="sm"
            className="flex-shrink-0"
          >
            Open settings
          </Button>
        </Card>
      )}

      <TriggerForm key={id} trigger={trigger} onNavigateAway={onNavigateAway} />

      {trigger.kind === 'webhook' && trigger.webhookPublicId && (
        <section>
          <h2 className="text-[11px] text-muted-foreground mb-2">Webhook endpoint</h2>
          <code className="ri-trigger-secret block p-3 rounded-md border border-border bg-card text-xs font-mono break-all">
            POST /api/webhooks/triggers/{trigger.webhookPublicId}
          </code>
          <p className="text-[11px] text-muted-foreground mt-1">
            Sign body with HMAC-SHA256 using your stored secret. Send hex as <code>X-Signature</code> and the
            plaintext as <code>X-Webhook-Secret</code>.
          </p>
        </section>
      )}

      <section>
        <h2 className="text-[11px] text-muted-foreground mb-2">Recent runs</h2>
        {recentRuns && recentRuns.length === 0 && <p className="text-sm text-muted-foreground">No runs yet.</p>}
        {recentRuns && recentRuns.length > 0 && (
          <div className="space-y-1">
            {recentRuns.slice(0, 10).map((run) => (
              <RunRowSmall key={run.id} run={run} onNavigateAway={onNavigateAway} />
            ))}
          </div>
        )}
      </section>

      <AlertDialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
          <AlertDialogContent onCloseAutoFocus={(event)=>{event.preventDefault();deleteReturn.current?.focus();}}>
            <AlertDialogTitle>Delete this schedule?</AlertDialogTitle>
            <AlertDialogDescription>
              Its past runs stay. Only the schedule and its future runs are removed.
            </AlertDialogDescription>
            <AlertDialogFooter>
              <Button
                onClick={() => setConfirmingDelete(false)}
                variant="ghost"
                size="sm"
              >
                Cancel
              </Button>
              <Button
                onClick={() => deleteTrigger.mutate(id, { onSuccess: onDeleted })}
                disabled={deleteTrigger.isPending}
                variant="destructive"
                size="sm"
                tone="danger"
              >
                Delete
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function RunRowSmall({ run, onNavigateAway }: { run: RunRecord; onNavigateAway?: () => void }) {
  const late = run.startedAt ? lateBy(run.scheduledFor, run.startedAt) : null;
  const terminal =
    run.status === 'completed' || run.status === 'failed' || run.status === 'skipped' || run.status === 'cancelled'
      ? run.status
      : undefined;
  return (
    <Card as={Link} padding="sm" shadow
      href={run.chatSessionId ? `/?session=${run.chatSessionId}` : `/runs/${run.id}`}
      onNavigate={onNavigateAway}
      className="flex items-center gap-3"
    >
      <RunActivityBadge runId={run.id} terminalStatus={terminal} />
      <span className="flex-1 truncate text-muted-foreground text-[12px]">
        {run.status === 'failed'
          ? run.errorMessage ?? run.summary ?? '-'
          : run.status === 'skipped' && run.statusReason
            ? describeSkip(run.statusReason)
            : run.summary ?? '-'}
      </span>
      {late && <span className="text-[10px] text-amber-700 dark:text-amber-400 tabular-nums whitespace-nowrap">{late} late</span>}
      <span className="text-[10px] text-muted-foreground tabular-nums whitespace-nowrap">
        {run.startedAt ? humanize(run.startedAt) : '-'}
      </span>
      {run.costUsd != null && run.costUsd > 0 && (
        <span className="text-[10px] text-muted-foreground tabular-nums whitespace-nowrap">
          ${(run.costUsd ?? 0).toFixed(4)}
        </span>
      )}
    </Card>
  );
}

const SKIP_REASONS: Record<string, string> = {
  trigger_busy: 'Skipped: its last run was still going',
  execution_busy: 'Skipped: another run was going in the same folder',
  coalesced_into_active: 'Added to the turn already under way',
  chat_busy: 'Skipped: the chat was busy',
  chat_paused: 'Skipped: the chat’s incoming messages were paused',
};

/** Why a fire didn't run, in words. Unlisted reasons read as their code. */
function describeSkip(reason: string): string {
  return SKIP_REASONS[reason] ?? `Skipped: ${reason.replaceAll('_', ' ')}`;
}

const LOCK_LABELS: Record<ReservedLockableField, string> = {
  name: 'name',
  description: 'description',
  prompt: 'message',
  targetKind: 'target',
  kind: 'timing type',
  concurrencyPolicy: 'overlap rule',
  catchUpPolicy: 'missed-run rule',
  timeoutSeconds: 'time limit',
};

/** "Its name, description, and target are locked." from a lock list. */
function describeLocks(fields: readonly ReservedLockableField[]): string {
  const labels = fields.map((f) => LOCK_LABELS[f]);
  if (labels.length === 0) return '';
  const list =
    labels.length === 1
      ? labels[0]
      : labels.length === 2
        ? `${labels[0]} and ${labels[1]}`
        : `${labels.slice(0, -1).join(', ')}, and ${labels[labels.length - 1]}`;
  return `Its ${list} are locked.`;
}

function humanize(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

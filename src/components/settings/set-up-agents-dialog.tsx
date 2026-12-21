'use client';

/**
 * Set a computer up once (docs/multi-device-spec.md, item 3): every agent
 * for one computer in one dialog, each saying what will happen there. A copy
 * of the project already on that computer is used as it is (found by its Git
 * remote), otherwise it's copied from Git. Anything that needs a choice opens
 * that agent's own setup. Each agent is set up through the same single-agent
 * setup, a couple at a time, and a failure stays on its row with Try again
 * without stopping the others. Defaults are left alone.
 */

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/system/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/system/dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { SetupAgentDialog } from '@/components/agents/setup-agent-dialog';
import { apiErrorText } from '@/lib/api/client';
import { devicesApi, type DeviceSetupPlan } from '@/lib/api/devices';
import { workspacesApi } from '@/lib/api/workspaces';
import { cn } from '@/lib/utils';

type Row = DeviceSetupPlan['agents'][number];
type Progress = { state: 'working' } | { state: 'done' } | { state: 'failed'; message: string } | { state: 'needs_you'; message: string };

/** How many agents are set up at once: copies can be large. */
const AT_ONCE = 2;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What happens to an agent here, in a line. */
function rowLine(row: Row): string {
  if (row.state === 'ready') return row.folder ? `Ready, in ${row.folder}` : 'Ready';
  if (row.state === 'use_copy') return `Use the copy at ${row.folder}`;
  if (row.state === 'copy') return `Copy it from Git into ${row.folder}`;
  return row.reason ?? 'Needs you';
}

export function SetUpAgentsDialog({
  device,
  open,
  onOpenChange,
}: {
  device: { id: string; name: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const plan = useQuery({
    enabled: open,
    queryKey: ['devices', device.id, 'setup-plan'],
    queryFn: () => devicesApi.setupPlan(device.id),
    staleTime: 0,
    retry: false,
  });
  // Agents the person unticked. Every agent that can be set up starts ticked.
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [running, setRunning] = useState(false);
  const [single, setSingle] = useState<Row | null>(null);

  const rows = plan.data?.agents ?? [];
  const ready = rows.filter((r) => r.state === 'ready');
  const doable = rows.filter((r) => r.state === 'use_copy' || r.state === 'copy');
  const needsYou = rows.filter((r) => r.state === 'needs_you');
  const pending = doable.filter((r) => !skipped.has(r.agentId) && progress[r.agentId]?.state !== 'done');

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['devices'] });
    void queryClient.invalidateQueries({ queryKey: ['workspaces'] });
  };

  const setUpOne = async (row: Row) => {
    setProgress((p) => ({ ...p, [row.agentId]: { state: 'working' } }));
    try {
      const outcome = await workspacesApi.setUp(row.agentId, {
        deviceId: device.id,
        how: row.state === 'use_copy' ? 'existing' : 'copy',
        folder: row.state === 'use_copy' ? row.folder : null,
      });
      const missing = outcome.missing.map((m) => m.alias);
      setProgress((p) => ({
        ...p,
        [row.agentId]: missing.length
          ? { state: 'needs_you', message: `Set up. Choose where ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'}.` }
          : { state: 'done' },
      }));
    } catch (err) {
      setProgress((p) => ({ ...p, [row.agentId]: { state: 'failed', message: apiErrorText(err) } }));
    }
  };

  const setUpAll = async (targets: Row[]) => {
    setRunning(true);
    let next = 0;
    const work = async () => {
      for (let i = next++; i < targets.length; i = next++) await setUpOne(targets[i]!);
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, targets.length) }, work));
    setRunning(false);
    refresh();
  };

  const toggle = (id: string, on: boolean) =>
    setSkipped((s) => {
      const next = new Set(s);
      if (on) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !running && onOpenChange(next)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Set up agents on {device.name}</DialogTitle>
            <DialogDescription>
              Each agent gets its project on {device.name}, so its chats can run there. A copy already there is used as it is.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            {plan.isLoading && (
              <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
                <Loader2 size={14} className="animate-spin" /> Checking {device.name}…
              </p>
            )}
            {plan.error && <p className="text-[13px] text-destructive">{apiErrorText(plan.error)}</p>}
            {plan.data && (
              <>
                {ready.length > 0 && <p className="text-[13px] text-muted-foreground">{plural(ready.length, 'agent is', 'agents are')} ready there.</p>}
                {doable.length + needsYou.length === 0 && <p className="text-[13px] text-foreground">Every agent is set up on {device.name}.</p>}
                {doable.length > 0 && (
                  <ul className="space-y-1.5" data-setup-rows>
                    {doable.map((row) => {
                      const state = progress[row.agentId];
                      const ticked = !skipped.has(row.agentId);
                      return (
                        <li key={row.agentId} className="flex items-start gap-2.5" data-agent={row.agentId}>
                          <Checkbox
                            checked={state?.state === 'done' || ticked}
                            disabled={running || state?.state === 'done'}
                            onCheckedChange={(v) => toggle(row.agentId, v === true)}
                            aria-label={`Set up ${row.agentName}`}
                            className="mt-0.5"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[13px] font-medium text-foreground">{row.agentName}</p>
                            <p className={cn('break-words text-xs', state?.state === 'failed' ? 'text-destructive' : 'text-muted-foreground')} data-row-line>
                              {state?.state === 'done' ? 'Set up' : state?.state === 'failed' || state?.state === 'needs_you' ? state.message : rowLine(row)}
                            </p>
                          </div>
                          {state?.state === 'working' && <Loader2 size={14} className="mt-0.5 flex-shrink-0 animate-spin text-muted-foreground" />}
                          {state?.state === 'done' && <Check size={14} className="mt-0.5 flex-shrink-0 text-emerald-500" />}
                          {state?.state === 'failed' && !running && (
                            <Button type="button" variant="ghost" size="xs" onClick={() => void setUpAll([row])}>
                              Try again
                            </Button>
                          )}
                          {state?.state === 'needs_you' && !running && (
                            <Button type="button" variant="ghost" size="xs" onClick={() => setSingle(row)}>
                              Finish…
                            </Button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {needsYou.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-muted-foreground">Needs you</p>
                    <ul className="space-y-1.5">
                      {needsYou.map((row) => (
                        <li key={row.agentId} className="flex items-start gap-2.5" data-agent={row.agentId}>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[13px] font-medium text-foreground">{row.agentName}</p>
                            <p className="break-words text-xs text-muted-foreground">{rowLine(row)}</p>
                          </div>
                          <Button type="button" variant="ghost" size="xs" disabled={running} onClick={() => setSingle(row)}>
                            Set up…
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" disabled={running} onClick={() => onOpenChange(false)}>
              {Object.values(progress).some((p) => p.state === 'done') ? 'Done' : 'Cancel'}
            </Button>
            {pending.length > 0 && (
              <Button type="button" variant="primary" size="sm" disabled={running} onClick={() => void setUpAll(pending)}>
                {running ? <Loader2 size={12} className="animate-spin" /> : null}
                Set up {plural(pending.length, 'agent')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {single && (
        <SetupAgentDialog
          workspaceId={single.agentId}
          agentName={single.agentName}
          device={device}
          open={!!single}
          onOpenChange={(next) => !next && setSingle(null)}
          onReady={() => {
            setProgress((p) => ({ ...p, [single.agentId]: { state: 'done' } }));
            setSingle(null);
            refresh();
            void plan.refetch();
          }}
        />
      )}
    </>
  );
}

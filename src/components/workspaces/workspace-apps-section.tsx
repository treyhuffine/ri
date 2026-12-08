'use client';
import { Card } from '@/components/system/card';

import { Callout } from '@/components/system/callout';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, AppWindow, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/system/button';
import { useConfirm } from '@/components/system/confirm-dialog';
import { useAllowApp } from '@/components/apps/allow-app';
import { allowConsequence } from '@/lib/integrations/app-access-copy';
import { trpc, trpcClient } from '@/lib/trpc/client';

/**
 * Which personal apps an agent may use (docs/personal-apps.md). Allowing one is an access decision,
 * so Ri says what it means first, then the app asks what this agent may do: in Ri's own dialog for an
 * app Ri installed, or on the app's consent screen (useAllowApp). Each agent connects with its own
 * OAuth client and token, so that choice belongs to this agent alone.
 */
export function WorkspaceAppsSection({ workspaceId, workspaceName }: { workspaceId: string; workspaceName: string }) {
  const apps = useQuery(trpc.personalApps.list.queryOptions());
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const allowApp = useAllowApp();
  const [error, setError] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: trpc.personalApps.pathKey() });
  const returnTo = typeof window === 'undefined' ? undefined : `${window.location.pathname}${window.location.search}`;

  const allow = useMutation({
    mutationFn: async (app: { id: string; name: string; serverId?: string }) => {
      // Already allowed and waiting on the app: only the app's own question is left.
      if (app.serverId) return void await allowApp.allow(app.serverId);
      const go = await confirm({
        title: `Let ${workspaceName} use ${app.name}?`,
        description: allowConsequence(app.name, workspaceName),
        confirmLabel: 'Continue',
      });
      if (!go) return;
      const start = await trpcClient.personalApps.allow.mutate({ appId: app.id, workspaceId, returnTo });
      await refresh();
      if (start.requiresAuth) await allowApp.allow(start.serverId);
    },
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
    onSuccess: () => setError(null),
  });
  const remove = useMutation({
    mutationFn: async (app: { id: string; name: string }) => {
      const go = await confirm({
        title: `Stop ${workspaceName} using ${app.name}?`,
        description: `${workspaceName} loses ${app.name}'s tools and Ri forgets this agent's sign-in to it. ${app.name} keeps its own data. To end its access in ${app.name} too, disconnect this agent in ${app.name}'s settings.`,
        confirmLabel: 'Stop using it',
        tone: 'destructive',
      });
      if (!go) return;
      await trpcClient.personalApps.disallow.mutate({ appId: app.id, workspaceId });
      await refresh();
    },
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
    onSuccess: () => setError(null),
  });

  const list = apps.data ?? [];
  return (
    <div className="space-y-3">
      <div>
        <h4 className="text-[13px] font-medium text-foreground">Your own apps</h4>
        <p className="text-[12px] leading-normal text-muted-foreground">
          Apps you built or added to Ri that this agent may use. Each one asks what this agent may see.
        </p>
      </div>

      {error && (
        <Callout padding="sm" tone={"error"} role="alert" className="flex items-start gap-2">
          <AlertCircle size={14} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </Callout>
      )}

      {apps.isPending ? (
        <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground"><Loader2 size={14} className="animate-spin" /> Loading apps…</div>
      ) : list.length === 0 ? (
        <p className="text-xs text-muted-foreground">No apps yet. Add one from Apps.</p>
      ) : (
        <Card as="ul" padding="none" surface="plain" className="divide-y divide-border">
          {list.map((app) => {
            const mine = app.agents.find((place) => place.place.kind === 'agent' && place.place.workspaceId === workspaceId);
            const busy = (allow.isPending && allow.variables?.id === app.id) || (remove.isPending && remove.variables?.id === app.id);
            return (
              <li key={app.id} className="flex items-center gap-3 px-3 py-2">
                <AppWindow size={14} className="shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px] font-medium text-foreground">{app.name}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {!mine ? 'Not allowed' : mine.status === 'connected' ? 'Allowed' : mine.status === 'sign_in' ? `Waiting for you to allow it in ${app.name}` : mine.error ?? `${app.name} isn't answering`}
                  </p>
                </div>
                {mine && mine.status !== 'connected' && (
                  <Button
                    disabled={busy || allowApp.checking}
                    onClick={() => allow.mutate({ id: app.id, name: app.name, serverId: mine.serverId })}
                    variant="secondary"
                    size="xs"
                  >
                    {mine.status === 'sign_in' ? 'Continue' : 'Reconnect'}
                  </Button>
                )}
                {mine
                  ? <Button
                    disabled={busy}
                    onClick={() => remove.mutate({ id: app.id, name: app.name })}
                    variant="ghost"
                    size="xs"
                  >Remove</Button>
                  : <Button
                    disabled={busy}
                    onClick={() => allow.mutate({ id: app.id, name: app.name })}
                    variant="secondary"
                    size="xs"
                  >Allow</Button>}
              </li>
            );
          })}
        </Card>
      )}
      {allowApp.dialog}
    </div>
  );
}

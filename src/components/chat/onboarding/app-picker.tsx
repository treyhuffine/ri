'use client';
import { MenuAction } from '@/components/system/menu-action';
import { Card } from '@/components/system/card';
import { Field } from '@/components/system/field';
import { Button } from '@/components/system/button';
import { IntegrationLogo } from '@/components/integrations/integration-logo';
import { integrationMeta } from '@/components/integrations/integration-meta';
import type { Connection, ProviderStatus } from '@/components/settings/sections/integrations/types';
import { openSettings, useSettingsStore } from '@/components/settings/settings-store';
import { trpcClient } from '@/lib/trpc/client';

import { useQuery } from '@tanstack/react-query';
import { Check, Loader2, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Tip } from '@/components/ui/tip';

/**
 * The apps most people want first, in this order. Only ones the integration
 * engine offers are shown, and search reaches every other one.
 */
export const POPULAR_APPS = ['google', 'slack', 'notion', 'linear', 'github', 'microsoft', 'granola', 'todoist', 'asana', 'hubspot'];

/** How many search results to show before pointing at the full catalog. */
const SEARCH_LIMIT = 8;

interface Catalog {
  providers: ProviderStatus[];
  connections: Connection[];
}

/**
 * The apps Ri can connect to and the ones it has. Connecting happens in
 * Settings or on a sign-in page, so coming back from either looks again.
 */
export function useAppCatalog(enabled = true) {
  const { data, isLoading, refetch } = useQuery({
    queryKey: ['integrations', 'onboarding-catalog'],
    queryFn: async (): Promise<Catalog> => {
      const [status, connections] = await Promise.all([
        trpcClient.integrations.statusGet.query({}),
        trpcClient.integrations.connectionsGet.query({}),
      ]);
      return { providers: status.providers, connections: connections.connections };
    },
    enabled,
    refetchOnWindowFocus: true,
  });
  // Settings is where the connecting happens, so its closing is the moment
  // something may have changed.
  const { open: settingsOpen } = useSettingsStore();
  const wasOpen = useRef(settingsOpen);
  useEffect(() => {
    if (wasOpen.current && !settingsOpen) void refetch();
    wasOpen.current = settingsOpen;
  }, [settingsOpen, refetch]);

  const connected = useMemo(() => new Set((data?.connections ?? []).map((c) => c.providerId)), [data?.connections]);
  return {
    data,
    isLoading,
    connected,
    connectedNames: (data?.providers ?? []).filter((p) => connected.has(p.id)).map((p) => p.displayName),
  };
}

/**
 * A row of popular apps and a search over all of them. Picking one opens its
 * page in Settings, Plugins, where every way of connecting already lives
 * (signing in, a key, an app of your own), rather than a second copy of that
 * here.
 */
export function AppPicker() {
  const { data, isLoading, connected } = useAppCatalog();
  const [query, setQuery] = useState('');
  const byId = useMemo(() => new Map((data?.providers ?? []).map((p) => [p.id, p])), [data?.providers]);
  const popular = POPULAR_APPS.map((id) => byId.get(id)).filter((p): p is ProviderStatus => !!p);

  const q = query.trim().toLowerCase();
  const results = useMemo(() => {
    if (!q) return [];
    return (data?.providers ?? []).filter((p) => {
      const meta = integrationMeta(p.id);
      return (
        p.displayName.toLowerCase().includes(q) ||
        p.id.includes(q) ||
        meta.description.toLowerCase().includes(q) ||
        meta.category.toLowerCase().includes(q)
      );
    });
  }, [data?.providers, q]);

  const open = (p: ProviderStatus) => openSettings('plugins', { anchor: `integrations:${p.id}` });

  return (
    <div>
      {isLoading ? (
        <div className="flex items-center gap-2 px-1 py-6 text-[11px] text-muted-foreground">
          <Loader2 size={12} className="animate-spin" /> Loading apps…
        </div>
      ) : (
        <>
          <div
            className="-mx-1 flex snap-x gap-1.5 overflow-x-auto px-1 pb-1.5 [scrollbar-width:thin]"
            style={{ maskImage: 'linear-gradient(to right, black calc(100% - 24px), transparent)' }}
          >
            {popular.map((p) => (
              <AppTile key={p.id} provider={p} connected={connected.has(p.id)} onOpen={() => open(p)} />
            ))}
          </div>

          <Field
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={data ? `Search all ${data.providers.length} apps` : 'Search apps'}
            aria-label="Search apps"
            className={'min-w-0 flex-1'}
            leading={<Search />}
          />

          {q && (
            <div className="mt-1.5 flex flex-col">
              {results.length === 0 ? (
                <p className="px-1 py-2 text-[11px] text-muted-foreground">
                  Nothing by that name.{' '}
                  <Button
                    type="button"
                    onClick={() => openSettings('plugins', { anchor: 'integrations' })}
                    variant="link"
                    size="md"
                  >
                    Add your own in Settings
                  </Button>
                  , any MCP server works.
                </p>
              ) : (
                results.slice(0, SEARCH_LIMIT).map((p) => (
                  <MenuAction density="compact"
                    key={p.id}
                    type="button"
                    onClick={() => open(p)}
                    className="flex items-center gap-2.5 text-left"
                  >
                    <IntegrationLogo providerId={p.id} name={p.displayName} size={26} />
                    <span className="flex min-w-0 flex-1 flex-col leading-tight">
                      <span className="truncate text-[12px] font-medium text-foreground">{p.displayName}</span>
                      <span className="truncate text-[10.5px] text-muted-foreground">{integrationMeta(p.id).description}</span>
                    </span>
                    <ConnectState connected={connected.has(p.id)} />
                  </MenuAction>
                ))
              )}
              {results.length > SEARCH_LIMIT && (
                <Button
                  type="button"
                  onClick={() => openSettings('plugins', { anchor: 'integrations' })}
                  variant="link"
                  size="md"
                  className="self-start"
                >
                  {results.length - SEARCH_LIMIT} more in Settings
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function AppTile({ provider, connected, onOpen }: { provider: ProviderStatus; connected: boolean; onOpen: () => void }) {
  return (
    <Tip label={integrationMeta(provider.id).description}>
      <Card as="button" padding="sm" shadow
        type="button"
        onClick={onOpen}
        className="flex w-[7.5rem] flex-shrink-0 snap-start flex-col items-start gap-2 text-left"
      >
        <IntegrationLogo providerId={provider.id} name={provider.displayName} size={30} />
        <span className="flex w-full flex-col leading-tight">
          <span className="truncate text-[12px] font-medium text-foreground">{provider.displayName}</span>
          <ConnectState connected={connected} />
        </span>
      </Card>
    </Tip>
  );
}

function ConnectState({ connected }: { connected: boolean }) {
  return connected ? (
    <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-emerald-600 dark:text-emerald-400">
      <Check size={10} /> Connected
    </span>
  ) : (
    <span className="text-[10.5px] text-muted-foreground">Connect</span>
  );
}

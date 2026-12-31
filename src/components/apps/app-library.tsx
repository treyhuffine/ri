'use client';
import { openAppRoute } from './use-open-app';
import { InlineAction } from '@/components/system/inline-action';
import { Card } from '@/components/system/card';
import { MenuAction } from '@/components/system/menu-action';

import { Field } from '@/components/system/field';

import { useViewportTier } from '@/hooks/use-viewport-tier';

import { SegmentedControl } from '@/components/system/segmented-control';

import { IconButton } from '@/components/system/icon-button';
import { useCallback, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, BookOpen, Check, ChevronDown, Hammer, LayoutGrid, Loader2, MessageCircle, Plug, Plus, Search, Server, X } from 'lucide-react';
import { Button } from '@/components/system/button';

import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/system/menu';
import { IntegrationLogo } from '@/components/integrations/integration-logo';
import { IntegrationsSection } from '@/components/settings/sections/integrations-section';
import { connectedAppsQuery } from '@/components/mcp-apps/catalog';
import { McpServersSection } from '@/components/settings/sections/plugins/mcp-servers-section';
import { useSettingsStore } from '@/components/settings/settings-store';
import { INTEGRATION_LABELS } from '@/constants/integrations';
import { useDashboard } from '@/contexts/dashboard-context';
import { useStartSkill } from '@/hooks/use-start-skill';
import { trpc } from '@/lib/trpc/client';
import { cn } from '@/lib/utils';
import { AppHeader, PrimaryAction, QuietAction } from './app-header';
import { AppMark } from './app-mark';
import { filterLibrary, isSetupTarget, libraryItems, libraryLocation, libraryRoute, NO_SETUP, setupQuery, type LibraryFilter, type LibraryItem } from './library-model';
import { useLibrary } from './use-library';
import { LibraryChat } from './library-chat';

const FILTERS: { value: LibraryFilter; label: string }[] = [
  { value: 'all', label: 'All' }, { value: 'apps', label: INTEGRATION_LABELS.plural }, { value: 'skills', label: 'Skills' },
];

export function AppLibrary({ query, navigate }: {
  query: Record<string, string>;
  navigate: (route: string) => void;
}) {
  const location = libraryLocation(query);
  const qc = useQueryClient();
  const settings = useSettingsStore();
  const back = useCallback(() => {
    void qc.invalidateQueries({ queryKey: trpc.integrations.pathKey() });
    void qc.invalidateQueries({ queryKey: trpc.connectedApps.catalog.queryKey() });
    navigate(libraryRoute(query, NO_SETUP));
  }, [qc, navigate, query]);
  const accountNavigation = useMemo(() => ({
    page: location.application ? { kind: 'app' as const, id: location.application } : { kind: 'provider' as const, id: location.provider ?? '' },
    returnTo: `/apps${libraryRoute(query, {})}`, onBack: back }), [location.application, location.provider, query, back]);
  const mcpNavigation = useMemo(() => ({ serverId: location.mcp === 'new' ? null : location.mcp ?? null,
    returnTo: `/apps${libraryRoute(query, location.mcp === 'new' ? { mcp: undefined } : {})}`,
    onSelect: (id: string) => navigate(libraryRoute(query, { mcp: id })), onBack: back }), [location.mcp, query, navigate, back]);

  if (location.provider || location.application || location.mcp) return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <AppHeader title={location.mcp === 'new' ? 'Add custom MCP' : 'Connection'} mark={<LibraryMark />} onBack={back} subtitle="Accounts and access, shared with the rest of Ri." />
      <div className="min-h-0 flex-1 overflow-y-auto" data-settings-scroll>
        <div className="mx-auto max-w-3xl px-5 py-6 sm:px-8">
          {location.provider || location.application ? <IntegrationsSection active={!settings.open} navigation={accountNavigation} /> : <McpServersSection active={!settings.open} navigation={mcpNavigation} />}
        </div>
      </div>
    </div>
  );
  return <LibraryOverview query={query} navigate={navigate} />;
}

function LibraryOverview({ query, navigate }: Parameters<typeof AppLibrary>[0]) {
  const tier = useViewportTier();
  const sources = useLibrary();
  const connected = useQuery(connectedAppsQuery());
  const { openSkill } = useDashboard();
  const createSkill = useStartSkill();
  const [chatItem, setChatItem] = useState<LibraryItem | null>(null);
  const { mode, filter, search } = libraryLocation(query);
  const [searchDraft, setSearchDraft] = useState(search);
  // Back/Forward restores the exact library search. Typing itself stays local until navigation settles.
  const [lastSearch, setLastSearch] = useState(search);
  if (lastSearch !== search) { setLastSearch(search); setSearchDraft(search); }
  const items = useMemo(() => libraryItems({ connectedApps: connected.data, providers: sources.providers.data?.providers,
    connections: sources.connections.data?.connections, servers: sources.servers.data?.servers, skills: sources.skills.data?.skills }),
  [connected.data, sources.providers.data, sources.connections.data, sources.servers.data, sources.skills.data]);
  const visible = filterLibrary(items, mode, filter, searchDraft);
  const patch = (values: Record<string, string | undefined>) => navigate(libraryRoute(query, { q: searchDraft || undefined, ...values }));
  const open = (item: LibraryItem) => {
    const target = item.target;
    if (item.connectedAppId) navigate(openAppRoute(item.connectedAppId, connected.data));
    else if (isSetupTarget(target)) patch(setupQuery(target));
    else openSkill(target.ref);
  };
  const loading = [sources.providers, sources.connections, sources.servers, sources.skills].some(result => result.isPending);
  const failures = [
    { name: INTEGRATION_LABELS.plural, error: sources.providers.error ?? sources.connections.error, retry: () => { void sources.providers.refetch(); void sources.connections.refetch(); } },
    { name: 'Custom MCP servers', error: sources.servers.error, retry: () => { void sources.servers.refetch(); } },
    { name: 'Skills', error: sources.skills.error, retry: () => { void sources.skills.refetch(); } },
  ].filter(result => result.error);
  const installed = items.filter(item => item.added && !item.draft);
  const groups = mode === 'yours' ? [
    // Apps with screens of their own lead, then the services they work beside.
    { name: INTEGRATION_LABELS.plural, filter: 'apps' as const, items: visible.filter(item => item.kind !== 'skills' && !item.draft).sort((a, b) => Number(!a.view) - Number(!b.view)) },
    { name: 'Skills', filter: 'skills' as const, items: visible.filter(item => item.kind === 'skills' && !item.draft) },
    { name: 'In progress', filter: undefined, items: visible.filter(item => item.draft) },
  ] : [{ name: INTEGRATION_LABELS.plural, filter: 'apps' as const, items: visible }];

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <AppHeader mark={<LibraryMark />} title="Apps" subtitle={LIBRARY_SUBTITLE}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <QuietAction icon={<Hammer size={13} />}>
              Build <ChevronDown size={11} />
            </QuietAction>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <MenuAction kind="menu" disabled={createSkill.isPending} onSelect={createSkill.start}>
              <BookOpen size={15} />
              <MenuCopy label="Create a skill" detail="Teach your agent a repeatable workflow." />
            </MenuAction>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <PrimaryAction icon={<Plus size={13} />}>
              Add <ChevronDown size={11} />
            </PrimaryAction>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <MenuAction kind="menu" onSelect={() => patch({ browse: 'discover', filter: undefined })}>
              <Search size={15} />
              <MenuCopy label="Browse catalog" detail="Find something to add to your library." />
            </MenuAction>
            <MenuAction kind="menu" onSelect={() => patch({ browse: 'discover', filter: 'apps' })}>
              <Plug size={15} />
              <MenuCopy label="Connect an app" detail="Bring an account, like Gmail or Slack, and its tools into Ri." />
            </MenuAction>
            <MenuAction kind="menu" onSelect={() => patch({ mcp: 'new' })}>
              <Server size={15} />
              <MenuCopy label="Add custom MCP" detail="Connect a server and its tools." />
            </MenuAction>
          </DropdownMenuContent>
        </DropdownMenu>
      </AppHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="@container mx-auto w-full max-w-5xl space-y-6 px-5 py-5 sm:px-8 sm:py-7">
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border">
            <SegmentedControl
              mode="choice"
              ariaLabel="Library views"
              size={tier === 'phone' ? 'touch' : 'compact'}
              value={mode}
              onChange={(value) => patch({ browse: value === 'discover' ? 'discover' : undefined })}
              options={[
                { value: 'yours', label: 'Your library', count: installed.length },
                { value: 'discover', label: 'Discover' },
              ]}
            />
            <p className="pb-3 text-xs text-muted-foreground">
              {mode === 'yours'
                ? 'Added once, available where you work.'
                : 'Connect an account and choose what Ri can use.'}
            </p>
          </div>
          <div className="space-y-3">
            <Field
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              onBlur={() => {
                if (searchDraft !== search) patch({});
              }}
              placeholder={
                mode === 'yours' ? 'Search apps and skills' : 'Search the catalog'
              }
              aria-label="Search library"
              leading={<Search />}
              trailing={
                <>
                  {searchDraft && (
                    <IconButton
                      type="button"
                      onClick={() => {
                        setSearchDraft('');
                        navigate(libraryRoute(query, { q: undefined }));
                      }}
                      label="Clear search"
                      variant="ghost"
                      size="sm"
                    >
                      <X size={15} />
                    </IconButton>
                  )}
                </>
              }
              className="relative"
            />
            <SegmentedControl
              mode="choice"
              ariaLabel="Filter library"
              size={tier === 'phone' ? 'touch' : 'compact'}
              value={filter}
              onChange={(value) => patch({ filter: value === 'all' ? undefined : value })}
              options={FILTERS}
            />
          </div>
          {failures.map((failure) => (
            <div
              key={failure.name}
              role="alert"
              className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/20 px-3 py-2 text-xs"
            >
              <span className="flex-1 text-destructive">
                {failure.name} could not load. {failure.error?.message}
              </span>
              <Button onClick={failure.retry} variant="ghost" size="xs">
                Retry
              </Button>
            </div>
          ))}
          {loading && (
            <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 size={13} className="animate-spin" />
              Loading your library…
            </p>
          )}
          {groups
            .filter((group) => group.items.length)
            .map((group) => (
              <section key={group.name} aria-label={group.name} className="space-y-3">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs font-semibold text-foreground">{group.name}</h2>
                  <span className="text-xs tabular-nums text-muted-foreground">{group.items.length}</span>
                </div>
                <div className="grid grid-cols-1 gap-3 @xl:grid-cols-2 @4xl:grid-cols-3">
                  {(filter === 'all' && mode === 'yours' && group.name !== 'In progress'
                    ? group.items.slice(0, 6)
                    : group.items
                  ).map((item) => (
                    <LibraryCard
                      key={item.key}
                      item={item}
                      open={() => open(item)}
                      chat={() => setChatItem(item)}
                    />
                  ))}
                </div>
                {filter === 'all' &&
                  mode === 'yours' &&
                  group.name !== 'In progress' &&
                  group.items.length > 6 && (
                    <Button
                      type="button"
                      onClick={() => patch({ filter: group.filter })}
                      variant="ghost"
                      size="sm"
                    >
                      Show all {group.items.length} {group.name.toLowerCase()}
                    </Button>
                  )}
              </section>
            ))}
          {!loading &&
            !visible.length &&
            (mode === 'yours' || filter !== 'all') && (
              <div className="flex flex-col items-center rounded-xl border border-dashed px-6 py-10 text-center">
                {filter === 'skills' ? (
                  <BookOpen size={24} className="mb-3 text-muted-foreground" />
                ) : (
                  <LayoutGrid size={24} className="mb-3 text-muted-foreground" />
                )}
                <h2 className="text-sm font-medium">
                  {searchDraft
                    ? 'Nothing matches your search'
                    : filter === 'skills'
                      ? 'Teach your agent a way of working'
                      : 'Make room for the tools you need'}
                </h2>
                <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                  {searchDraft
                    ? 'Try a different name, account, or workflow.'
                    : filter === 'skills'
                      ? 'Create a skill for a workflow you repeat. It will appear here alongside your apps.'
                      : 'Connect an app like Gmail or Slack, or create a skill for a workflow you repeat.'}
                </p>
                <Button
                  onClick={
                    searchDraft
                      ? () => {
                          setSearchDraft('');
                          navigate(libraryRoute(query, { q: undefined }));
                        }
                      : filter === 'skills'
                        ? createSkill.start
                        : () => patch({ browse: 'discover' })
                  }
                  variant="secondary"
                  size="sm"
                  className="mt-4"
                >
                  {searchDraft ? 'Clear search' : filter === 'skills' ? 'Create a skill' : 'Discover apps'}
                </Button>
              </div>
            )}
          {mode === 'yours' && installed.length > 0 && (
            <Button
              type="button"
              onClick={() => patch({ browse: 'discover', filter: undefined })}
              variant="ghost"
              size="sm"
              className="flex items-center gap-2"
            >
              <Plus size={14} />
              Find something else for your work
              <ArrowUpRight size={12} />
            </Button>
          )}
        </div>
      </div>
      <LibraryChat item={chatItem} onClose={() => setChatItem(null)} />
    </div>
  );
}

/** What the library holds, in the person's words: Ri is the app that brings their apps together. */
export const LIBRARY_SUBTITLE = 'Your own apps, services like Gmail and Slack, and the skills your agents use.';

function LibraryMark() { return <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><LayoutGrid size={16} /></span>; }
function MenuCopy({ label, detail }: { label: string; detail: string }) { return <span><span className="block text-xs font-medium">{label}</span><span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{detail}</span></span>; }

function LibraryCard({ item, open, chat }: { item: LibraryItem; open: () => void; chat: () => void }) {
  const logo = item.logo ?? item.providerId;
  return <Card as="article" padding="lg" shadow className="group flex min-w-0 flex-col">
    <InlineAction   type="button" onClick={open} aria-label={`Details for ${item.name}`} className="flex min-w-0 items-start gap-3 text-left">
      {logo ? <IntegrationLogo providerId={logo} name={item.name} size={36} /> : item.kind === 'skills' ? <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><BookOpen size={18} /></span> : item.target.kind === 'mcp' ? <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Server size={18} /></span> : <AppMark name={item.name} size="lg" />}
      <div className="min-w-0 flex-1"><h3 className="truncate text-sm font-semibold">{item.name}</h3><p className="mt-1 line-clamp-2 break-words text-xs leading-relaxed text-muted-foreground">{item.description}</p></div>
    </InlineAction>
    <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      {item.chat && !item.draft && <span className="inline-flex items-center gap-1"><MessageCircle size={11} />{item.kind === 'skills' ? 'Agent workflow' : 'Works in chat'}</span>}
      {item.view && <span className="inline-flex items-center gap-1"><LayoutGrid size={11} />Opens in Ri</span>}
      {item.draft && <span className="inline-flex items-center gap-1"><Hammer size={11} />In progress</span>}
    </div>
    <div className="mt-auto flex min-w-0 items-center justify-between gap-2 pt-4">
      <span className={cn('min-w-0 truncate text-[11px]', item.attention ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground')}>
        {item.added && !item.attention && !item.draft && <Check size={11} className="mr-1 inline" />}{item.status}
      </span>
      <div className="flex shrink-0 items-center gap-1">
        {item.chat && item.added && item.usable !== false && !item.draft && !item.attention && item.kind !== 'skills' && <Button
          onClick={chat}
          aria-label={`Use ${item.name} in chat`}
          variant="ghost"
          size="xs"
        >Use in chat</Button>}
        <Button
          onClick={open}
          variant="secondary"
          size="xs"
        >{item.draft ? 'Continue' : item.kind === 'skills' ? 'Edit skill' : item.view && item.usable !== false ? 'Open' : item.added ? 'Manage' : 'Connect'}</Button>
      </div>
    </div>
  </Card>;
}

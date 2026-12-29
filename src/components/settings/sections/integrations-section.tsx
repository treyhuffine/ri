'use client';
import { scrollParent } from '@/lib/client/scroll-parent';
import { Card } from '@/components/system/card';
import { Callout } from '@/components/system/callout';


import { Field } from '@/components/system/field';

import { INTEGRATION_LABELS } from '@/constants/integrations';
import { trpcClient } from '@/lib/trpc/client';
import { rpcQuery } from '@/lib/trpc/request-options';
/**
 * The Integrations tab of Plugins (./plugins-section.tsx): connect external
 * services so agents can act on your behalf. Two levels, like an app store:
 *
 *   - Catalog. Every provider is a tile whose only
 *     affordance is "open". Connected ones group at the top with the account
 *     they hold, the rest group by category, and search spans all of it.
 *   - Detail. One integration at a time: accounts (test, disconnect), the connect
 *     flow that fits the provider (OAuth sign-in, own OAuth app, or paste-a-key),
 *     the tools agents can call with an Ask first switch per write, and the
 *     Advanced bring-your-own OAuth app. Esc or "All integrations" steps back and
 *     the catalog keeps its scroll position.
 *
 * Single source of truth for connect mechanics is the engine API
 * (/integrations/status|connections|toolkits|connect|connectDirect|...). This pane
 * only adds presentation: logos (integration-logo.tsx) and grouping/copy
 * (integration-meta.ts). State and API calls live here; the views under
 * `./integrations/` are presentational.
 */
import { IntegrationLogo } from '@/components/integrations/integration-logo';
import { APPLICATION_LOGO, CATEGORY_ORDER, integrationMeta, type IntegrationCategory } from '@/components/integrations/integration-meta';
import { SettingsSkeleton } from '@/components/settings/settings-skeleton';
import { setSettingsAnchor, useSettingsStore } from '@/components/settings/settings-store';
import { APP_ANCHOR, PLUGIN_CREATE_ANCHORS } from './plugins/navigation';
import { Button } from '@/components/system/button';

import { HOTKEYS, matchesHotkey } from '@/constants/commands';
import { type HostedEndpointSelection } from '@/lib/client/integration-endpoint';
import { openIntegrationAuthorization } from '@/lib/client/desktop';
import { AlertCircle, CheckCircle2, Loader2, Plug, Search, Waypoints } from 'lucide-react';
import { toast } from 'sonner';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { hostedAccountRequestFields, hostedAccountSignedIn } from './integrations/hosted-account-request';
import { watchOAuthReturn } from './integrations/oauth-focus-refresh';
import { CatalogTile, GroupHeading } from './integrations/parts';
import { PreviousConnections } from './integrations/previous-connections';
import { ProviderDetail, type ProviderDetailProps } from './integrations/provider-detail';
import { SlackMcpAccessHelp } from './integrations/slack-mcp-access-help';
import { slackMcpAccessIssue } from '@/lib/integrations/slack-account-setup';
import { ApplicationDetail } from './integrations/application-detail';
import { SourcesPanel } from './integrations/sources-panel';
import { useManagedAccounts, useSourcesOverview } from '@/hooks/use-integration-sources';
import { APPLICATIONS, isApplicationId, parseManagedToolkitId } from '@/lib/integrations/sources/applications';
import type { ApplicationId } from '@/lib/integrations/sources/types';
import { connectedNotice } from '@/lib/integrations/connected-notice';
import {
	connectionIdentity,
	EMPTY_BYO_FORM,
	errMsg,
	isRegisteredMcp,
	oauthAppRedirectUri,
	type ApprovalMode,
	type AuthConfigSummary,
	type ByoForm,
	type Connection,
	type HostedConnectIntent,
	type ProviderStatus,
	type TestResult,
	type ToolkitInfo,
	type WritePolicyAction,
} from './integrations/types';

type View =
  | { kind: 'catalog' }
  | { kind: 'provider'; id: string }
  /** Connection sources (Composio), set up once. */
  | { kind: 'sources' }
  /** An application a managed source can connect (Gmail, Google Calendar). */
  | { kind: 'app'; id: ApplicationId };

const SOURCES_ANCHOR = 'integrations:sources';

function anchorFor(view: View): string {
  if (view.kind === 'provider') return `integrations:${view.id}`;
  if (view.kind === 'app') return `${APP_ANCHOR}${view.id}`;
  if (view.kind === 'sources') return SOURCES_ANCHOR;
  return 'integrations';
}

/** Where a managed application lives in the catalog when it isn't connected yet. */
const APP_CATEGORY: Record<ApplicationId, IntegrationCategory> = { gmail: 'Email', google_calendar: 'Productivity' };

const CATALOG: View = { kind: 'catalog' };

const byName = (a: { displayName: string }, b: { displayName: string }) => a.displayName.localeCompare(b.displayName);

/**
 * Tile subtitle for a connected provider: the account it holds, not the marketing
 * line. Several accounts show only the count. Naming one of them read as "the"
 * account, and it was rarely the one just connected.
 */
function connectedSubtitle(p: ProviderStatus, conns: Connection[]): string {
  if (conns.length > 1) return `${conns.length} accounts connected`;
  const who = conns.map(connectionIdentity).find((w) => w && w !== p.displayName);
  return who ?? integrationMeta(p.id).description;
}

export function IntegrationsSection({ active = true, navigation }: {
  active?: boolean;
  /** Apps can reuse account setup without opening or changing Settings: one provider's page, or one managed application's. */
  navigation?: { page: { kind: 'provider'; id: string } | { kind: 'app'; id: ApplicationId }; returnTo?: string; onBack: () => void };
}) {
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [toolkits, setToolkits] = useState<ToolkitInfo[]>([]);
  const [writePolicy, setWritePolicy] = useState<Record<string, WritePolicyAction>>({}); // actionId → effective approval mode
  const [redirectUri, setRedirectUri] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [activity, setActivity] = useState<string | null>(null);
  const [savedApp, setSavedApp] = useState<ProviderDetailProps['savedApp']>();
  const [pendingOAuth, setPendingOAuth] = useState<string | null>(null);
  const [pendingRegisteredOAuth, setPendingRegisteredOAuth] = useState<{ id: string; displayName: string; serverId?: string; authorizationId?: string; noticeId?: string | number } | null>(null);
  const [query, setQuery] = useState('');
  // A managed sign-in the browser just came back from (`?attempt=`), finished on its application's page.
  const [returnedAttempt, setReturnedAttempt] = useState<string | null>(null);
  const sourcesOverview = useSourcesOverview(active);
  const managedAccounts = useManagedAccounts(active);

  const [view, setView] = useState<View>(() => navigation ? navigation.page : CATALOG);
  const [advancedOpen, setAdvancedOpen] = useState(false); // detail view's "Use your own OAuth app"
  const rootRef = useRef<HTMLDivElement>(null);
  const catalogScroll = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusSearch = useRef(false);

  const [creds, setCreds] = useState<Record<string, Record<string, string>>>({});
  const [endpointSelections, setEndpointSelections] = useState<Record<string, HostedEndpointSelection>>({});
  const [serviceSel, setServiceSel] = useState<Record<string, string[]>>({}); // providerId → selected toolkit ids at connect (§5)
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({});
  const [testing, setTesting] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // BYO OAuth app state (per provider).
  const [byoConfigs, setByoConfigs] = useState<Record<string, AuthConfigSummary[]>>({});
  const [loadingApps, setLoadingApps] = useState<string | null>(null);
  const [byoForm, setByoForm] = useState<Record<string, ByoForm>>({});

  const providerScopes = useCallback(
    (providerId: string): string[] => {
      const set = new Set<string>();
      for (const t of toolkits) if (t.providerId === providerId) for (const s of t.scopes) set.add(s);
      return [...set];
    },
    [toolkits],
  );
  const providerToolkits = useCallback(
    (providerId: string): ToolkitInfo[] => toolkits.filter((t) => t.providerId === providerId),
    [toolkits],
  );
  /** Scopes to request at connect — only the user-selected services (default: all of them, §5). */
  const connectScopes = useCallback(
    (p: ProviderStatus): string[] => {
      const sel = serviceSel[p.id];
      if (!sel) return providerScopes(p.id);
      const set = new Set<string>();
      for (const t of toolkits) if (t.providerId === p.id && sel.includes(t.id)) for (const s of t.scopes) set.add(s);
      return [...set];
    },
    [serviceSel, toolkits, providerScopes],
  );
  const toggleService = (providerId: string, toolkitId: string) =>
    setServiceSel((prev) => {
      const all = toolkits.filter((t) => t.providerId === providerId).map((t) => t.id);
      const cur = prev[providerId] ?? all;
      const next = cur.includes(toolkitId) ? cur.filter((id) => id !== toolkitId) : [...cur, toolkitId];
      return { ...prev, [providerId]: next };
    });

  const refresh = useCallback(async () => {
    const [st, cn, tk, wp] = await Promise.all([
      trpcClient.integrations.statusGet.query({}),
      trpcClient.integrations.connectionsGet.query({}),
      trpcClient.integrations.toolkitsGet.query({}),
      trpcClient.integrations.writePolicyGet.query({}),
    ]);
    setProviders(st.providers);
    setRedirectUri(st.redirectUri);
    setConnections(cn.connections);
    setToolkits(tk.toolkits);
    const wpMap: Record<string, WritePolicyAction> = {};
    for (const t of wp.toolkits) for (const a of t.actions) wpMap[a.id] = { mode: a.mode, defaultMode: a.defaultMode, overridden: a.overridden };
    setWritePolicy(wpMap);
    return st.providers;
  }, []);

  const checkRegisteredOAuth = useCallback(async () => {
    if (!pendingRegisteredOAuth) return false;
    setActivity(`Checking ${pendingRegisteredOAuth.displayName}…`);
    try {
      const current = await refresh();
      const provider = current.find(candidate => candidate.id === pendingRegisteredOAuth.id);
      const account = provider?.mcp?.accounts?.find(account => account.serverId === pendingRegisteredOAuth.serverId);
      if (provider?.id === 'slack' && slackMcpAccessIssue(account?.error)) throw new Error(account!.error!);
      if (provider?.id === 'slack' && account && !account.requiresAuth && account.error) throw new Error(account.error);
      return hostedAccountSignedIn(provider, pendingRegisteredOAuth.serverId, pendingRegisteredOAuth.authorizationId) && (provider?.id !== 'slack' || account?.status === 'ok');
    } finally { setActivity(null); }
  }, [pendingRegisteredOAuth, refresh]);
  const finishRegisteredOAuth = useCallback(() => {
    if (!pendingRegisteredOAuth) return;
      setBanner(`Connected ${pendingRegisteredOAuth.displayName}`);
      toast.success(`Connected ${pendingRegisteredOAuth.displayName}`, {id:pendingRegisteredOAuth.noticeId,description:'Account access and tools are ready.'});
      setPendingRegisteredOAuth(null);
  }, [pendingRegisteredOAuth]);
  const failRegisteredOAuth = useCallback((error: unknown) => {
    const message = errMsg(error);
    setError(message);
    setPendingRegisteredOAuth(null);
    toast.error(slackMcpAccessIssue(message) ? 'Enable Slack access for this app' : message, {id:pendingRegisteredOAuth?.noticeId});
  }, [pendingRegisteredOAuth?.noticeId]);
  useEffect(() => {
    if (!pendingRegisteredOAuth) return;
    return watchOAuthReturn(window, checkRegisteredOAuth, finishRegisteredOAuth, failRegisteredOAuth);
  }, [pendingRegisteredOAuth, checkRegisteredOAuth, finishRegisteredOAuth, failRegisteredOAuth]);

  // Read the post-OAuth result the callback bounced back with, then strip it
  // from the URL (keep ?settings=plugins so the modal stays put).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const connected = params.get('connected');
    const err = params.get('error');
    const attempt = params.get('attempt');
    // A managed sign-in's page reads its own attempt, with the real reason when it failed.
    if (attempt && /^att_[a-f0-9]{32}$/.test(attempt)) setReturnedAttempt(attempt);
    else if (connected) { const message = connectedNotice(connected); setBanner(message); toast.success(message); }
    else if (err) { setError(`Connect failed: ${err}`); toast.error(slackMcpAccessIssue(err) ? 'Enable Slack access for this app' : 'Connection needs attention'); }
    if (connected || err || attempt) {
      params.delete('connected');
      params.delete('error');
      params.delete('attempt');
      const qs = params.toString();
      window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
    }
    refresh()
      .catch((e) => setError(errMsg(e)))
      .finally(() => setIsLoading(false));
  }, [refresh]);

  const run = useCallback(
    async (fn: () => Promise<void>, feedback?: { loading: string; success: string }) => {
      setBusy(true);
      setError(null);
      setActivity(feedback?.loading ?? null);
      const notice = feedback ? toast.loading(feedback.loading) : undefined;
      try {
        await fn();
        await refresh();
        if (feedback) toast.success(feedback.success, {id:notice});
      } catch (e) {
        setError(errMsg(e));
        toast.error(errMsg(e), {id:notice});
      } finally {
        setActivity(null);
        setBusy(false);
      }
    },
    [refresh],
  );

  // --- Navigation ----------------------------------------------------------

  const navigate = useCallback(
    (next: View) => {
      if (view.kind === 'catalog') catalogScroll.current = scrollParent(rootRef.current)?.scrollTop ?? 0;
      setView(next);
      if (!navigation) setSettingsAnchor(anchorFor(next));
      setAdvancedOpen(false);
      setError(null);
      setBanner(null);
    },
    [view.kind, navigation],
  );
  const back = useCallback(() => navigation ? navigation.onBack() : navigate(CATALOG), [navigate, navigation]);

  // A detail opens at its top; the catalog comes back where it was left.
  useLayoutEffect(() => {
    if (!active) return;
    const pane = scrollParent(rootRef.current);
    if (pane) pane.scrollTop = view.kind === 'catalog' ? catalogScroll.current : 0;
    if (!isLoading && view.kind === 'catalog' && focusSearch.current) { searchRef.current?.focus(); focusSearch.current = false; }
  }, [active, isLoading, view]);

  // Esc inside a detail steps back to the catalog instead of closing Settings.
  // This window-level capture listener runs before Radix's document-level one,
  // and Radix skips its dismiss when the event is already default-prevented.
  useEffect(() => {
    if (!active || view.kind === 'catalog') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || !matchesHotkey(e, HOTKEYS.slideoutBack)) return;
      e.preventDefault();
      back();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active, view.kind, back]);

  const reviewCapabilities = (serverId: string, reviewedRevision: string) => run(async () => {
    try {
      await trpcClient.integrations.mcpServersPatch.mutate({params: {id: serverId}, body: { reviewedRevision }});
    } catch (error) {
      // A newer discovery may have landed while this review was open. Keep its
      // latest changes visible and preserve the stale-review error.
      await refresh().catch(() => {});
      throw error;
    }
  });
  // Flip a mutating action between running on standing intent ('auto') and pausing
  // for a per-call approval ('ask'). The switch updates immediately.
  // Landing back on the default clears the override instead of pinning it, so
  // the "changed" marker only ever means "differs from the default".
  const setActionApproval = (actionId: string, mode: ApprovalMode) => {
    const prev = writePolicy[actionId];
    if (!prev) return;
    const override = mode === prev.defaultMode ? null : mode;
    setWritePolicy((wp) => ({ ...wp, [actionId]: { ...prev, mode, overridden: override !== null } }));
    trpcClient.integrations.writePolicyPost.mutate({body: { actionId, mode: override }}).catch((e) => {
      setWritePolicy((wp) => ({ ...wp, [actionId]: prev }));
      setError(errMsg(e));
    });
  };

  // --- Bring-your-own OAuth app -------------------------------------------

  const loadByo = useCallback(async (providerId: string) => {
    setLoadingApps(providerId);
    try {
      const { configs } = await trpcClient.integrations.authConfigsGet.query({query: rpcQuery({"providerId": providerId})});
      setByoConfigs((c) => ({ ...c, [providerId]: configs }));
    } finally { setLoadingApps(current => current === providerId ? null : current); }
  }, []);

  const setByoField = (providerId: string, field: keyof ByoForm, value: string) =>
    setByoForm((f) => ({ ...f, [providerId]: { ...(f[providerId] ?? EMPTY_BYO_FORM), [field]: value } }));

  const addByo = (p: ProviderStatus) =>
    run(async () => {
      const form = byoForm[p.id];
      if (!form?.label || !form?.clientId) {
        throw new Error('Label and client ID are required.');
      }
      const callback = oauthAppRedirectUri(p, redirectUri);
      if (!callback) throw new Error('The callback address is unavailable. Reload Settings and try again.');
      const result = await trpcClient.integrations.authConfigsPost.mutate({body: {
        providerId: p.id,
        label: form.label,
        oauth: { clientId: form.clientId, redirectUri: callback },
        clientSecret: form.clientSecret || undefined,
      }});
      setByoForm((f) => ({ ...f, [p.id]: EMPTY_BYO_FORM }));
      await loadByo(p.id);
      setSavedApp({providerId:p.id,id:result.config.id,label:form.label});
      if (p.id === 'slack') setAdvancedOpen(false);
      setBanner(p.id === 'slack' ? `${form.label} app saved. Next, connect your Slack account.` : `Added your ${p.displayName} app`);
    }, {loading:`Saving ${p.displayName} app…`,success:`${p.displayName} app saved. Connect your account next.`});

  const deleteByo = (p: ProviderStatus, id: string) =>
    run(async () => {
      await trpcClient.integrations.authConfigsDelete.mutate({query: rpcQuery({"id": id})});
      await loadByo(p.id);
    }, {loading:'Removing app…',success:'App removed'});

  const setDefaultByo = (p: ProviderStatus, id: string) =>
    run(async () => {
      await trpcClient.integrations.authConfigsDefaultPost.mutate({body: { providerId: p.id, id }});
      await loadByo(p.id);
    }, {loading:'Updating default app…',success:'Default app updated'});

  const copyRedirect = () => {
    const provider = view.kind === 'provider' ? providers.find(p => p.id === view.id) : undefined;
    const callback = provider ? oauthAppRedirectUri(provider, redirectUri) : redirectUri;
    if (!callback) return;
    void navigator.clipboard?.writeText(callback).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  // --- Connect flows -------------------------------------------------------

  const authorize = useCallback(async (url: string, flowId?: string) => {
    if (flowId) setPendingOAuth(flowId);
    try { await openIntegrationAuthorization(url); }
    catch (error) {
      if (flowId) await trpcClient.desktop.cancelOAuth.mutate({ body: { id: flowId } }).catch(() => {});
      setPendingOAuth(null);
      throw error;
    }
  }, []);

  const openProvider = (p: ProviderStatus) => {
    navigate({ kind: 'provider', id: p.id });
    // OAuth details show the bring-your-own apps, so have them ready on arrival.
    if ((p.method === 'oauth2' || isRegisteredMcp(p)) && !p.orphan) loadByo(p.id).catch(error => setError(errMsg(error)));
  };

  // `openSettings('plugins', { anchor: 'integrations:<id>' })` lands on that
  // provider's page (the main chat's first run links each app here). Once per
  // anchor, after the catalog has loaded, so Back still reaches the catalog.
  const { anchor, requestId } = useSettingsStore();
  const appProviderId = navigation?.page.kind === 'provider' ? navigation.page.id : undefined;
  const appApplicationId = navigation?.page.kind === 'app' ? navigation.page.id : undefined;
  const openedRequest = useRef<number | null>(null);
  useEffect(() => {
    if (navigation || !active || isLoading || openedRequest.current === requestId) return;
    openedRequest.current = requestId;
    if (anchor === PLUGIN_CREATE_ANCHORS.connectService) {
      catalogScroll.current = 0;
      const pane = scrollParent(rootRef.current);
      if (pane) pane.scrollTop = 0;
      focusSearch.current = true; setQuery(''); back();
      if (view.kind === 'catalog') { searchRef.current?.focus({ preventScroll: true }); focusSearch.current = false; }
      return;
    }
    if (anchor === 'integrations' || !anchor) { back(); return; }
    if (anchor === SOURCES_ANCHOR) { navigate({ kind: 'sources' }); return; }
    if (anchor.startsWith(APP_ANCHOR)) {
      const id = anchor.slice(APP_ANCHOR.length);
      if (isApplicationId(id)) navigate({ kind: 'app', id });
      return;
    }
    if (!anchor.startsWith('integrations:')) return;
    const provider = providers.find((p) => p.id === anchor.slice('integrations:'.length));
    if (provider) openProvider(provider);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs on the anchor and the catalog, not on every handler identity
  }, [active, anchor, requestId, isLoading, providers, navigation]);

  useEffect(() => {
    if (!appProviderId) return;
    setView({ kind: 'provider', id: appProviderId });
    const provider = providers.find(item => item.id === appProviderId);
    if (provider && (provider.method === 'oauth2' || isRegisteredMcp(provider)) && !provider.orphan) {
      void loadByo(provider.id).catch(error => setError(errMsg(error)));
    }
  }, [appProviderId, providers, loadByo]);

  useEffect(() => {
    if (appApplicationId) setView({ kind: 'app', id: appApplicationId });
  }, [appApplicationId]);

  const connectOAuth = useCallback(
    async (p: ProviderStatus, authConfigId?: string, intent?: HostedConnectIntent) => {
      setBusy(true);
      setError(null);
      setBanner(null);
      setActivity(`Preparing ${p.displayName} sign-in…`);
      const notice = toast.loading(`Preparing ${p.displayName} sign-in…`);
      try {
        const result = await trpcClient.integrations.connectPost.mutate({body: {
          providerId: p.id,
          ...(navigation?.returnTo ? { returnTo: navigation.returnTo } : {}),
          ...(p.method === 'mcp' ? hostedAccountRequestFields(p, intent, authConfigId, endpointSelections[p.id], connections) : {
            label: p.displayName,
            scopes: connectScopes(p),
            ...(authConfigId ? { authConfigId } : {}),
          }),
        }});
        if (p.mcp?.accounts || p.mcp?.endpointConfig || isRegisteredMcp(p)) await refresh();
        const authorizationUrl = result.authorizationUrl ?? ('authUrl' in result ? result.authUrl : undefined);
        if (authorizationUrl) {
          if (isRegisteredMcp(p)) setPendingRegisteredOAuth({ id: p.id, displayName: intent?.label || p.displayName, serverId: ('serverId' in result ? result.serverId : undefined) ?? intent?.serverId, authorizationId: ('authorizationId' in result ? result.authorizationId : undefined), noticeId: notice });
          await authorize(authorizationUrl, ('desktopFlowId' in result ? result.desktopFlowId : undefined));
          toast.info(`Finish signing in to ${p.displayName}`, {id:notice,description:'Approve access, then return to Ri to check the connection.'});
          setActivity(null);
          if (('desktopFlowId' in result ? result.desktopFlowId : undefined) || isRegisteredMcp(p)) setBusy(false);
        } else if (p.method === 'mcp' && ('requiresAuth' in result ? result.requiresAuth : undefined) === false) {
          const current = await refresh();
          const account = current.find(provider => provider.id === p.id)?.mcp?.accounts?.find(account => account.serverId === ('serverId' in result ? result.serverId : intent?.serverId));
          if (p.id === 'slack' && account?.status !== 'ok') throw new Error(account?.error || 'Your account is signed in, but Slack tools are not ready. Test the connection to check it.');
          setBanner(`Connected ${p.displayName}`);
          toast.success(`Connected ${p.displayName}`, {id:notice});
          setActivity(null);
          setBusy(false);
        } else {
          throw new Error(`${p.displayName} did not provide a sign-in link. Try connecting again.`);
        }
      } catch (e) {
        if (isRegisteredMcp(p)) setPendingRegisteredOAuth(null);
        // Discovery can fail after the endpoint has been saved. Show its locked
        // state and Cancel setup without hiding the original connection error.
        if (p.mcp?.accounts || p.mcp?.endpointConfig || isRegisteredMcp(p)) await refresh().catch(() => {});
        // Multi-client provider with no default → open Advanced so the user picks one.
        if ((p.method === 'oauth2' || isRegisteredMcp(p)) && (e as { body?: { error?: string } }).body?.error === 'auth_config_required') {
          setAdvancedOpen(true);
          await loadByo(p.id).catch(() => {});
          setError(`Choose which ${p.displayName} app to use, then connect your account.`);
        } else {
          setError(errMsg(e));
        }
        toast.error(slackMcpAccessIssue(errMsg(e)) ? 'Enable Slack access for this app' : errMsg(e), {id:notice});
        setActivity(null);
        setBusy(false);
      }
    },
    [connectScopes, loadByo, authorize, refresh, endpointSelections, connections, navigation],
  );

  const connectDirect = (p: ProviderStatus, intent?: HostedConnectIntent) =>
    run(async () => {
      try {
        const { connection } = await trpcClient.integrations.connectDirectPost.mutate({body: {
          providerId: p.id, fields: intent?.fields ?? creds[p.id] ?? {},
          ...(p.method === 'mcp' ? hostedAccountRequestFields(p, intent, undefined, endpointSelections[p.id], connections) : { label: p.displayName }),
        }});
        setCreds((c) => ({ ...c, [p.id]: {} }));
        // Show the identity the engine discovered (identify()) so the connect lands with confidence.
        const who = connection?.email || (p.method === 'mcp' && connection?.accountId === `${p.id}:default` ? undefined : connection?.accountId);
        setBanner(who ? `Connected ${p.displayName} as ${who}` : `Connected ${p.displayName}`);
      } catch (error) {
        if (p.mcp?.accounts) await refresh().catch(() => {});
        throw error;
      }
    });

  const disconnect = (c: Connection) =>
    run(async () => {
      await trpcClient.integrations.disconnectPost.mutate({body: { id: c.id }});
      const account = providers.find(provider => provider.id === c.providerId)?.mcp?.accounts?.find(candidate => candidate.connectionId === c.id);
      setPendingRegisteredOAuth(pending => pending?.id === c.providerId && (!pending.serverId || pending.serverId === account?.serverId) ? null : pending);
      setEndpointSelections(previous => ({ ...previous, [c.providerId]: {} }));
      setBanner(`Disconnected ${connectionIdentity(c)}`);
    });

  const cancelSetup = (p: ProviderStatus, serverId = p.mcp?.serverId) => run(async () => {
    if (!serverId) return;
    await trpcClient.integrations.mcpServersDelete.mutate({params: {id: serverId}});
    setPendingRegisteredOAuth(pending => pending?.id === p.id && (!pending.serverId || pending.serverId === serverId) ? null : pending);
    setEndpointSelections(previous => ({ ...previous, [p.id]: {} }));
    setBanner(`Cancelled ${p.displayName} setup`);
  });

  const testConnection = async (id: string) => {
    setError(null);
    setTesting(id);
    setActivity('Checking connection and loading tools…');
    const notice = toast.loading('Checking connection and loading tools…');
    try {
      const res = await trpcClient.integrations.testPost.mutate({body: { id }});
      setTestResults((prev) => ({ ...prev, [id]: res }));
      await refresh(); // the probe may have healed the stored status
      if (res.ok) toast.success('Connection ready', {id:notice,description:'Account access and tools checked successfully.'});
      else toast.error(slackMcpAccessIssue(res.error) ? 'Enable Slack access for this app' : res.error || 'Connection needs attention', {id:notice});
    } catch (e) {
      setTestResults((prev) => ({ ...prev, [id]: { ok: false, status: 'error', error: errMsg(e) } }));
      toast.error(slackMcpAccessIssue(errMsg(e)) ? 'Enable Slack access for this app' : errMsg(e), {id:notice});
    } finally {
      setActivity(null);
      setTesting(null);
    }
  };

  // --- Derived view --------------------------------------------------------

  // Managed accounts (Gmail through Composio) belong to their application's page, not to a
  // provider tile of their own.
  const directConnections = useMemo(() => connections.filter((c) => !parseManagedToolkitId(c.providerId)), [connections]);
  const connectionsByProvider = useMemo(() => {
    const m = new Map<string, Connection[]>();
    for (const c of directConnections) m.set(c.providerId, [...(m.get(c.providerId) ?? []), c]);
    return m;
  }, [directConnections]);

  // Applications a managed source can connect. Shown once a source exists, so with none set up
  // Connectors looks exactly as it did before sources.
  const appEntries = useMemo(() => {
    const hasSource = (sourcesOverview.data?.sources.length ?? 0) > 0;
    return (Object.keys(APPLICATIONS) as ApplicationId[]).flatMap((id) => {
      const accounts = (managedAccounts.data ?? []).filter((a) => a.applicationId === id);
      return hasSource || accounts.length > 0 ? [{ id, accounts }] : [];
    });
  }, [sourcesOverview.data, managedAccounts.data]);

  // Every provider the engine offers, plus any connection whose provider it no
  // longer lists, so that account can still be tested and disconnected.
  const catalogProviders = useMemo(() => {
    const known = new Set(providers.map((p) => p.id));
    const orphans: ProviderStatus[] = [...connectionsByProvider.keys()]
      .filter((id) => !known.has(id) && (appProviderId === id || (id !== 'jira' && id !== 'confluence')))
      .map((id) => ({ id, displayName: id, method: 'custom', configured: false, credentialFields: [], orphan: true }));
    return [...providers, ...orphans];
  }, [providers, connectionsByProvider, appProviderId]);

  const q = query.trim().toLowerCase();
  const catalog = useMemo(() => {
    const matches = (p: ProviderStatus) => {
      if (!q) return true;
      const meta = integrationMeta(p.id);
      return (
        p.displayName.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        meta.description.toLowerCase().includes(q) ||
        meta.category.toLowerCase().includes(q)
      );
    };
    const visible = catalogProviders.filter(matches);
    const connected = visible.filter((p) => connectionsByProvider.has(p.id)).sort(byName);
    const appMatches = (id: ApplicationId) => !q || APPLICATIONS[id].displayName.toLowerCase().includes(q) || APP_CATEGORY[id].toLowerCase().includes(q) || 'composio'.includes(q);
    const visibleApps = appEntries.filter((entry) => appMatches(entry.id));
    const connectedApps = visibleApps.filter((entry) => entry.accounts.length > 0);
    const groups: { category: IntegrationCategory; items: ProviderStatus[]; apps: ApplicationId[] }[] = [];
    for (const category of CATEGORY_ORDER) {
      const items = visible
        .filter((p) => !connectionsByProvider.has(p.id) && integrationMeta(p.id).category === category)
        .sort(byName);
      const apps = visibleApps.filter((entry) => entry.accounts.length === 0 && APP_CATEGORY[entry.id] === category).map((entry) => entry.id);
      if (items.length || apps.length) groups.push({ category, items, apps });
    }
    const previous = directConnections.filter(c => (c.providerId === 'jira' || c.providerId === 'confluence') &&
      (!q || `${c.providerId} ${connectionIdentity(c)} Atlassian`.toLowerCase().includes(q)));
    const sourcesMatch = !q || 'sources composio connection'.includes(q) || q.includes('source');
    const total = connected.length + connectedApps.length + groups.reduce((n, g) => n + g.items.length + g.apps.length, 0) + previous.length + (sourcesMatch ? 1 : 0);
    return { connected, connectedApps, groups, previous, sourcesMatch, total };
  }, [q, catalogProviders, connectionsByProvider, directConnections, appEntries]);

  const selectedProvider = view.kind === 'provider' ? catalogProviders.find((p) => p.id === view.id) : undefined;
  // The selected provider vanished: fall back to the catalog rather than render an empty detail.
  const stale = !isLoading && view.kind === 'provider' && !selectedProvider;
  const googleProvider = providers.find((p) => p.id === 'google');

  /** A direct sign-in for one application's service only (Gmail, or Calendar, through Google). */
  const connectDirectService = async (applicationId: ApplicationId) => {
    const direct = APPLICATIONS[applicationId].direct;
    const provider = providers.find((p) => p.id === direct.providerId);
    if (!provider) throw new Error(`${direct.providerId} isn't available.`);
    if (!provider.configured) {
      openProvider(provider);
      setAdvancedOpen(true);
      return;
    }
    const scopes = toolkits.find((t) => t.id === direct.toolkitId)?.scopes ?? [];
    const result = await trpcClient.integrations.connectPost.mutate({ body: {
      providerId: provider.id, label: provider.displayName, scopes,
      returnTo: navigation?.returnTo ?? `/?settings=plugins&plugin=${encodeURIComponent(`${APP_ANCHOR}${applicationId}`)}`,
    } });
    const authorizationUrl = result.authorizationUrl ?? ('authUrl' in result ? result.authUrl : undefined);
    if (!authorizationUrl) throw new Error(`${provider.displayName} did not provide a sign-in link. Try connecting again.`);
    await authorize(authorizationUrl, 'desktopFlowId' in result ? result.desktopFlowId : undefined);
  };
  /** Direct accounts that hold an application's service (a Google account with Gmail granted). */
  const directForApp = (applicationId: ApplicationId) => {
    const direct = APPLICATIONS[applicationId].direct;
    const needed = toolkits.find((t) => t.id === direct.toolkitId)?.scopes ?? [];
    return directConnections.filter((c) => c.providerId === direct.providerId && (needed.length === 0 || needed.some((scope) => c.scopes.includes(scope))));
  };
  const sourcesSubtitle = (() => {
    const list = sourcesOverview.data?.sources ?? [];
    if (list.length === 0) return 'Connect Gmail and Google Calendar without registering an OAuth app.';
    const preferred = list.find((source) => source.preferred);
    return `${list.map((source) => source.label).join(', ')}${preferred ? `. New connections use ${preferred.label}.` : ''}`;
  })();
  const sourcesTone = (sourcesOverview.data?.sources ?? []).some((source) => source.enabled && ['key_rejected', 'no_key', 'unreachable'].includes(source.health.state)) ? 'warn' as const : undefined;
  if (stale && !navigation) setView(CATALOG);

  if (isLoading) {
    return <div className="space-y-3"><p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 size={14} className="animate-spin" />Loading your accounts and connection status…</p><SettingsSkeleton rows={5} /></div>;
  }

  if (stale && navigation) return <div role="alert" className="space-y-3 text-sm"><p>{error ?? 'This service is no longer available.'}</p><Button
    onClick={back}
    variant="secondary"
    size="sm"
  >Back to library</Button></div>;

  const onCatalog = view.kind === 'catalog' || stale;
  const errorShownInAccount = selectedProvider?.id === 'slack' && !!error && selectedProvider.mcp?.accounts?.some(account => account.error && error.includes(account.error));

  return (
    <div ref={rootRef} className="@container space-y-6">
      {activity && <p role="status" className="flex items-center gap-2 rounded-lg border p-3 text-sm"><Loader2 size={14} className="animate-spin" />{activity}</p>}
      {pendingRegisteredOAuth && <Card padding="md" role="status" className="space-y-2">
        <p className="font-medium">Waiting for {pendingRegisteredOAuth.displayName} sign-in</p><p>Approve access in the provider window, then return here. Ri will check the account and load its tools.</p>
        <div className="flex flex-wrap gap-2"><Button
          disabled={!!activity}
          onClick={() => void checkRegisteredOAuth().then(ready => { if (ready) finishRegisteredOAuth(); else toast.info('Still waiting for sign-in', {description:'Finish approving access in the provider window, then check again.'}); }).catch(failRegisteredOAuth)}
          variant="secondary"
          size="sm"
        >I’ve finished signing in</Button><Button
          onClick={() => setPendingRegisteredOAuth(null)}
          variant="ghost"
          size="sm"
        >Stop waiting</Button></div>
      </Card>}
      {pendingOAuth && (
        <div className="ri-integrations-section-frame flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
          <span>Finish connecting in your browser.</span>
          <Button
            onClick={() => void run(async () => {
            await trpcClient.desktop.cancelOAuth.mutate({ body: { id: pendingOAuth } });
            setPendingOAuth(null);
          })}
            variant="secondary"
            size="sm"
          >Cancel</Button>
        </div>
      )}
      {banner && (
        <Callout padding="md" tone={"success"} role="status" className="flex items-start gap-3">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
          <p className="font-medium">{banner}</p>
        </Callout>
      )}

      {error && !errorShownInAccount && (slackMcpAccessIssue(error) ? <SlackMcpAccessHelp error={error} /> : (
        <Callout padding="lg" tone={"error"} role="alert" className="flex items-start gap-3">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <div className="space-y-1">
            <h5 className="font-semibold">Action Failed</h5>
            <p className="opacity-90">{error}</p>
          </div>
        </Callout>
      ))}

      {onCatalog ? (
        <>
          <Field
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search ${INTEGRATION_LABELS.plural.toLowerCase()}`}
            aria-label={`Search ${INTEGRATION_LABELS.plural.toLowerCase()}`}
            leading={<Search />}
            trailing={
              <>
                {busy && (
                  <Loader2
                    size={14}
                    aria-label="Working"
                    className="animate-spin text-muted-foreground"
                  />
                )}
              </>
            }
            className="relative"
          />

          {q && catalog.total === 0 ? (
            <Card padding="form" className="flex flex-col items-center justify-center text-center">
              <div className="mb-3 rounded-full bg-muted/60 p-3 text-muted-foreground">
                <Plug size={22} />
              </div>
              <h3 className="text-xs font-semibold text-foreground">No {INTEGRATION_LABELS.plural.toLowerCase()} match “{query}”</h3>
              <p className="mt-1 text-[11px] text-muted-foreground">Try a different name or category.</p>
            </Card>
          ) : (
            <div className="space-y-6">
              {catalog.connected.length + catalog.connectedApps.length > 0 && (
                <section className="space-y-2">
                  <GroupHeading count={catalog.connected.length + catalog.connectedApps.length}>Connected</GroupHeading>
                  <TileGrid>
                    {catalog.connectedApps.map(({ id, accounts }) => {
                      const healthy = accounts.every((a) => a.status === 'active' && a.sourceEnabled);
                      const who = accounts.length > 1 ? `${accounts.length} accounts connected` : accounts[0]?.verifiedEmail ?? accounts[0]?.label ?? 'Connected';
                      return (
                        <CatalogTile
                          key={`app:${id}`}
                          logo={<IntegrationLogo providerId={APPLICATION_LOGO[id]} name={APPLICATIONS[id].displayName} size={36} />}
                          name={APPLICATIONS[id].displayName}
                          subtitle={`${who}, via ${[...new Set(accounts.map((a) => a.sourceLabel))].join(', ')}`}
                          tone={healthy ? 'ok' : 'warn'}
                          toneLabel={healthy ? 'Connected' : 'Needs attention'}
                          onOpen={() => navigate({ kind: 'app', id })}
                        />
                      );
                    })}
                    {catalog.connected.map((p) => {
                      const conns = connectionsByProvider.get(p.id) ?? [];
                      const healthy = conns.every((c) => c.status === 'active') && !p.mcp?.requiresAuth && (!p.mcp?.status || p.mcp.status === 'ok');
                      return (
                        <CatalogTile
                          key={p.id}
                          logo={<IntegrationLogo providerId={p.id} name={p.displayName} size={36} />}
                          name={p.displayName}
                          subtitle={connectedSubtitle(p, conns)}
                          tone={healthy ? 'ok' : 'warn'}
                          toneLabel={healthy ? 'Connected' : 'Needs attention'}
                          onOpen={() => openProvider(p)}
                        />
                      );
                    })}
                  </TileGrid>
                </section>
              )}

              {catalog.previous.length > 0 && <PreviousConnections connections={catalog.previous} busy={busy} onDisconnect={disconnect} />}

              {catalog.sourcesMatch && (
                <section className="space-y-2">
                  <GroupHeading>Sources</GroupHeading>
                  <TileGrid>
                    <CatalogTile
                      logo={<span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted/50 text-muted-foreground ring-1 ring-inset ring-border/50" aria-hidden><Waypoints size={16} /></span>}
                      name="Connection sources"
                      subtitle={sourcesSubtitle}
                      {...(sourcesTone ? { tone: sourcesTone, toneLabel: 'Needs attention' } : {})}
                      onOpen={() => navigate({ kind: 'sources' })}
                    />
                  </TileGrid>
                </section>
              )}

              {catalog.groups.map(({ category, items, apps }) => (
                <section key={category} className="space-y-2">
                  <GroupHeading>{category}</GroupHeading>
                  <TileGrid>
                    {apps.map((id) => (
                      <CatalogTile
                        key={`app:${id}`}
                        logo={<IntegrationLogo providerId={APPLICATION_LOGO[id]} name={APPLICATIONS[id].displayName} size={36} />}
                        name={APPLICATIONS[id].displayName}
                        subtitle="Connect through Composio, with no OAuth app of your own."
                        onOpen={() => navigate({ kind: 'app', id })}
                      />
                    ))}
                    {items.map((p) => (
                      <CatalogTile
                        key={p.id}
                        logo={<IntegrationLogo providerId={p.id} name={p.displayName} size={36} />}
                        name={p.displayName}
                        subtitle={integrationMeta(p.id).description}
                        onOpen={() => openProvider(p)}
                      />
                    ))}
                  </TileGrid>
                </section>
              ))}
            </div>
          )}
        </>
      ) : view.kind === 'sources' ? (
        <SourcesPanel onBack={back} onChanged={() => void refresh().catch((e) => setError(errMsg(e)))} />
      ) : view.kind === 'app' ? (
        <ApplicationDetail
          key={view.id}
          applicationId={view.id}
          directConnections={directForApp(view.id)}
          toolkits={toolkits.filter((t) => parseManagedToolkitId(t.id)?.applicationId === view.id)}
          writePolicy={writePolicy}
          onSetApproval={setActionApproval}
          onBack={back}
          onOpenSources={() => navigate({ kind: 'sources' })}
          onOpenDirect={() => { if (googleProvider) openProvider(googleProvider); }}
          onConnectDirect={() => connectDirectService(view.id)}
          returnTo={navigation?.returnTo ?? `/?settings=plugins&plugin=${encodeURIComponent(`${APP_ANCHOR}${view.id}`)}`}
          initialAttemptId={returnedAttempt}
          onChanged={() => { setReturnedAttempt(null); void refresh().catch((e) => setError(errMsg(e))); }}
        />
      ) : selectedProvider ? (
        <ProviderDetail
          key={selectedProvider.id}
          provider={selectedProvider}
          {...(selectedProvider.id === 'google' ? { alternative: <GoogleAlternative
            sourceReady={(sourcesOverview.data?.sources ?? []).some((source) => source.enabled)}
            configured={selectedProvider.configured}
            onOpenApp={(id) => navigate({ kind: 'app', id })}
            onOpenSources={() => navigate({ kind: 'sources' })}
          /> } : {})}
          connections={connectionsByProvider.get(selectedProvider.id) ?? []}
          toolkits={providerToolkits(selectedProvider.id)}
          writePolicy={writePolicy}
          busy={busy}
          testing={testing}
          testResults={testResults}
          creds={creds[selectedProvider.id] ?? {}}
          endpointSelection={endpointSelections[selectedProvider.id]}
          onEndpointChange={selection => setEndpointSelections(previous => ({ ...previous, [selectedProvider.id]: selection }))}
          onCancelSetup={serverId => cancelSetup(selectedProvider, serverId)}
          onReviewCapabilities={reviewCapabilities}
          selectedServices={
            serviceSel[selectedProvider.id] ?? providerToolkits(selectedProvider.id).map((t) => t.id)
          }
          advancedOpen={advancedOpen}
          redirectUri={redirectUri}
          copied={copied}
          byoConfigs={byoConfigs[selectedProvider.id] ?? []}
          byoForm={byoForm[selectedProvider.id] ?? EMPTY_BYO_FORM}
          savedApp={savedApp}
          loadingApps={loadingApps === selectedProvider.id}
          connectDisabled={pendingRegisteredOAuth?.id === selectedProvider.id}
          onBack={back}
          onConnectOAuth={(authConfigId, intent) => connectOAuth(selectedProvider, authConfigId, intent)}
          onConnectDirect={intent => connectDirect(selectedProvider, intent)}
          onCredChange={(field, value) =>
            setCreds((c) => ({ ...c, [selectedProvider.id]: { ...(c[selectedProvider.id] ?? {}), [field]: value } }))
          }
          onToggleService={(toolkitId) => toggleService(selectedProvider.id, toolkitId)}
          onTest={testConnection}
          onDisconnect={(id) => {
            const c = connections.find((x) => x.id === id);
            if (c) disconnect(c);
          }}
          onSetApproval={setActionApproval}
          onToggleAdvanced={() => setAdvancedOpen((v) => !v)}
          onCopyRedirect={copyRedirect}
          onByoField={(field, value) => setByoField(selectedProvider.id, field, value)}
          onByoAdd={() => addByo(selectedProvider)}
          onByoSetDefault={(id) => setDefaultByo(selectedProvider, id)}
          onByoDelete={(id) => deleteByo(selectedProvider, id)}
        />
      ) : null}
    </div>
  );
}

/** Two tiles per row once the pane is wide enough, keyed off the pane, not the viewport. */
function TileGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 gap-2 @lg:grid-cols-2">{children}</div>;
}

/**
 * On the Google page: Gmail and Google Calendar can also connect through a managed source,
 * which needs no OAuth app of your own. Quiet when a direct sign-in already works.
 */
function GoogleAlternative({ sourceReady, configured, onOpenApp, onOpenSources }: {
  sourceReady: boolean;
  configured: boolean;
  onOpenApp: (id: ApplicationId) => void;
  onOpenSources: () => void;
}) {
  if (configured && !sourceReady) return null;
  return (
    <Card padding="md" className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Waypoints size={14} className="shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 basis-56 text-foreground/90">
        {sourceReady
          ? 'Gmail and Google Calendar can also connect through Composio.'
          : 'Connect Gmail and Google Calendar without registering an OAuth app, through Composio.'}
      </span>
      {sourceReady ? (
        <span className="flex shrink-0 gap-1">
          <Button
            onClick={() => onOpenApp('gmail')}
            variant="secondary"
            size="xs"
          >Gmail</Button>
          <Button
            onClick={() => onOpenApp('google_calendar')}
            variant="secondary"
            size="xs"
          >Google Calendar</Button>
        </span>
      ) : (
        <Button
          onClick={onOpenSources}
          variant="secondary"
          size="xs"
          className="shrink-0"
        >Set up Composio</Button>
      )}
    </Card>
  );
}

/**
 * App host wiring for the integration engine (`@integrations/engine`) — the reference "host".
 * It implements the engine's ports against local, precious storage (a file-backed
 * `ConnectionStore` under `.config/integrations`, an AES `SecretBox` keyed from a non-synced key
 * file) and registers ALL first-party providers. OAuth client credentials come from env, one
 * per provider; API-key / custom providers are connected by pasting a credential (connectDirect).
 * The engine core never imports any of this.
 */
import { INTEGRATION_LABELS } from '@/constants/integrations';
import { desktopEnabled, desktopRelayFor } from './desktop-oauth';
import path from 'node:path';
import {
  createIntegrationRuntime,
  createRegistry,
  createRedactor,
  fileLock,
  storeAuthConfigRegistry,
  createAuthConfigAdmin,
  IntegrationError,
  NeedsReauthError,
  type AuthConfigAdmin,
  type AuthConfigInput,
  type IntegrationRuntime,
  type Credentials,
  type CredentialType,
} from '@integrations/engine';
import { aesGcmSecretBox } from '@integrations/engine/crypto';
import { fileStore, authConfigFileStore } from '@integrations/engine/store';
import {
  registerAllProviders,
  PROVIDER_CATALOG,
  DEFAULT_AUTH_CONFIGS,
  HOSTED_MCP_PROVIDERS,
  getHostedMcpProvider,
  type ProviderCatalogEntry,
  type HostedMcpEndpointSetup,
} from '@integrations/engine/providers';
import { toToolSet } from '@integrations/engine/ai-sdk';
import { connectMcpClient, ingestMcpServers, isMcpAuthenticationError, isMcpRequestTimeout, McpFormError, MCP_CONNECT_TIMEOUT_MS, MCP_DISCOVERY_TIMEOUT_MS, type ConnectedMcpClient, type McpPromptDef, type McpPromptResult, type McpToolDef } from '@integrations/engine/mcp';
import { McpPromptCache } from './prompt-cache';
import { mcpFormOptions } from '@/lib/mcp-apps/elicitation';
import type { ToolSet } from 'ai';
import { appApprovalPolicy } from './approval';
import { getIntegrationsDir, getOrCreateKey } from './storage';
import { getRemoteBaseUrl, getLocalBaseUrl } from '@/lib/auth/bootstrap';
import { settingsCapability } from '@/lib/mcp-apps/metadata';
import { appPlaceAccountId, mcpKnownLegacy, mcpServerProtocol, mcpServerStore, mcpToolInfo, mcpToolkitId, readMcpMetadata, type McpAppPlace, type McpServerStore, type McpServerAuth, type McpServerEntry, type McpServerFailure } from './mcp-servers';
import { mcpIngestOverrides, mcpToolApprovalOverride, resolveMcpToolApproval } from './mcp-approval-policy';
import { getActionOverride, resolveApprovalMode, type ApprovalMode } from './write-policy';
import { drainMcpClient } from './mcp-client-lifetime';
import { makeMcpOAuthProvider, type McpOAuthState } from './mcp-oauth';
import { registerMcpSecrets } from './mcp-secrets';
import { APP_NAME } from '@/constants/app';
import { getWorkspace } from '@/lib/db/queries';
import { resolveIntegrationFilter, resolveRiIntegrationFilter, type WorkspaceIntegrationFilter } from './workspace-filter';
import { invocationMeta } from './hub/origin';
import { hubApprovalStore } from './hub/approval-store';
import { withLiveCallback } from './live-callback';
import { hostedMcpConnectionId, hostedMcpDefinition, hostedMcpRequiresAuth, markHostedMcpReconnectRequired, hostedMcpEndpointSetup, mcpOAuthTransportOptions, trustHostedMcpAnnotations } from './hosted-mcp';
import { finalizeMcpServer, finalizeMcpServers, isCurrentMcpTransport } from './mcp-lifecycle';
import { resolveHostedOAuthConfig, usesRegisteredOAuth } from './hosted-oauth-config';
import { processState } from '@/lib/process-state';
import { managedSourcesSignature, registerManagedSources, type ManagedSourceStatus } from './sources/managed-provider';

const INTEGRATION_CALLBACK_PATH = '/api/integrations/callback';

/**
 * The shared OAuth callback every provider redirects back to. Must be an
 * absolute, externally-reachable URL the user has registered with the provider.
 * Resolution (first hit wins):
 *   1. `INTEGRATIONS_REDIRECT_URI` — explicit full-URI override (operator pins it)
 *   2. the tunnel URL — how external/remote devices reach this host
 *   3. the stable portless hostname (e.g. `https://ri.localhost`)
 *   4. loopback on the running port — local-only fallback
 *
 * Previously this hardcoded `localhost:4224`, so a user accessing the app via a
 * device/tunnel URL saw (and registered) the wrong callback. Because the URL is
 * baked into the cached runtime's auth configs, base-URL changes call
 * `invalidateIntegrationRuntime()` so the redirect updates without a restart.
 */
export function getIntegrationRedirectUri(): string {
  const explicit = process.env.INTEGRATIONS_REDIRECT_URI;
  if (explicit) return explicit;
  // A configured remote tunnel wins (external providers must reach the callback);
  // otherwise the canonical public origin. `getLocalBaseUrl()` resolves the
  // public HTTPS origin under `--http2` (via the launcher override / runtime
  // record) instead of the private Next port that `PORT` now points at.
  const base = getRemoteBaseUrl() ?? getLocalBaseUrl();
  return `${base.replace(/\/+$/, '')}${INTEGRATION_CALLBACK_PATH}`;
}

/**
 * Read a provider's OAuth client from env: `INTEGRATIONS_<PROVIDER>_CLIENT_ID` / `_CLIENT_SECRET`
 * (+ optional `_REDIRECT_URI`). Google also accepts the legacy `GOOGLE_CLIENT_ID/SECRET`.
 */
function oauthClientFromEnv(providerId: string): { clientId: string; clientSecret?: string; redirectUri: string } | null {
  const up = providerId.toUpperCase();
  const clientId = process.env[`INTEGRATIONS_${up}_CLIENT_ID`] ?? (providerId === 'google' ? process.env.GOOGLE_CLIENT_ID : undefined);
  const clientSecret = process.env[`INTEGRATIONS_${up}_CLIENT_SECRET`] ?? (providerId === 'google' ? process.env.GOOGLE_CLIENT_SECRET : undefined);
  if (!clientId) return null;
  const redirectUri =
    process.env[`INTEGRATIONS_${up}_REDIRECT_URI`] ??
    (providerId === 'google' ? process.env.INTEGRATIONS_GOOGLE_REDIRECT_URI : undefined) ??
    (usesRegisteredOAuth(getHostedMcpProvider(providerId)) ? getRegisteredMcpRedirectUrl(providerId) : getIntegrationRedirectUri());
  return { clientId, clientSecret, redirectUri };
}

/** Build the env-sourced OAuth configs (one global default per configured provider). */
function buildAuthConfigs(): AuthConfigInput[] {
  const configs: AuthConfigInput[] = [];
  for (const entry of PROVIDER_CATALOG) {
    if (entry.method !== 'oauth2' && !usesRegisteredOAuth(getHostedMcpProvider(entry.id))) continue;
    const c = oauthClientFromEnv(entry.id);
    if (!c) continue;
    configs.push({
      id: entry.id,
      providerId: entry.id,
      scheme: 'oauth2',
      isDefault: true,
      scope: 'global',
      oauth: { clientId: c.clientId, redirectUri: c.redirectUri },
      clientSecret: c.clientSecret,
      status: 'active',
    });
  }
  return configs;
}

export interface HostedAccountStatus {
  serverId: string;
  connectionId: string;
  accountId: string;
  label: string;
  enabled: boolean;
  authKind?: Exclude<McpServerEntry['auth']['kind'], 'header'>;
  configured: boolean;
  requiresAuth: boolean;
  authConfigId?: string;
  endpointConfig?: HostedMcpEndpointSetup;
  status?: McpServerEntry['lastStatus'];
  error?: string;
  toolCount?: number;
  lastCheckedAt?: string;
  lastAuthorizationId?: string;
  capabilityRevision?: string;
  capabilityChanges?: McpServerEntry['capabilityChanges'];
  /** The server publishes OpenAI's structured settings (`openai/settings`), shown on the account. */
  settings?: boolean;
}

export interface ProviderStatus extends ProviderCatalogEntry {
  /** OAuth providers: client configured in env. API-key/custom: always true (paste at connect). */
  configured: boolean;
  desktopCallback?: { kind: 'loopback' | 'relay'; redirectUri?: string };
  mcp?: { serverId?: string; status?: 'ok' | 'unreachable' | 'error'; error?: string; requiresAuth: boolean; local?: boolean; authKind?: 'oauth' | 'bearer' | 'none'; tokenAuth?: { label: string; helpUrl: string }; credentialLabel?: string; helpUrl?: string; endpointConfig?: HostedMcpEndpointSetup; oauthRegistration?: 'dynamic' | 'registered'; authConfigId?: string; redirectUri?: string; accounts: HostedAccountStatus[] };
}

/**
 * Per-provider connect readiness + how each connects — drives the Connections UI. An OAuth
 * provider is "configured" if ANY usable client resolves: a bundled default, an operator env
 * client, or a user's BYO config in the home store. API-key/custom providers are always ready
 * (the key is pasted at connect).
 */
export async function getProviderStatuses(nativeDesktop = false): Promise<ProviderStatus[]> {
  const admin = await getIntegrationAdmin();
  const providers = nativeDesktop && desktopEnabled() ? (await getIntegrationRuntime()).getProviders() : [];
  return Promise.all(
    PROVIDER_CATALOG.map(async (entry) => {
      if (entry.method === 'mcp') {
        const servers = getMcpServerStore();
        const entries = servers.list().filter((s) => s.providerId === entry.id);
        const definition = getHostedMcpProvider(entry.id)!;
        const auth = definition.auth ?? { kind: 'oauth' as const };
        const registered = usesRegisteredOAuth(definition);
        let configured = true;
        if (registered) {
          const registry = getIntegrationAuthConfigRegistry();
          const configs = await registry.listForConnect(entry.id, { ownerId: getIntegrationOwnerId() });
          configured = false;
          for (const config of configs) {
            try {
              await resolveHostedOAuthConfig(definition, registry, getIntegrationOwnerId(), getRegisteredMcpRedirectUrl(entry.id), config.id);
              configured = true;
              break;
            } catch { /* Unusable clients are shown under setup, without exposing secret values. */ }
          }
        }
        const accounts = await Promise.all(entries.map(async (server): Promise<HostedAccountStatus> => {
          let accountConfigured = true;
          if (registered) {
            try {
              if (!server.authConfigId) throw new Error('Missing registered app');
              const state = await servers.getOAuthState(server.id);
              const redirectUri = state?.tokens && typeof state.redirectUri === 'string' ? state.redirectUri : getRegisteredMcpRedirectUrl(entry.id);
              await resolveHostedOAuthConfig(definition, getIntegrationAuthConfigRegistry(), getIntegrationOwnerId(), redirectUri, server.authConfigId);
            } catch { accountConfigured = false; }
          }
          return {
            serverId: server.id, connectionId: hostedMcpConnectionId(server), accountId: server.accountId ?? `${entry.id}:default`,
            label: server.displayName, enabled: server.enabled, ...(server.auth.kind !== 'header' ? { authKind: server.auth.kind } : {}), configured: accountConfigured,
            requiresAuth: !accountConfigured || await hostedMcpRequiresAuth(server, servers),
            authConfigId: server.authConfigId, endpointConfig: hostedMcpEndpointSetup(definition, server),
            status: server.lastStatus, error: server.lastError, toolCount: server.lastToolCount, lastCheckedAt: server.lastCheckedAt,
            lastAuthorizationId: server.lastAuthorizationId,
            capabilityRevision: server.capabilityRevision, capabilityChanges: server.capabilityChanges,
            ...(settingsCapability(server.protocol?.extensions) ? { settings: true } : {}),
          };
        }));
        const single = accounts.length === 1 ? accounts[0] : undefined;
        const unhealthy = accounts.find(account => account.status && account.status !== 'ok');
        return { ...entry, configured, ...(auth.kind === 'bearer' ? { credentialFields: ['token'] } : {}), mcp: {
          accounts,
          ...(definition.localCommand ? { local: true } : {}),
          ...(single ? { serverId: single.serverId } : {}),
          ...(accounts.length ? { status: unhealthy?.status ?? 'ok', error: unhealthy?.error } : {}),
          authKind: auth.kind,
          ...(definition.tokenAuth ? { tokenAuth: definition.tokenAuth } : {}),
          ...(registered ? { oauthRegistration: 'registered' as const, redirectUri: getRegisteredMcpRedirectUrl(entry.id), authConfigId: single?.authConfigId } : {}),
          ...(auth.kind === 'bearer' ? { credentialLabel: auth.label, helpUrl: auth.helpUrl } : {}),
          requiresAuth: accounts.length === 0 || accounts.every(account => account.requiresAuth),
          endpointConfig: hostedMcpEndpointSetup(definition),
        } };
      }
      let configured = entry.method !== 'oauth2';
      if (entry.method === 'oauth2') {
        const hasEnvOrBundled = oauthClientFromEnv(entry.id) !== null || DEFAULT_AUTH_CONFIGS.some((c) => c.providerId === entry.id);
        configured = hasEnvOrBundled || (await admin.list(entry.id)).length > 0;
      }
      const provider = providers.find((p) => p.id === entry.id);
      let desktopCallback: ProviderStatus['desktopCallback'];
      if (provider?.auth.oauth) {
        try {
          const relay = desktopRelayFor(entry.id, provider.auth.oauth.usePkce ?? false);
          desktopCallback = relay ? { kind: 'relay', redirectUri: relay } : { kind: 'loopback' };
        } catch { desktopCallback = { kind: 'relay' }; }
      }
      return { ...entry, configured, ...(desktopCallback ? { desktopCallback } : {}) };
    }),
  );
}

/**
 * Map a provider's posted credential fields to the engine `Credentials` shape its strategy
 * expects (the catalog's `method` is a UI grouping; the real shape follows the provider's
 * `auth.kind`). A single-secret strategy takes the first field value.
 */
export function buildCredential(kind: CredentialType, fields: Record<string, string>): Credentials {
  const first = (): string => Object.values(fields)[0] ?? '';
  switch (kind) {
    case 'api_key':
      return { type: 'api_key', apiKey: fields.apiKey ?? fields.token ?? fields.key ?? first() };
    case 'bearer':
      return { type: 'bearer', token: fields.token ?? fields.apiKey ?? fields.key ?? first() };
    case 'basic':
      return { type: 'basic', username: fields.username ?? '', password: fields.password ?? '' };
    case 'custom':
      return { type: 'custom', values: fields };
    case 'oauth1':
      return {
        type: 'oauth1',
        consumerKey: fields.consumerKey ?? '',
        consumerSecret: fields.consumerSecret ?? '',
        ...(fields.token ? { token: fields.token } : {}),
        ...(fields.tokenSecret ? { tokenSecret: fields.tokenSecret } : {}),
      };
    case 'aws_sigv4':
      return {
        type: 'aws_sigv4',
        accessKeyId: fields.accessKeyId ?? '',
        secretAccessKey: fields.secretAccessKey ?? '',
        ...(fields.sessionToken ? { sessionToken: fields.sessionToken } : {}),
        ...(fields.region ? { region: fields.region } : {}),
        ...(fields.service ? { service: fields.service } : {}),
      };
    case 'jwt':
      return { type: 'jwt', key: fields.key ?? first() };
    case 'oauth2':
      throw new Error('oauth2 providers connect via the redirect flow, not connectDirect');
    case 'remote_account':
      throw new Error('Managed accounts connect through their source, not connectDirect');
  }
}

/** Shared metadata store, also used before a hosted integration has discovered any tools. */
export function getIntegrationConnectionStore() {
  const dir = getIntegrationsDir();
  return fileStore({ dir, lock: fileLock({ dir: path.join(/* turbopackIgnore: true */ dir, 'locks') }) });
}

let mcpStoreCached: { dir: string; store: McpServerStore } | null = null;
/**
 * The MCP-server store (user-added remote MCP servers), built standalone from the same
 * dir + key + lock as the runtime — so routes can manage servers without building the
 * whole integration runtime. A separate `SecretBox`/`fileLock` instance over the same key
 * and dir is interchangeable with the runtime's (key-derived seal, file-based lock).
 */
/** How a place reads as an account of its app: Ri's own chats, or the agent's name. */
export function appPlaceLabel(place: McpAppPlace): string {
  if (place.kind === 'ri') return APP_NAME;
  return getWorkspace(place.workspaceId)?.name ?? 'Removed agent';
}

/** The OAuth client name an app shows for a place's connection: `Ri`, or `Ri · Family`. */
export function appClientName(place: McpAppPlace): string {
  return place.kind === 'ri' ? APP_NAME : `${APP_NAME} · ${appPlaceLabel(place)}`;
}

export function getMcpServerStore(): McpServerStore {
  const dir = getIntegrationsDir();
  if (mcpStoreCached?.dir === dir) return mcpStoreCached.store;
  const lock = fileLock({ dir: path.join(/* turbopackIgnore: true */ dir, 'locks') });
  const secretBox = aesGcmSecretBox({ key: getOrCreateKey(dir) });
  const store = mcpServerStore({ dir, secretBox, lock });
  mcpStoreCached = { dir, store };
  return store;
}

/** Deterministic engine connection id for an ingested MCP server (stable across boots). */
export function mcpConnectionId(slug: string): string {
  return `mcp-${slug}`;
}

/** The browser-reachable redirect URL for an MCP server's OAuth flow (DCR-registered, per-server). */
export function getMcpOAuthRedirectUrl(serverId: string): string {
  const origin = new URL(getIntegrationRedirectUri()).origin;
  return `${origin}/api/integrations/mcp-oauth/${serverId}`;
}

/** Stable callback that can be registered before a saved server exists. */
export function getRegisteredMcpRedirectUrl(providerId: string): string {
  return getMcpOAuthRedirectUrl(`builtin_${providerId}`);
}

/** Read independently of runtime construction, which itself consumes these clients. */
export function getIntegrationAuthConfigRegistry() {
  const dir = getIntegrationsDir();
  const lock = fileLock({ dir: path.join(/* turbopackIgnore: true */ dir, 'locks') });
  return storeAuthConfigRegistry({
    bundled: dedupeById([...DEFAULT_AUTH_CONFIGS, ...buildAuthConfigs()]),
    store: savedAuthConfigStore(dir, lock),
    secretBox: aesGcmSecretBox({ key: getOrCreateKey(dir) }),
  });
}

/**
 * Saved OAuth apps, read with Ri's callback paths moved onto its current
 * address, never the one stored when the app was added (`live-callback.ts`).
 */
function savedAuthConfigStore(dir: string, lock: ReturnType<typeof fileLock>) {
  return withLiveCallback(authConfigFileStore({ dir, lock }), () => new URL(getIntegrationRedirectUri()).origin);
}

export async function selectHostedOAuthConfig(providerId: string, selectedId?: string) {
  const definition = getHostedMcpProvider(providerId);
  if (!definition || !usesRegisteredOAuth(definition)) throw new Error(`This ${INTEGRATION_LABELS.singular.toLowerCase()} does not use a registered OAuth app.`);
  return resolveHostedOAuthConfig(definition, getIntegrationAuthConfigRegistry(), getIntegrationOwnerId(), getRegisteredMcpRedirectUrl(providerId), selectedId);
}

/** Serialize pending connection creation against deleting its registered app. */
export function withHostedOAuthConfigLock<T>(id: string, operation: () => Promise<T>): Promise<T> {
  return fileLock({ dir: path.join(/* turbopackIgnore: true */ getIntegrationsDir(), 'locks') }).withLock(`mcp-auth-config:${id}`, operation);
}

/**
 * An `OAuthClientProvider` for an MCP server, backed by the sealed MCP-server store. Pass
 * `onRedirect` during an interactive add to capture the authorization URL; omit it at build time
 * (the SDK only redirects when interactive, and build can't).
 */
export function mcpOAuthProviderFor(entry: { id: string }, onRedirect?: (url: URL) => void, options?: {
  redirectUri?: string;
  interactive?: boolean;
  callbackChannel?: 'web' | 'desktop';
  onState?: (state: McpOAuthState) => void;
}) {
  const store = getMcpServerStore();
  const server = store.get(entry.id);
  const hosted = server ? hostedMcpDefinition(server) : undefined;
  const profile = hosted?.auth?.kind === 'oauth' ? hosted.auth : undefined;
  const registered = usesRegisteredOAuth(hosted);
  return makeMcpOAuthProvider({
    redirectUrl: registered ? getRegisteredMcpRedirectUrl(hosted!.id) : options?.redirectUri ?? getMcpOAuthRedirectUrl(entry.id),
    // Each place registers its own client, named so the app's consent screen and settings say which place it is.
    clientName: server?.app ? appClientName(server.app.place) : APP_NAME,
    grantTypes: profile?.grantTypes,
    tokenEndpointAuthMethod: profile?.tokenEndpointAuthMethod,
    scopes: profile?.scopes,
    requireInteractiveAuthorization: profile?.authorizeBeforeConnect,
    authorizationParams: profile?.authorizationParams,
    ...(registered ? { registeredClient: async () => {
      const current = store.get(entry.id);
      // Token invalidation legitimately changes credentialRevision during SDK
      // recovery. OAuth authority is the server/client binding, while captured
      // tool transports separately enforce the credential revision on execution.
      if (!current?.enabled || !server || !current.authConfigId || current.authConfigId !== server.authConfigId ||
          current.url !== server.url || current.slug !== server.slug || current.providerId !== server.providerId ||
          current.accountId !== server.accountId || current.auth.kind !== 'oauth') {
        throw new Error(`The account's OAuth app changed or was disconnected. Reconnect from Settings.`);
      }
      const saved = await store.getOAuthState(entry.id);
      const redirectUri = !options?.interactive && typeof saved?.redirectUri === 'string' ? saved.redirectUri : getRegisteredMcpRedirectUrl(hosted!.id);
      const opened = await resolveHostedOAuthConfig(hosted!, getIntegrationAuthConfigRegistry(), getIntegrationOwnerId(), redirectUri, current.authConfigId);
      return { clientId: opened.config.oauth!.clientId, clientSecret: opened.clientSecret };
    } } : {}),
    load: async () => ((await store.getOAuthState(entry.id)) ?? {}) as McpOAuthState,
    compareAndSave: async (revision, state) => store.compareAndSetOAuthState(entry.id, revision,
      state as unknown as Record<string, unknown>) as Promise<McpOAuthState | null>,
    ...(onRedirect ? { onRedirect } : {}),
    interactive: options?.interactive,
    callbackChannel: options?.callbackChannel,
    onState: options?.onState,
    ...(profile?.issuerAliases ? { issuerAliases: profile.issuerAliases } : {}),
  });
}

/**
 * Build the auth header for `connectMcpClient` from the server's auth + unsealed secret. A
 * `bearer` account is any static key. The catalog's `basic` scheme sends it as Basic credentials.
 */
export function mcpAuthHeaders(auth: McpServerAuth, secret: string | null, scheme?: 'basic'): Record<string, string> | undefined {
  if (!secret) return undefined;
  if (auth.kind === 'bearer') return { Authorization: `${scheme === 'basic' ? 'Basic' : 'Bearer'} ${secret}` };
  if (auth.kind === 'header') return { [auth.header]: secret };
  return undefined;
}

export const MCP_TIMEOUT_MS = MCP_CONNECT_TIMEOUT_MS;
export function withTimeout<T>(p: Promise<T>, ms: number, label: string, onLateResolve?: (value: T) => void | Promise<unknown>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    p.then((value) => {
      clearTimeout(timer);
      if (expired) {
        void Promise.resolve().then(() => onLateResolve?.(value)).catch(() => {});
      } else resolve(value);
    }, (error) => {
      clearTimeout(timer);
      if (!expired) reject(error);
    });
  });
}

/**
 * The integration engine's single subject id. Single-user/local-first → `'local'`; the env override
 * is the seam for a future multi-tenant adapter (derive from the authenticated session, spec §20).
 */
export function getIntegrationOwnerId(): string {
  return process.env.INTEGRATIONS_OWNER_ID ?? 'local';
}

/**
 * Whether the approval gate auto-allows everything: on in dev, never in production.
 * `INTEGRATIONS_AUTO_APPROVE=0` turns the real gate on in dev (to exercise approval cards). There is
 * deliberately no switch that turns the gate off in production.
 */
/**
 * The approval mode for an MCP action, from the person's server and tool
 * choices, or `undefined` for the engine's default. The runtime's gate uses
 * it, and so does anything that must know beforehand whether a call would
 * stop for approval (an @ search, which never should).
 */
export function resolveMcpApprovalMode(input: { actionId: string; mutating: boolean; connection: { id: string; providerId: string } }): ApprovalMode | undefined {
  const match = /^mcp\.([A-Za-z0-9_]+)\.(.+)$/.exec(input.actionId);
  const { servers, approvalSettings } = getMcpServerStore().getApprovalSnapshot();
  if (!match) {
    // Built-in MCPs retain their native policy and any older explicit tool
    // choices. The provider settings' action-wide override takes priority.
    const explicit = getActionOverride(input.actionId);
    if (explicit) return explicit;
    const hosted = servers.find(server => server.providerId === input.connection.providerId &&
      hostedMcpConnectionId(server) === input.connection.id && input.actionId.startsWith(`${server.providerId}.`));
    return hosted ? mcpToolApprovalOverride(hosted.toolOverrides?.[input.actionId.slice(hosted.providerId!.length + 1)]) : undefined;
  }
  const server = servers.find(server => server.slug === match[1]);
  if (!server || server.providerId || !server.enabled || hostedMcpConnectionId(server) !== input.connection.id) return 'ask';
  return resolveMcpToolApproval(server, match[2]!, approvalSettings.defaultPolicy, input.mutating);
}

/** Whether a read-only call would stop for approval, as the runtime's gate decides it, short of a one-time grant. */
export function readWouldAsk(actionId: string, connection: { id: string; providerId: string }): boolean {
  if (devAutoApprove()) return false;
  return (resolveMcpApprovalMode({ actionId, mutating: false, connection }) ?? resolveApprovalMode({ actionId, risk: 'low', mutating: false })) === 'ask';
}

export function devAutoApprove(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV === 'production') return false;
  return env.INTEGRATIONS_AUTO_APPROVE !== '0';
}

/** De-dupe auth configs by id (operator env wins over a same-id bundled default). */
function dedupeById(configs: AuthConfigInput[]): AuthConfigInput[] {
  const byId = new Map<string, AuthConfigInput>();
  for (const c of configs) byId.set(c.id, c);
  return [...byId.values()];
}

interface Built {
  runtime: IntegrationRuntime;
  admin: AuthConfigAdmin;
  mcpClients: ConnectedMcpClient[];
  mcpViews: Map<string, McpViewConnection>;
  builtAt: number;
  configuration: string;
  /** The managed source files this build read (preferences and credential revisions). */
  managedConfiguration: string;
  managedSources: ManagedSourceStatus[];
  discoveryUnavailable: boolean;
  /** Set once a newer build replaced this one: its transports take no new work. */
  liveness: { superseded: boolean };
}

export interface McpViewConnection {
  snapshot: McpServerEntry;
  tools: McpToolDef[];
  readResource: ConnectedMcpClient['readResource'];
  /** The server's prompts, kept until it says they changed. Empty when it offers none. */
  listPrompts(): Promise<McpPromptDef[]>;
  /** One prompt filled in. Refused when the server offers no prompts. */
  getPrompt(params: { name: string; arguments?: Record<string, string> }): Promise<McpPromptResult>;
  /** What the server reported when this transport opened: protocol, extension capabilities, identity. */
  server?: ConnectedMcpClient['server'];
}

/**
 * The built runtime, its in-flight build and the invalidation counter. One per
 * process: route handlers, the WebSocket host and startup are separate bundles,
 * and each used to build its own runtime (its own MCP sockets), with an
 * invalidation reaching only the bundle that called it.
 */
const rt = processState('integrations.runtime', () => ({
  generation: 0,
  cachedBuilt: null as Built | null,
  /** The build an invalidation dropped, still good for checks while its replacement builds (`getBuilt`). */
  retired: null as Built | null,
  inFlight: null as Promise<Built> | null,
}));

// NOTE (hosted, deferred — Phase 3): every route operates on the runtime's default `local`
// owner. The hosted/multi-tenant adapter MUST derive `ownerId` from the authenticated
// session/API key and pass it to runAction/beginAuth/connectDirect/listConnections (and pair it
// with row-level tenant isolation, spec §20). Until then this is single-user local.
async function build(): Promise<Built> {
  const buildGeneration = rt.generation;
  const liveness = { superseded: false };
  // Read before registering, so a change landing mid-build is seen as a change afterwards.
  const managedConfiguration = managedSourcesSignature();
  const mcpViews = new Map<string, McpViewConnection>();
  const dir = getIntegrationsDir();
  // CLI + dev server share one home, so the file store's read-modify-write and the runtime's
  // refresh single-flight need a CROSS-PROCESS lock, not an in-process mutex.
  const lock = fileLock({ dir: path.join(/* turbopackIgnore: true */ dir, 'locks') });
  const store = fileStore({ dir, lock });
  const secretBox = aesGcmSecretBox({ key: getOrCreateKey(dir) });
  const authConfigStore = savedAuthConfigStore(dir, lock);
  const registry = createRegistry();
  const quickbooksEnvironment = process.env.INTEGRATIONS_QUICKBOOKS_ENVIRONMENT;
  if (quickbooksEnvironment !== undefined && quickbooksEnvironment !== 'production' && quickbooksEnvironment !== 'sandbox') {
    throw new Error('INTEGRATIONS_QUICKBOOKS_ENVIRONMENT must be production or sandbox.');
  }
  registerAllProviders(registry, {
    quickbooks: {
      // Existing connections retain their stored environment. This selects new authorizations.
      environment: quickbooksEnvironment ?? 'production',
    },
  }); // all first-party providers (real global fetch)

  const redactor = createRedactor();
  const runtime = createIntegrationRuntime({
    registry,
    store,
    authRequests: store,
    authorizationRequired: request => {
      const url = new URL('/connect', getRemoteBaseUrl() ?? getLocalBaseUrl());
      url.searchParams.set('provider', request.providerId);
      url.searchParams.set('scopes', JSON.stringify(request.scopes));
      if (request.authConfigId) url.searchParams.set('client', request.authConfigId);
      if (request.existingConnectionId) url.searchParams.set('connection', request.existingConnectionId);
      return url.href;
    },
    secretBox,
    lock,
    redactor,
    // The production registry: bundled default public clients ∪ operator env clients (in-process)
    // ∪ the persisted BYO store (`.config/integrations/auth-configs.json`, secrets sealed). The home
    // store — managed via the admin/UI — is the durable, syncs-with-your-home path; env is a
    // bootstrap layer.
    authConfigs: storeAuthConfigRegistry({
      bundled: dedupeById([...DEFAULT_AUTH_CONFIGS, ...buildAuthConfigs()]),
      store: authConfigStore,
      secretBox,
    }),
    // Real grant-remembering gate (reads allow, mutating → grant-or-ask). Dev auto-allows so the
    // chat works end-to-end; production runs the real gate (resolved from the approval card in
    // chat, via /api/integrations/approve). `INTEGRATIONS_AUTO_APPROVE=0` runs the real gate in dev.
    approval: appApprovalPolicy({ autoApprove: devAutoApprove(), resolveMode: resolveMcpApprovalMode, hubStore: hubApprovalStore }),
    onActionRun: (e) => {
      if (e.phase === 'finish') {
        // Redacted previews; safe to log. Helps eyeball the flow during testing.
        console.log(`[integrations] ${e.actionId} → ${e.status}`);
      }
    },
    prepareMcpResult: async invocation => {
      if (process.env.RI_MCP_APPS !== '0') return (await import('@/lib/mcp-apps/service')).prepareMcpResultCapture(invocation);
    },
  });

  // Manages BYO auth configs (seals secrets, enforces cross-store invariants) for the admin UI.
  // `getProvider` lets it reject a scheme/scope-incompatible config before persisting it.
  const admin = createAuthConfigAdmin({
    store: authConfigStore,
    connections: store,
    secretBox,
    getProvider: (id) => usesRegisteredOAuth(getHostedMcpProvider(id)) ? undefined : registry.getProvider(id),
  });
  const removeConfig = admin.removeConfig.bind(admin);
  admin.removeConfig = async (id) => withHostedOAuthConfigLock(id, async () => {
    if (getMcpServerStore().list().some(server => server.authConfigId === id)) {
      throw new IntegrationError('conflict', `Disconnect the account or cancel its pending setup before removing its OAuth app.`);
    }
    await removeConfig(id);
  });

  // Managed sources (a user's Composio project): one source-namespaced provider per application.
  const managed = await registerManagedSources({
    registry, store, redactor, ownerId: getIntegrationOwnerId(),
    onToolsChanged: () => invalidateIntegrationRuntime(),
    approvalBypassed: devAutoApprove(),
  });
  let discoveryUnavailable = managed.discoveryUnavailable;

  // Discover accounts independently, then publish each provider once. Its canonical
  // tools dispatch through the selected connection rather than the last client loaded.
  const mcpClients: ConnectedMcpClient[] = [];
  const mcpStore = getMcpServerStore();
  const entries = mcpStore.list();
  for (const definition of HOSTED_MCP_PROVIDERS) {
    const accounts = entries.filter(entry => entry.providerId === definition.id);
    for (const connection of await store.list({ ownerId: getIntegrationOwnerId(), providerId: definition.id })) {
      const account = accounts.find(entry => hostedMcpConnectionId(entry) === connection.id);
      if (await hostedMcpRequiresAuth(account, mcpStore)) {
        await markHostedMcpReconnectRequired(definition.id, store, getIntegrationOwnerId(), connection.id);
      }
    }
  }
  interface PreparedAccount {
    entry: McpServerEntry;
    client: ConnectedMcpClient;
    tools: McpToolDef[];
    sessionToken: string;
    changed: boolean;
    discoveryStarted: boolean;
    ready: boolean;
    unavailable?: boolean;
    readResource?: ConnectedMcpClient['readResource'];
    prompts: McpPromptCache;
  }
  const prepared: PreparedAccount[] = [];
  const recordFailure = async (entry: McpServerEntry, error: unknown, phase: McpServerFailure['phase']) => {
    const message = redactor.redact(error instanceof Error ? error.message : String(error)).slice(0, 2_000);
    const authRejected = await isMcpAuthenticationError(error);
    if (!authRejected) discoveryUnavailable = true;
    const code = error instanceof IntegrationError ? error.status : (error as { code?: unknown } | null)?.code;
    const status = typeof code === 'number' && code >= 100 && code < 600 ? code : undefined;
    await finalizeMcpServer(entry, mcpStore, async current => {
      if (authRejected) {
        const saved = await store.get(hostedMcpConnectionId(current));
        if (saved) await store.setStatus(saved.connection.id, 'needs_reauth', message);
      } else if (current.providerId && await hostedMcpRequiresAuth(current, mcpStore)) {
        await markHostedMcpReconnectRequired(current.providerId, store, getIntegrationOwnerId(), hostedMcpConnectionId(current));
      }
      await mcpStore.setHealth(current.id, {
        lastStatus: authRejected ? 'error' : 'unreachable', lastError: message, lastCheckedAt: new Date().toISOString(),
        lastFailure: { kind: authRejected ? 'auth' : 'unavailable', phase, ...(status !== undefined ? { status } : {}) },
      });
    }).catch(() => {});
    console.warn(`[integrations] MCP server "${entry.slug}" ${phase} failed: ${message}`);
    return authRejected;
  };
  const restoreCachedDefinitions = async (entry: McpServerEntry) => {
    const cached = readMcpMetadata(dir).find(row => row.entry.id === entry.id);
    const stored = await store.get(hostedMcpConnectionId(entry));
    if (!stored || !cached?.capabilities || cached.capabilities.revision !== entry.capabilityRevision ||
      !isCurrentMcpTransport(entry, mcpStore)) return;
    // Schemas are useful during an outage, but are never proof that credentials work.
    // Ingestion preserves the existing row and credential instead of activating it.
    const unavailable = async (): Promise<never> => {
      throw new IntegrationError('provider_unavailable',
        `${entry.displayName} is temporarily unavailable. Connection discovery will retry shortly. No request was sent.`);
    };
    prepared.push({ entry, tools: redactor.redact(cached.capabilities.tools) as McpToolDef[],
      client: { listTools: async () => ({ tools: [] }), callTool: unavailable, readResource: unavailable, close: async () => {} },
      sessionToken: 'mcp-session', changed: false, discoveryStarted: false, ready: false, unavailable: true, prompts: new McpPromptCache() });
  };
  for (const entry of entries) {
    if (!entry.enabled) continue;
    // A verified auth rejection needs new credentials, not periodic rediscovery
    // that can falsely reactivate Basic credentials on an unauthenticated tool list.
    if (entry.lastFailure?.kind === 'auth') {
      await restoreCachedDefinitions(entry);
      continue;
    }
    let client: ConnectedMcpClient | undefined;
    const candidate = { entry, changed: false, discoveryStarted: false, ready: false, prompts: new McpPromptCache() } as PreparedAccount;
    // Prompts change on their own: only the list is read again, never the tools or the connection.
    const onPromptsChanged = () => candidate.prompts.changed();
    const onToolsChanged = () => {
      // An initial notification before discovery is covered by the first read.
      // During pagination it can invalidate pages already read, so restart.
      if (!candidate.discoveryStarted || candidate.changed) return;
      candidate.changed = true;
      if (candidate.ready) invalidateIntegrationRuntime();
    };
    try {
      const hosted = hostedMcpDefinition(entry);
      let sessionToken = 'mcp-session';
      if (hosted?.localCommand) {
        // The executable comes only from our catalog. A custom URL can never launch a process.
        client = await withTimeout(
          connectMcpClient({ command: hosted.localCommand, name: entry.slug, onToolsChanged, onPromptsChanged, knownLegacy: mcpKnownLegacy(entry), ...mcpFormOptions(entry) }),
          MCP_TIMEOUT_MS, `connect MCP "${entry.slug}"`, lateClient => lateClient.close(),
        );
      } else if (entry.auth.kind === 'oauth') {
        const state = await mcpStore.getOAuthState(entry.id);
        if (state) registerMcpSecrets(redactor, state as McpOAuthState);
        if (!state?.tokens) {
          await mcpStore.setHealth(entry.id, { lastStatus: 'unreachable', lastError: 'Awaiting authorization', lastCheckedAt: new Date().toISOString() });
          await restoreCachedDefinitions(entry);
          continue;
        }
        client = await withTimeout(
          connectMcpClient({ url: entry.url, name: entry.slug, onToolsChanged, onPromptsChanged, knownLegacy: mcpKnownLegacy(entry), ...mcpFormOptions(entry), ...mcpOAuthTransportOptions(entry), authProvider: mcpOAuthProviderFor(entry, undefined, { onState: state => registerMcpSecrets(redactor, state) }) }),
          MCP_TIMEOUT_MS, `connect MCP "${entry.slug}"`, lateClient => lateClient.close(),
        );
        const tokens = (await mcpStore.getOAuthState(entry.id))?.tokens as { access_token?: string } | undefined;
        sessionToken = tokens?.access_token ?? 'mcp-session';
      } else {
        const secret = await mcpStore.openSecret(entry.id);
        if (entry.providerId && entry.auth.kind === 'bearer' && !secret) {
          await mcpStore.setHealth(entry.id, { lastStatus: 'unreachable', lastError: 'A connection token is required.', lastCheckedAt: new Date().toISOString() });
          await restoreCachedDefinitions(entry);
          continue;
        }
        if (secret) {
          redactor.register(secret, 'mcp_secret');
          if (hosted?.tokenAuth?.scheme === 'basic') {
            const credential = Buffer.from(secret, 'base64').toString('utf8');
            redactor.register(credential, 'mcp_basic_credential');
            const colon = credential.indexOf(':');
            if (colon >= 0) redactor.register(credential.slice(colon + 1), 'mcp_basic_password');
          }
        }
        sessionToken = secret ?? 'mcp-session';
        client = await withTimeout(
          connectMcpClient({ url: entry.url, name: entry.slug, headers: mcpAuthHeaders(entry.auth, secret, hosted?.tokenAuth?.scheme), onToolsChanged, onPromptsChanged, knownLegacy: mcpKnownLegacy(entry), ...mcpFormOptions(entry) }),
          MCP_TIMEOUT_MS, `connect MCP "${entry.slug}"`, lateClient => lateClient.close(),
        );
      }
      const connected = client;
      client = drainMcpClient({
        ...connected,
        callTool: async (params, options) => {
          const stored = await store.get(hostedMcpConnectionId(candidate.entry));
          // Recheck access immediately before sending. An ordinary age refresh
          // can still let requests already admitted by this client finish.
          if (candidate.changed || !isCurrentMcpTransport(candidate.entry, mcpStore)) {
            throw new IntegrationError('tools_changed', 'The connection access or tools changed before dispatch. No request was sent.');
          }
          if (stored?.connection.status !== 'active') {
            throw new NeedsReauthError(hostedMcpConnectionId(candidate.entry), 'The connection access changed before dispatch. No request was sent.');
          }
          if (options?.signal?.aborted) throw new IntegrationError('denied', 'The request was cancelled before dispatch. No request was sent.');
          try { return await connected.callTool(params, ...(options ? [options] : [])); }
          catch (error) {
            // Stop new sends when the transport really fails. One timeout,
            // caller cancellation or form Ri could not show affects only that request.
            const formRefused = error instanceof IntegrationError && error.cause instanceof McpFormError;
            if (!formRefused && !(error instanceof DOMException && error.name === 'AbortError') && !await isMcpRequestTimeout(error)) {
              candidate.changed = true;
            }
            throw error;
          }
        },
      });
      candidate.discoveryStarted = true;
      let discovered: { tools: McpToolDef[] } | undefined;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        candidate.changed = false;
        const result = await withTimeout(client.listTools(), MCP_DISCOVERY_TIMEOUT_MS, `discover MCP "${entry.slug}"`);
        if (!candidate.changed) { discovered = result; break; }
      }
      if (!discovered) throw new IntegrationError('provider_unavailable', 'The provider kept changing its tools during discovery. Test the connection again.');
      Object.assign(candidate, { client, tools: redactor.redact(discovered.tools), sessionToken, ready: true });
      prepared.push(candidate);
    } catch (error) {
      await client?.close().catch(() => {});
      const local = getHostedMcpProvider(entry.providerId ?? '')?.localCommand;
      await recordFailure(entry, local && (error as NodeJS.ErrnoException)?.code === 'ENOENT'
        ? new Error('1Password MCP was not found. Install 1Password Desktop on the computer running Ri and enable its local MCP server in Settings > Labs and Settings > Developer. Then reconnect.')
        : error, candidate.discoveryStarted ? 'discover' : 'connect');
      await restoreCachedDefinitions(entry);
    }
  }

  const groups = new Map<string, PreparedAccount[]>();
  for (const candidate of prepared) {
    // An app's places are accounts of one connector, as a provider's accounts are.
    const key = candidate.entry.providerId ?? (candidate.entry.app ? `app:${candidate.entry.app.id}` : `custom:${candidate.entry.id}`);
    groups.set(key, [...(groups.get(key) ?? []), candidate]);
  }
  for (const accounts of groups.values()) {
    const accepted = new Set<string>();
    try {
      await finalizeMcpServers(accounts.map(account => account.entry), mcpStore, async currentAccounts => {
        const valid = currentAccounts.flatMap(current => {
          const account = accounts.find(candidate => candidate.entry.id === current.id)!;
          return account.changed ? [] : [{ account, current }];
        });
        if (!valid.length) return;
        const definitions = [];
        for (const { account, current } of valid) {
          // Another account may have loaded later. Scrub against every secret
          // known by this build before persisting or projecting any definition.
          account.tools = redactor.redact(account.tools);
          const snapshot = await mcpStore.recordCapabilities(current.id, account.tools);
          if (!snapshot) throw new Error(`The ${INTEGRATION_LABELS.singular.toLowerCase()} was removed during discovery.`);
          const facts = account.client.server;
          if (facts && !account.unavailable) {
            const instructionsChanged = await mcpStore.recordProtocol(current.id, redactor.redact(mcpServerProtocol(facts, new Date().toISOString())), facts.negotiation === 'known-legacy');
            // Chats told the old instructions get the new ones when they're next idle (server-instructions.ts).
            if (instructionsChanged) void import('./server-instructions').then(m => m.recycleForInstructionsChange(current)).catch(() => {});
          }
          account.entry = snapshot;
          const hosted = hostedMcpDefinition(snapshot);
          const runTransport = async <T>(operation: () => Promise<T>, phase: 'call' | 'resource'): Promise<T> => {
            try { return redactor.redact(await operation()); }
            catch (error) {
              if ((error instanceof IntegrationError && (error.code === 'tools_changed' || error.code === 'denied')) ||
                  (error instanceof DOMException && error.name === 'AbortError')) throw error;
              // Expiring one request does not revoke credentials or break the
              // shared transport. Other in-flight calls continue.
              if (await isMcpRequestTimeout(error)) {
                await finalizeMcpServer(snapshot, mcpStore, current => mcpStore.setHealth(current.id, {
                  lastStatus: current.lastStatus, lastError: current.lastError, lastFailure: current.lastFailure,
                  lastCheckedAt: current.lastCheckedAt ?? new Date().toISOString(),
                  lastRequestError: { code: 'provider_timeout', message: redactor.redact(error instanceof Error ? error.message : String(error)).slice(0, 2_000), at: new Date().toISOString() },
                })).catch(() => {});
                throw error;
              }
              // Retire a broken transport on the next access. Never retry the
              // action: paid requests may already have crossed the wire.
              if (!account.unavailable && rt.generation === buildGeneration && !liveness.superseded) {
                const authRejected = await recordFailure(snapshot, error, phase);
                invalidateIntegrationRuntime();
                if (authRejected) throw new NeedsReauthError(hostedMcpConnectionId(snapshot), 'The service rejected the connection credentials.');
              }
              throw error;
            }
          };
          definitions.push({
            name: snapshot.slug,
            client: { listTools: async () => ({ tools: account.tools }), callTool: (params: { name: string; arguments?: Record<string, unknown> }, options?: { signal?: AbortSignal }) => {
              // Ri calling a personal app for a chat: a signed context the app can pass back on its hub calls,
              // so they're credited to that chat and nobody else (hub/origin.ts).
              const meta = snapshot.app ? invocationMeta(snapshot.url) : undefined;
              const request = meta ? { ...params, _meta: { ...(params as { _meta?: Record<string, unknown> })._meta, ...meta } } : params;
              return runTransport(() => account.client.callTool(request, ...(options ? [options] : [])), 'call');
            } },
            ownerId: getIntegrationOwnerId(), connectionId: hostedMcpConnectionId(snapshot), sessionToken: account.sessionToken,
            ...(account.unavailable ? { preserveConnection: true } : {}),
            isCurrentTransport: () => {
              if (rt.generation !== buildGeneration || liveness.superseded || account.changed || mcpStore.get(snapshot.id)?.capabilityRevision !== snapshot.capabilityRevision) {
                throw new IntegrationError('tools_changed', `The ${INTEGRATION_LABELS.singular.toLowerCase()} tools changed. Refresh the available tools before trying again.`);
              }
              return isCurrentMcpTransport(snapshot, mcpStore);
            },
            ...(hosted ? {
              identity: { providerId: hosted.id, displayName: hosted.displayName, label: snapshot.displayName, accountId: snapshot.accountId, authConfigId: snapshot.authConfigId },
              trustToolAnnotations: trustHostedMcpAnnotations(hosted, snapshot.url),
              ...(hosted.defaultMutationRisk ? { defaultRisk: hosted.defaultMutationRisk } : {}),
            } : snapshot.app ? {
              identity: { providerId: mcpToolkitId(snapshot), displayName: snapshot.app.name, label: appPlaceLabel(snapshot.app.place), accountId: appPlaceAccountId(snapshot.app.place) },
              trustToolAnnotations: true,
            } : { trustToolAnnotations: true }),
            ...(snapshot.toolOverrides ? { toolOverrides: mcpIngestOverrides(snapshot.toolOverrides) } : {}),
          });
          account.readResource = params => runTransport(() => account.client.readResource(params), 'resource');
        }
        const results = await ingestMcpServers(registry, store, secretBox, definitions);
        for (const result of results) {
          const { account } = valid.find(item => hostedMcpConnectionId(item.current) === result.connectionId)!;
          if (account.unavailable) { accepted.add(account.entry.id); continue; }
          await mcpStore.setHealth(account.entry.id, {
            lastStatus: 'ok', lastToolCount: result.toolCount, lastCheckedAt: new Date().toISOString(),
            tools: result.tools.map(mcpToolInfo),
          });
          accepted.add(account.entry.id);
          mcpClients.push(account.client);
          // A prompt is the person's own request, so reading one never retires the transport.
          const offersPrompts = !!account.client.server?.capabilities?.prompts && !!account.client.listPrompts && !!account.client.getPrompt;
          const promptClient = account.client;
          mcpViews.set(account.entry.id, {
            snapshot: account.entry, tools: account.tools,
            readResource: account.readResource!,
            listPrompts: () => offersPrompts ? account.prompts.read(async () => redactor.redact((await promptClient.listPrompts!()).prompts)) : Promise.resolve([]),
            getPrompt: async (params) => {
              if (!offersPrompts) throw new IntegrationError('not_found', `${account.entry.displayName} offers no prompts.`);
              return redactor.redact(await promptClient.getPrompt!(params));
            },
            ...(account.client.server ? { server: redactor.redact(account.client.server) } : {}),
          });
        }
      });
    } catch (error) {
      for (const account of accounts) await recordFailure(account.entry, error, 'publish');
    } finally {
      await Promise.all(accounts.filter(account => !accepted.has(account.entry.id)).map(account => account.client.close().catch(() => {})));
    }
  }

  const configuration = mcpConfigurationSignature(entries.map(entry => prepared.find(candidate => candidate.entry.id === entry.id)?.entry ?? entry));
  if (configuration !== mcpConfigurationSignature(mcpStore)) invalidateIntegrationRuntime();
  if (managedConfiguration !== managedSourcesSignature()) invalidateIntegrationRuntime();
  return { runtime, admin, mcpClients, mcpViews, builtAt: Date.now(), configuration, managedConfiguration, managedSources: managed.sources, discoveryUnavailable, liveness };
}

/** Changes made by another process must also refresh the tool projection. */
function mcpConfigurationSignature(source: McpServerStore | readonly McpServerEntry[]): string {
  const entries = 'list' in source ? source.list() : source;
  return JSON.stringify(entries.map(entry => ({
    id: entry.id, slug: entry.slug, providerId: entry.providerId, connectionId: entry.connectionId,
    accountId: entry.accountId, authConfigId: entry.authConfigId, displayName: entry.displayName,
    url: entry.url, enabled: entry.enabled, auth: entry.auth, credentialRevision: entry.credentialRevision,
    capabilityRevision: entry.capabilityRevision, toolOverrides: mcpIngestOverrides(entry.toolOverrides),
  })).sort((a, b) => a.id.localeCompare(b.id)));
}

/** Servers without list-change notifications are rechecked on use after five minutes. */
export const MCP_DISCOVERY_MAX_AGE_MS = 5 * 60_000;
/** A temporary outage keeps known tools and retries discovery on use after a short cooldown. */
export const MCP_DISCOVERY_RETRY_MS = 15_000;
/** How soon the person opening an app on a server the build couldn't reach may rebuild to reach it again. */
export const MCP_VIEW_RETRY_MS = 3_000;

async function closeClients(b: Built): Promise<void> {
  await Promise.all(b.mcpClients.map((c) => c.close().catch(() => {})));
}

/**
 * The built runtime. A build past its age is rebuilt before it answers, so a
 * tool call always runs on current discovery. `stale` is for checks that only
 * read what a build already knows (a connected app's access, its status poll,
 * the context a message carries): they get the current build even past its
 * age, and a refresh starts in the background, so a check never waits on
 * reconnecting every server. The same holds after an invalidation (a server's
 * tools changed, or its transport failed): checks read the build it dropped
 * until the new one lands, so one slow server never holds up the checks for
 * the rest. A changed configuration is never stale-served.
 */
async function getBuilt(options: { stale?: boolean } = {}): Promise<Built> {
  const isCurrent = (built: Built) => built.configuration === mcpConfigurationSignature(getMcpServerStore()) &&
    built.managedConfiguration === managedSourcesSignature();
  const cached = rt.cachedBuilt;
  if (!cached && options.stale && rt.retired && isCurrent(rt.retired)) {
    void refreshBuilt().catch(() => {});
    return rt.retired;
  }
  if (cached) {
    const current = isCurrent(cached);
    const maxAge = cached.discoveryUnavailable ? MCP_DISCOVERY_RETRY_MS : MCP_DISCOVERY_MAX_AGE_MS;
    if (current && Date.now() - cached.builtAt < maxAge) return cached;
    if (current && options.stale) {
      void refreshBuilt().catch(() => {});
      return cached;
    }
    // A refresh already under way started after this build aged out: wait for it. Taking it retires this one.
    if (current && rt.inFlight) return rt.inFlight;
    invalidateIntegrationRuntime();
  }
  return refreshBuilt();
}

/** One build at a time. A finished build replaces the cached one, which takes no new work and closes once its own work ends. */
function refreshBuilt(): Promise<Built> {
  if (rt.inFlight) return rt.inFlight;
  const inFlight = (async () => {
    // Loop so a config change that lands mid-build (a `generation` bump from
    // invalidateIntegrationRuntime) rebuilds with the latest config instead of caching stale state.
    for (;;) {
      const myGen = rt.generation;
      const built = await build();
      if (myGen === rt.generation) {
        const old = rt.cachedBuilt;
        rt.cachedBuilt = built;
        rt.retired = null;
        if (old && old !== built) {
          old.liveness.superseded = true;
          void closeClients(old).catch(() => {});
        }
        return built;
      }
      await closeClients(built).catch(() => {});
    }
  })();
  rt.inFlight = inFlight;
  void inFlight.finally(() => { if (rt.inFlight === inFlight) rt.inFlight = null; }).catch(() => {});
  return inFlight;
}

/** The runtime. `stale` takes the current build even past its age, as a check does (`getBuilt`). */
export async function getIntegrationRuntime(options: { stale?: boolean } = {}): Promise<IntegrationRuntime> {
  return (await getBuilt(options)).runtime;
}

/** Per-account UI definitions and resource access from the existing transport. */
export async function getMcpViewConnection(serverId: string): Promise<McpViewConnection | null> {
  const { view, connections } = await getMcpViewAuthority(serverId);
  if (!view || !isCurrentMcpTransport(view.snapshot, getMcpServerStore())) return null;
  return connections.some(value => value.id === hostedMcpConnectionId(view.snapshot) && value.status === 'active') ? view : null;
}

/**
 * Everything a connected app's access check reads, from one build: its
 * runtime, the owner's connections, and the server's view transport as that
 * build opened it (null when it has none). One build, so a refresh landing
 * between reads can't make a check refuse spuriously. The caller checks the
 * transport is still current (`isCurrentMcpTransport`) against the server
 * entry it reads. `stale` as for the build (`getBuilt`): checks pass it,
 * operations don't. `retry` is the person opening an app (or its Try
 * again): a server this build couldn't reach is tried again now rather than
 * after the retry window, at most once every MCP_VIEW_RETRY_MS. Only the
 * person's action does this, since a rebuild reconnects every server: a
 * screen calling its down server again and again waits out the window.
 */
export async function getMcpViewAuthority(serverId: string, options: { stale?: boolean; retry?: boolean } = {}): Promise<{ runtime: IntegrationRuntime; connections: Awaited<ReturnType<IntegrationRuntime['listConnections']>>; view: McpViewConnection | null }> {
  let built = await getBuilt(options);
  if (options.retry && built.discoveryUnavailable && !built.mcpViews.has(serverId) && getMcpServerStore().get(serverId)?.enabled
    && Date.now() - built.builtAt >= MCP_VIEW_RETRY_MS) built = await refreshBuilt();
  const connections = await built.runtime.listConnections({ ownerId: getIntegrationOwnerId() });
  return { runtime: built.runtime, connections, view: built.mcpViews.get(serverId) ?? null };
}

/** How each managed source fared in the current build (key rejected, unreachable, cached tools). */
export async function getManagedSourceStatuses(): Promise<ManagedSourceStatus[]> {
  return (await getBuilt()).managedSources;
}

/** The BYO auth-config admin service (add/remove/setDefault your own OAuth clients). */
export async function getIntegrationAdmin(): Promise<AuthConfigAdmin> {
  return (await getBuilt()).admin;
}

/**
 * Drop the cached runtime so the next access rebuilds (re-ingesting MCP servers). Call after any
 * change to the MCP-server store. Bumps a generation counter so an in-flight build can't cache
 * stale state. Old clients stop accepting work immediately and close after their
 * already-started operations finish, under the SDK's finite request deadlines.
 */
export function invalidateIntegrationRuntime(): void {
  rt.generation += 1;
  const old = rt.cachedBuilt;
  rt.cachedBuilt = null;
  if (old) rt.retired = old;
  if (old) void closeClients(old).catch(() => {});
}

/**
 * The integration actions to expose to the in-app AI SDK chat, as a Vercel AI SDK `ToolSet` over the
 * gated `runAction`. Scoped to the toolkits of providers the owner has actually CONNECTED — so the
 * model isn't flooded with ~150 tools for unconnected services (and there's nothing to expose
 * until you connect something). Tool results are already redacted inside `runAction`; structured
 * pauses (auth/approval) come back to the model as model-safe next steps.
 */
export async function getIntegrationTools(
  ownerId: string = getIntegrationOwnerId(),
  opts: Partial<WorkspaceIntegrationFilter> = {},
): Promise<ToolSet> {
  const runtime = await getIntegrationRuntime();
  let toolkitIds: string[];
  let connectionPins: Record<string, string>;
  if (opts.toolkits) {
    // A workspace allowlist (SDK parity with the harness path, §6d), already resolved with its pins.
    const connected = new Set((await runtime.listConnections({ ownerId })).map((c) => c.providerId));
    toolkitIds = runtime.getToolkits().filter((t) => connected.has(t.providerId) && opts.toolkits!.includes(t.id)).map((t) => t.id);
    connectionPins = { ...opts.connectionPins };
  } else {
    // Ri's own reach: every connected toolkit, with personal apps on Ri's own connection to them.
    ({ toolkits: toolkitIds, connectionPins } = await resolveRiIntegrationFilter(runtime, ownerId));
  }
  if (toolkitIds.length === 0) return {};
  return toToolSet(runtime, {
    ownerId,
    toolkits: toolkitIds,
    ...(Object.keys(connectionPins).length ? { connectionPins } : {}),
    ...(opts.allowedAccounts ? { allowedAccounts: opts.allowedAccounts } : {}),
    caller: { type: 'agent' },
    onPause: (actionId, outcome) => {
      // The approval pending is registered inside ApprovalPolicy.check (it has the grant key);
      // this is just a server-side trace of auth/approval pauses the model hit.
      if (!outcome.ok) console.log(`[integrations] ${actionId} paused → ${outcome.reason}`);
    },
  });
}

/**
 * Resolve a workspace's integration allowlist into the engine projection filters
 * (docs/integrations-workspace-scoping-spec.md §6b): toolkits to expose, hard pins, and allowed
 * account sets, all derived server-side and fail-closed. See `resolveIntegrationFilter`.
 */
export async function resolveWorkspaceIntegrationFilter(
  workspaceId: string,
  ownerId: string = getIntegrationOwnerId(),
  /** A build the caller already holds. Omitted: the current one. */
  runtime?: IntegrationRuntime,
): Promise<WorkspaceIntegrationFilter> {
  const scopes = getWorkspace(workspaceId)?.integrationScopes ?? [];
  if (scopes.length === 0) return { toolkits: [], connectionPins: {}, allowedAccounts: {} };
  return resolveIntegrationFilter(scopes, runtime ?? await getIntegrationRuntime(), ownerId, workspaceId);
}

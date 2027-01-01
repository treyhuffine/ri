import { getHostedMcpProvider, PROVIDER_CATALOG } from '@integrations/engine/providers';
import { hostedMcpConnectionId, hostedMcpEndpointSetup } from '@/lib/integrations/hosted-mcp';
import { getIntegrationConnectionStore, getIntegrationOwnerId, getMcpServerStore, getProviderStatuses } from '@/lib/integrations/runtime';
import { parseManagedToolkitId } from '@/lib/integrations/sources/applications';
import type { ConnectionRequestProps } from '@/components/integrations/connect/connection-request';
import type { ConnectionRequestAccount } from '@/components/integrations/connect/request-connection';

/**
 * What `/connect` shows: an agent's request for an account, and what this Ri
 * has for it already. The Home puts it in the page (`src/service/interface.ts`).
 */
export async function connectView(params: URLSearchParams): Promise<ConnectionRequestProps | { redirect: string }> {
  /** One sent twice counts as not sent. */
  const param = (name: string) => { const values = params.getAll(name); return values.length === 1 ? values[0] : undefined; };
  const providerId = param('provider') ?? '';
  // A managed account (Gmail through Composio) reconnects on its application's page in Connectors.
  const managed = parseManagedToolkitId(providerId);
  if (managed) return { redirect: `/?settings=plugins&plugin=${encodeURIComponent(`integrations:app:${managed.applicationId}`)}` };
  const hosted = getHostedMcpProvider(providerId);
  const auth = hosted?.auth;
  const registered = auth?.kind === 'oauth' && auth.registration === 'registered';
  const status = registered ? (await getProviderStatuses()).find(provider => provider.id === providerId) : undefined;
  const existingConnectionId = param('connection');
  const servers = hosted ? getMcpServerStore().list().filter(entry => entry.providerId === providerId) : [];
  const accounts: ConnectionRequestAccount[] = hosted ? servers.map(server => ({
    serverId: server.id, connectionId: hostedMcpConnectionId(server), label: server.displayName,
    authConfigId: server.authConfigId, endpointConfig: hostedMcpEndpointSetup(hosted, server),
    configured: registered ? status?.mcp?.accounts?.find(account => account.serverId === server.id)?.configured ?? status?.configured ?? false : true,
  })) : [];
  if (hosted) {
    const previous = await getIntegrationConnectionStore().list({ ownerId: getIntegrationOwnerId(), providerId });
    for (const connection of previous) {
      if (accounts.some(account => account.connectionId === connection.id)) continue;
      accounts.push({ connectionId: connection.id, label: connection.email || connection.label || connection.accountId,
        configured: registered ? status?.configured ?? false : true, endpointConfig: hostedMcpEndpointSetup(hosted) });
    }
  }
  const account = existingConnectionId ? accounts.find(item => item.connectionId === existingConnectionId) : accounts.length === 1 ? accounts[0] : undefined;
  const endpointConfig = hosted?.endpoint
    ? account?.endpointConfig ?? hostedMcpEndpointSetup(hosted)
    : undefined;
  let scopes: string[] = [];
  try {
    const parsed: unknown = JSON.parse(param('scopes') ?? '[]');
    if (Array.isArray(parsed) && parsed.length <= 100 && parsed.every(item => typeof item === 'string' && item.length <= 500)) scopes = parsed;
  } catch { /* The API validates the provider and its allowed scopes. */ }

  return {
    providerId,
    displayName: hosted?.displayName ?? PROVIDER_CATALOG.find(provider => provider.id === providerId)?.displayName ?? providerId,
    authKind: auth?.kind ?? 'oauth',
    credentialLabel: auth?.kind === 'bearer' ? auth.label : undefined,
    helpUrl: auth?.kind === 'bearer' ? auth.helpUrl : undefined,
    endpointConfig,
    ...(registered ? { oauthRegistration: 'registered' as const, configured: account?.configured ?? status?.configured ?? false, redirectUri: status?.mcp?.redirectUri } : {}),
    scopes,
    authConfigId: account?.authConfigId ?? (accounts.length === 0 ? status?.mcp?.authConfigId : undefined) ?? param('client'),
    existingConnectionId: existingConnectionId ?? account?.connectionId,
    ...(account ? { serverId: account.serverId } : {}),
    ...(accounts.length ? { accounts } : {}),
  };
}

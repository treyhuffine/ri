import fs from 'node:fs';
import path from 'node:path';
import { getProvider, type AuthReport, type ProviderRuntimeContext } from '@agentex/agent';
import { getConfigDir } from '@/lib/config/paths';
import { processState } from '@/lib/process-state';
import { HARNESS_REGISTRY, isKnownHarnessId, type HarnessId } from './registry';

export type AuthenticationState = 'connected' | 'disconnected' | 'unknown';
export interface HarnessAuthProbe extends AuthReport {
  authState: AuthenticationState;
  checkedAt: string;
  revision: number;
  lastKnown?: { state: Exclude<AuthenticationState, 'unknown'>; checkedAt: string };
  hasSubscription: boolean;
  hasApiKey: boolean;
  hasBedrock: boolean;
  hasConfiguredUpstream: boolean;
  apiKeyVar: string | null;
}
interface Entry {
  current?: HarnessAuthProbe;
  flight?: { revision: number; startedAt: number; promise: Promise<HarnessAuthProbe> };
  revision: number;
}
const state = () => processState('harness.authentication', () => ({
  homes: new Map<string, { entries: Map<string, Entry>; connected: Set<HarnessId> }>(), revision: 0,
}));
const TTL = 60_000;
const RETURN_COOLDOWN = 1_000;

function homeState() {
  const root = getConfigDir();
  const existing = state().homes.get(root);
  if (existing) return existing;
  const connected = new Set<HarnessId>();
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ root, 'harness-auth-history.json'), 'utf8'));
    if (Array.isArray(saved)) for (const id of saved) if (isKnownHarnessId(id)) connected.add(id);
  } catch { /* No recorded connection history yet. */ }
  // Earlier account measurements are also proof of a previously working connection.
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ root, 'harness-rate-limits.json'), 'utf8'));
    if (saved && typeof saved === 'object') for (const [id, report] of Object.entries(saved)) {
      if (isKnownHarnessId(id) && report && Array.isArray(report.buckets) && report.buckets.length > 0) connected.add(id);
    }
  } catch { /* No account measurements yet. */ }
  const home = { entries: new Map<string, Entry>(), connected };
  state().homes.set(root, home);
  return home;
}

function rememberConnection(harness: HarnessId) {
  const home = homeState();
  if (home.connected.has(harness)) return;
  home.connected.add(harness);
  try {
    const root = getConfigDir();
    fs.mkdirSync(/* turbopackIgnore: true */ root, { recursive: true });
    const file = path.join(/* turbopackIgnore: true */ root, 'harness-auth-history.json');
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(/* turbopackIgnore: true */ tmp, JSON.stringify([...home.connected]));
    fs.renameSync(/* turbopackIgnore: true */ tmp, file);
  } catch { /* In-memory history still works when disk is unavailable. */ }
}

export function hasConnectedBefore(harness: HarnessId): boolean {
  return homeState().connected.has(harness);
}

export interface AuthProbeOptions {
  fresh?: boolean;
  recheckDisconnected?: boolean;
  cwd?: string;
}

/** A device can resolve credentials without access to the Home's database.
 * Resolve context again after cache invalidation so a replaced key is never reused. */
export async function readHarnessAuthProbe(
  harness: HarnessId,
  options: AuthProbeOptions,
  getContext: () => Promise<ProviderRuntimeContext>,
): Promise<HarnessAuthProbe> {
  const context = await getContext();
  const key = JSON.stringify([harness, context.cwd, context.config?.command]);
  const home = homeState();
  const entry = home.entries.get(key) ?? { revision: 0 };
  home.entries.set(key, entry);
  const age = entry.current ? Date.now() - Date.parse(entry.current.checkedAt) : Infinity;
  const refresh = options.fresh === true || Boolean(options.recheckDisconnected
    && entry.current?.authState === 'disconnected' && age >= RETURN_COOLDOWN);
  // A recovery must observe credentials after the caller's action, even if
  // the older flight was itself a manual check. Routine reads still join it.
  const recentFlight = entry.flight && Date.now() - entry.flight.startedAt < RETURN_COOLDOWN;
  if (entry.flight && options.fresh !== true && (!refresh || recentFlight)) return entry.flight.promise;
  if (!refresh && entry.current && age < TTL) return entry.current;
  const revision = state().revision = Math.max(Date.now(), state().revision + 1);
  entry.revision = revision;
  const checkedAt = new Date().toISOString();
  const promise = (async () => {
    const provider = getProvider(HARNESS_REGISTRY[harness].agentexProviderId);
    const report = await provider.resolveAuth({ env: context.env, command: context.config?.command, fresh: true, includeVersion: false });
    let authState: AuthenticationState = report.authState ?? (report.options.some(o => o.present) ? 'connected' : 'unknown');
    let hasConfiguredUpstream = false;
    if (harness === 'opencode' && report.binary.installed && authState !== 'connected') {
      try {
        if (!provider.upstreamProviders) throw new Error('No upstream auth reader');
        const upstream = await provider.upstreamProviders.list(context);
        hasConfiguredUpstream = upstream.some(p => p.connected);
        authState = hasConfiguredUpstream ? 'connected' : 'disconnected';
      } catch { authState = 'unknown'; }
    }
    const keyOption = report.options.find(o => o.method === 'api_key' && o.present);
    const current: HarnessAuthProbe = {
      ...report, authState, checkedAt, revision,
      hasSubscription: report.options.some(o => o.method === 'subscription' && o.present),
      hasApiKey: Boolean(keyOption), hasBedrock: report.options.some(o => o.method === 'bedrock' && o.present),
      hasConfiguredUpstream,
      apiKeyVar: keyOption?.source.kind === 'env' ? keyOption.source.var : null,
      lastKnown: authState === 'unknown' ? entry.current?.lastKnown : { state: authState, checkedAt },
    };
    if (entry.revision !== revision || home.entries.get(key) !== entry) {
      const latest = home.entries.get(key);
      if (latest?.flight && latest.flight.revision !== revision) return latest.flight.promise;
      if (latest?.current) return latest.current;
      return readHarnessAuthProbe(harness, {}, getContext);
    }
    entry.current = current;
    if (authState === 'connected') rememberConnection(harness);
    return current;
  })().finally(() => { if (entry.flight?.revision === revision) entry.flight = undefined; });
  entry.flight = { revision, startedAt: Date.now(), promise };
  return promise;
}

export function clearHarnessAuthenticationCache(harness?: HarnessId) {
  for (const home of state().homes.values()) {
    for (const [key] of home.entries) if (!harness || key.startsWith(`["${harness}"`)) home.entries.delete(key);
  }
}

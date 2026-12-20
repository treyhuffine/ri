import fs from 'node:fs';
import path from 'node:path';
import { getProvider, type AuthReport } from '@agentex/agent';
import { getAppRoot, getConfigDir } from '@/lib/config/paths';
import { processState } from '@/lib/process-state';
import { listRunningSessions } from '@/lib/executor/status-snapshot';
import { harnessHasDependentWork } from '@/lib/db/queries';
import { HARNESS_REGISTRY, isKnownHarnessId, type HarnessId } from './registry';
import { runtimeContextForHarness } from './runtime';

export type AuthenticationState = 'connected' | 'disconnected' | 'unknown';
export interface HarnessAuthentication extends AuthReport {
  authState: AuthenticationState;
  checkedAt: string;
  revision: number;
  lastKnown?: { state: Exclude<AuthenticationState, 'unknown'>; checkedAt: string };
  needsSignIn: boolean;
  hasSubscription: boolean;
  hasApiKey: boolean;
  hasBedrock: boolean;
  hasConfiguredUpstream: boolean;
  apiKeyVar: string | null;
}
interface Entry {
  current?: HarnessAuthentication;
  flight?: { revision: number; startedAt: number; promise: Promise<HarnessAuthentication> };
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

function withEligibility(harness: HarnessId, report: HarnessAuthentication): HarnessAuthentication {
  return { ...report, needsSignIn: report.binary.installed && report.authState === 'disconnected'
    && (homeState().connected.has(harness) || harnessHasDependentWork(harness, listRunningSessions())) };
}

/** Shared across bundles and tabs. Fresh recovery supersedes an older ordinary poll. */
export async function readHarnessAuthentication(harness: HarnessId, options: { fresh?: boolean; recheckDisconnected?: boolean; cwd?: string } = {}): Promise<HarnessAuthentication> {
  const context = await runtimeContextForHarness(harness, { cwd: options.cwd ?? getAppRoot() });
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
  if (entry.flight && options.fresh !== true && (!refresh || recentFlight)) return withEligibility(harness, await entry.flight.promise);
  if (!refresh && entry.current && age < TTL) return withEligibility(harness, entry.current);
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
    const current: HarnessAuthentication = {
      ...report, authState, checkedAt, revision, needsSignIn: false,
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
      return readHarnessAuthentication(harness, { cwd: context.cwd });
    }
    entry.current = current;
    if (authState === 'connected') rememberConnection(harness);
    return current;
  })().finally(() => { if (entry.flight?.revision === revision) entry.flight = undefined; });
  entry.flight = { revision, startedAt: Date.now(), promise };
  return withEligibility(harness, await promise);
}

export function clearHarnessAuthenticationCache(harness?: HarnessId) {
  for (const home of state().homes.values()) {
    for (const [key] of home.entries) if (!harness || key.startsWith(`["${harness}"`)) home.entries.delete(key);
  }
}

import {
  getProvider,
  type CapabilityStatus,
  type ProviderCapabilities,
  type ProviderConfig,
  type ProviderRuntimeContext,
  type ProviderRuntimeReport,
} from '@agentex/agent';
import { getAppRoot } from '@/lib/config/paths';
import { readHarnessAuthProbe, type AuthProbeOptions } from './auth-probe';
import { HARNESS_REGISTRY, harnessCapabilityReason, type HarnessCapabilities, type HarnessId } from './registry';
import { openCursorApiKey } from './credentials';
import { registerHarnessRuntimeSecret } from './redaction';
import { processState } from '@/lib/process-state';

const CACHE_TTL_MS = 60_000;

export interface HarnessCapabilityView {
  supported: boolean;
  status: CapabilityStatus;
  reason?: string;
}

export interface HarnessRuntimeView {
  harness: HarnessId;
  binary: ProviderRuntimeReport['binary'];
  capabilities: Record<keyof HarnessCapabilities, HarnessCapabilityView>;
}

interface CachedRuntime {
  expiresAt: number;
  /** The resolution in flight or done, so concurrent callers share one probe. */
  value: Promise<HarnessRuntimeView>;
}

const cache = processState('harness.runtime', () => new Map<string, CachedRuntime>());

const CAPABILITY_KEYS: Partial<Record<keyof HarnessCapabilities, keyof ProviderCapabilities>> = {
  sessions: 'sessions',
  serviceTiers: 'serviceTiers',
  ultracode: 'ultracode',
  resume: 'resume',
  durableCatchUp: 'durableHistory',
  modelDiscovery: 'modelDiscovery',
  upstreamProviderDisconnect: 'upstreamProviderDisconnect',
  modelVariants: 'modelVariants',
  permissionRequests: 'permissionRequests',
  questionRequests: 'questionRequests',
  planMode: 'planMode',
  modes: 'modes',
  mcp: 'mcp',
  strictMcpIsolation: 'strictMcpIsolation',
  concurrentSend: 'concurrentSend',
  cancelQueuedMessage: 'cancelQueuedMessage',
  stopTask: 'stopTask',
  sessionModelChange: 'sessionModelChange',
  sessionVariantChange: 'sessionVariantChange',
  sessionEffortChange: 'sessionEffortChange',
  sessionModeChange: 'sessionModeChange',
};

function commandFor(harness: HarnessId): string | undefined {
  const value = process.env[HARNESS_REGISTRY[harness].commandEnv]?.trim();
  return value || undefined;
}

export async function runtimeContextForHarness(
  harness: HarnessId,
  options: { cwd?: string; refresh?: boolean; config?: ProviderConfig } = {},
): Promise<ProviderRuntimeContext> {
  const command = commandFor(harness);
  const env: Record<string, string> = {};
  if (harness === 'cursor') {
    const apiKey = await openCursorApiKey();
    if (apiKey) {
      registerHarnessRuntimeSecret(apiKey, 'cursor-api-key');
      env.CURSOR_API_KEY = apiKey;
    }
  }
  return {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...((command || options.config) ? { config: { ...options.config, ...(command ? { command } : {}) } } : {}),
    ...(options.refresh ? { refresh: true } : {}),
  };
}

export function resolveHarnessAuth(harness: HarnessId, options: AuthProbeOptions = {}) {
  return readHarnessAuthProbe(harness, options, () =>
    runtimeContextForHarness(harness, { cwd: options.cwd ?? getAppRoot() }));
}

function missingReport(reason: string): ProviderRuntimeReport {
  return {
    binary: { status: 'missing', command: null, version: null, protocolProfile: null, reason },
    capabilities: {},
  };
}

async function providerRuntimeReport(
  harness: HarnessId,
  ctx: ProviderRuntimeContext,
  options: { probeCapabilities?: boolean } = {},
): Promise<ProviderRuntimeReport> {
  const provider = getProvider(HARNESS_REGISTRY[harness].agentexProviderId);
  if (options.probeCapabilities !== false && provider.probeCapabilities && HARNESS_REGISTRY[harness].runtimeProbe) return provider.probeCapabilities(ctx);

  const auth = await provider.resolveAuth({
    env: ctx.env,
    command: ctx.config?.command,
    fresh: ctx.refresh,
  });
  if (!auth.binary.installed) return missingReport(auth.binary.error ?? `${HARNESS_REGISTRY[harness].name} is not installed`);
  return {
    binary: {
      status: 'supported',
      command: auth.binary.resolvedPath ?? ctx.config?.command ?? null,
      version: auth.binary.version ?? null,
      protocolProfile: null,
    },
    capabilities: {},
  };
}

export function intersectHarnessCapability(
  maximum: boolean,
  providerValue: boolean,
  runtime: ProviderRuntimeReport['capabilities'][keyof ProviderCapabilities] | undefined,
  binary: ProviderRuntimeReport['binary'],
  unsupportedReason = 'This harness does not support this capability',
): HarnessCapabilityView {
  if (!maximum || !providerValue) {
    return { supported: false, status: 'missing', reason: unsupportedReason };
  }
  if (binary.status !== 'supported') {
    return {
      supported: false,
      status: binary.status,
      ...((runtime?.reason ?? binary.reason) ? { reason: runtime?.reason ?? binary.reason } : {}),
    };
  }
  if (runtime) return runtime;
  return { supported: true, status: 'supported' };
}

/** Codex MCP configuration is qualified by Agent Ex on CLI 0.160.0 and newer. */
export function codexMcpCapability(version: string | null): HarnessCapabilityView {
  const parts = version?.match(/(?:^|\s|v)(\d+)\.(\d+)\.(\d+)/);
  if (!parts) return { supported: false, status: 'degraded', reason: 'Could not verify the Codex version required for MCP. Install Codex CLI 0.160.0 or newer.' };
  const [, major, minor] = parts;
  return Number(major) > 0 || Number(minor) >= 160
    ? { supported: true, status: 'supported' }
    : { supported: false, status: 'upgrade_required', reason: 'Codex MCP requires Codex CLI 0.160.0 or newer.' };
}

/**
 * Ultracode is a setting on Claude Code 2.1.284 and newer. Older ones ignore it
 * below Extra high. A version that can't be read is left to Agent Ex, which
 * checks again before it starts anything.
 */
export function claudeUltracodeCapability(version: string | null): HarnessCapabilityView {
  const parts = version?.match(/(?:^|\s|v)(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number);
  if (!parts) return { supported: true, status: 'supported' };
  const minimum = [2, 1, 284];
  const difference = parts.map((part, index) => part - minimum[index]!).find((delta) => delta !== 0) ?? 0;
  return difference >= 0
    ? { supported: true, status: 'supported' }
    : { supported: false, status: 'upgrade_required', reason: 'Ultracode needs Claude Code 2.1.284 or newer. Update Claude Code or turn Ultracode off.' };
}

export async function getHarnessRuntime(
  harness: HarnessId,
  options: { cwd?: string; refresh?: boolean } = {},
): Promise<HarnessRuntimeView> {
  const command = commandFor(harness) ?? '';
  const key = JSON.stringify([harness, options.cwd ?? '', command]);
  const cached = cache.get(key);
  if (!options.refresh && cached && cached.expiresAt > Date.now()) return cached.value;

  // In flight, the entry never expires. A probe can take seconds, and every
  // caller that arrives meanwhile waits on it instead of starting its own.
  // The TTL starts when it settles. A failure is dropped, so the next caller retries.
  const value = resolveHarnessRuntime(harness, options);
  const entry: CachedRuntime = { value, expiresAt: Number.POSITIVE_INFINITY };
  cache.set(key, entry);
  value.then(
    () => { entry.expiresAt = Date.now() + CACHE_TTL_MS; },
    () => { if (cache.get(key) === entry) cache.delete(key); },
  );
  return value;
}

async function resolveHarnessRuntime(
  harness: HarnessId,
  options: { cwd?: string; refresh?: boolean },
): Promise<HarnessRuntimeView> {
  const ctx = await runtimeContextForHarness(harness, options);
  return inspectHarnessRuntime(harness, ctx);
}

/** Inspect a supplied runtime context with the ordinary provider integration. */
export async function inspectHarnessRuntime(harness: HarnessId, ctx: ProviderRuntimeContext, options: { probeCapabilities?: boolean } = {}): Promise<HarnessRuntimeView> {
  const provider = getProvider(HARNESS_REGISTRY[harness].agentexProviderId);
  let report: ProviderRuntimeReport;
  try {
    report = await providerRuntimeReport(harness, ctx, options);
  } catch (error) {
    report = missingReport(error instanceof Error ? error.message : String(error));
  }

  const maximum = HARNESS_REGISTRY[harness].maximumCapabilities;
  const capabilities = {} as Record<keyof HarnessCapabilities, HarnessCapabilityView>;
  for (const key of Object.keys(maximum) as Array<keyof HarnessCapabilities>) {
    if (key === 'reasoningEffort') {
      // Agentex has no generic effort capability flag, so the registry
      // maximum is the declaration. A missing or outdated binary still turns
      // it off, and the runner only passes `config.effort` while it is on.
      const supported = maximum[key];
      capabilities[key] = intersectHarnessCapability(supported, supported, undefined, report.binary, harnessCapabilityReason(harness, key));
      continue;
    }
    if (key === 'upstreamProviderSetup') {
      const supported = maximum[key] && Boolean(provider.upstreamProviders);
      capabilities[key] = intersectHarnessCapability(supported, supported, undefined, report.binary, harnessCapabilityReason(harness, key));
      continue;
    }
    const providerKey = CAPABILITY_KEYS[key];
    const providerValue = providerKey ? provider.capabilities[providerKey] === true : maximum[key];
    capabilities[key] = intersectHarnessCapability(
      maximum[key],
      providerValue,
      harness === 'codex' && (key === 'mcp' || key === 'strictMcpIsolation')
        ? codexMcpCapability(report.binary.version)
        : harness === 'claude' && key === 'ultracode'
          ? claudeUltracodeCapability(report.binary.version)
          : providerKey ? report.capabilities[providerKey] : undefined,
      report.binary,
      harnessCapabilityReason(harness, key),
    );
  }

  return { harness, binary: report.binary, capabilities };
}

export function clearHarnessRuntimeCache(harness?: HarnessId): void {
  if (!harness) {
    cache.clear();
    return;
  }
  for (const key of cache.keys()) {
    if (key.startsWith(`[\"${harness}\"`)) cache.delete(key);
  }
}

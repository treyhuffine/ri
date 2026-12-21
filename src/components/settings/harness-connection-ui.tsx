'use client';
import { StatusBadge } from '@/components/system/status-badge';
import { Callout } from '@/components/system/callout';

import { Button } from '@/components/system/button';
import { useExecutionRuntimeScope } from '@/components/home/execution-runtime-context';

import { HarnessToolSetup } from '@/components/desktop/harness-tool-setup';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import { isDarkBrandMark } from '@/components/integrations/integration-logo';
import { findProvider, type ProviderId } from '@/lib/harness/options';
import { harnessDefinition } from '@/lib/harness/registry';
import {
  useHarnessConnection,
  useRecheckHarnessConnection,
  type HarnessConnection,
} from '@/hooks/use-harness-connection';
import { cn } from '@/lib/utils';
import { HARNESS_LOGOS, type HarnessLogo } from './harness-logo-data';

/**
 * Shared building blocks for surfacing agent-provider connection state — the
 * subscription/API-key/login detection the onboarding wizard pioneered.
 * Reused by the settings selector (ProviderModelSelector) and the composer's
 * provider switcher so there's exactly one connect/check UI.
 */

/** The brand mark a harness is drawn with everywhere, chosen in its registry entry. */
export function harnessLogo(id: ProviderId): HarnessLogo {
  return HARNESS_LOGOS[harnessDefinition(id).icon];
}

/** A harness's real logo, in the current text color so it takes its surroundings' tint. */
export function HarnessIcon({ id, size = 16, className }: { id: ProviderId; size?: number; className?: string }) {
  const logo = harnessLogo(id);
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="currentColor"
      role="img"
      aria-label={logo.title}
      className={cn('shrink-0', className)}
    >
      <path d={logo.path} fillRule={logo.evenOdd ? 'evenodd' : undefined} clipRule={logo.evenOdd ? 'evenodd' : undefined} />
    </svg>
  );
}

/**
 * The bare logo in its brand color, for a chosen model's engine shown inline
 * (the model picker, the reviewer line, the usage pill). Near-black marks take
 * the text color so they show in dark mode.
 */
export function HarnessMark({ id, size = 12 }: { id: ProviderId; size?: number }) {
  const { hex } = harnessLogo(id);
  return (
    <span className="flex shrink-0 text-foreground" style={isDarkBrandMark(hex) ? undefined : { color: `#${hex}` }}>
      <HarnessIcon id={id} size={size} />
    </span>
  );
}

/** The logo on a tile, in its brand color. Near-black marks take the text color so they show in dark mode. */
export function ProviderIcon({ id, size = 15 }: { id: ProviderId; size?: number }) {
  const { hex } = harnessLogo(id);
  const dark = isDarkBrandMark(hex);
  return (
    <span
      className={cn(
        'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md bg-muted/60 ring-1 ring-inset ring-border/50',
        dark && 'text-foreground',
      )}
      style={dark ? undefined : { color: `#${hex}` }}
    >
      <HarnessIcon id={id} size={size} />
    </span>
  );
}

export function ConnectionBadge({ harness, className }: { harness: ProviderId; className?: string }) {
  const { connection, isLoading } = useHarnessConnection(harness);
  if (isLoading) {
    return (
      <span className={cn('inline-flex items-center gap-1 text-[10.5px] text-muted-foreground/70', className)}>
        <Loader2 size={11} className="animate-spin" /> Checking…
      </span>
    );
  }
  const meta = badgeMeta(connection);
  return (
    <StatusBadge tone={meta.tone}
      className={cn("inline-flex items-center gap-1", className)}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', meta.dot)} />
      {meta.text}
    </StatusBadge>
  );
}

function badgeMeta(c: HarnessConnection): { text: string; tone: 'success' | 'warning' | 'neutral'; dot: string } {
  switch (c.status) {
    case 'unknown':
      return { text: 'Could not check', tone: 'neutral', dot: 'bg-muted-foreground/50' };
    case 'subscription':
      return { text: 'Subscription', tone: 'success', dot: 'bg-emerald-500' };
    case 'bedrock':
      return { text: 'Bedrock', tone: 'success', dot: 'bg-emerald-500' };
    case 'api_key':
      return { text: 'API key', tone: 'warning', dot: 'bg-amber-500' };
    case 'configured':
      return { text: 'Connected', tone: 'success', dot: 'bg-emerald-500' };
    case 'not_installed':
      return { text: 'Not installed', tone: 'neutral', dot: 'bg-muted-foreground/50' };
    default:
      return { text: 'Not connected', tone: 'neutral', dot: 'bg-muted-foreground/50' };
  }
}

/**
 * Setup affordance shown when a provider isn't connected (or is connected
 * only via a metered API key). Shows the login/install command and a "Check
 * again" button that force-refreshes the auth read. Renders nothing when the
 * provider is cleanly connected via subscription/bedrock (pass
 * `showSignedIn` to surface the signed-in line instead).
 */
export function ConnectionPanel({
  harness,
  showSignedIn = false,
}: {
  harness: ProviderId;
  showSignedIn?: boolean;
}) {
  const provider = findProvider(harness)!;
  const { canConfigureModels } = useExecutionRuntimeScope();
  const { connection, isLoading } = useHarnessConnection(harness, true, canConfigureModels);
  const recheck = useRecheckHarnessConnection();

  if (isLoading) return null;
  if (!canConfigureModels && connection.status === 'unknown') {
    return <p className="px-0.5 text-[11px] text-muted-foreground">Ri could not check the team server’s sign-in.</p>;
  }
  if (!canConfigureModels) return connection.connected
    ? <p className="px-0.5 text-[11px] text-muted-foreground">The team uses an account selected by its owner.</p>
    : <p className="px-0.5 text-[11px] text-muted-foreground">{connection.binaryError ?? 'The owner needs to install and sign in to this harness on the team server.'}</p>;

  if (connection.status === 'unknown') return <Callout padding="md" tone="neutral" className="space-y-2">
    <p>Ri could not confirm {provider.name}&apos;s sign-in. Check again to read its current state.</p>
    <Button variant="secondary" size="sm" disabled={recheck.isPending} onClick={() => recheck.mutate(harness)}>
      {recheck.isPending ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />} Check again
    </Button>
  </Callout>;

  if (connection.connected && !connection.metered) {
    if (showSignedIn && connection.email) {
      return (
        <p className="px-0.5 text-[11px] text-muted-foreground/80">
          Signed in as <span className="font-medium text-foreground/80">{connection.email}</span>
          {connection.subscriptionType ? `, ${connection.subscriptionType} plan` : ''}.
        </p>
      );
    }
    return null;
  }

  const notInstalled = connection.status === 'not_installed';
  const metered = connection.metered;
  // Empty for a harness where a bare environment variable is not a way in
  // (OpenCode, Antigravity). The live report still names one when it is.
  const apiKeyVar = connection.apiKeyVar ?? provider.apiKeyVar;

  return (
    <Callout padding="md" tone={(metered ? "warning" : "neutral")}
      className="space-y-2"
    >
      <div className="flex items-center gap-1.5 font-medium text-foreground">
        <AlertTriangle size={13} className="text-amber-500" />
        {notInstalled
          ? `${provider.name} isn't installed`
          : metered
            ? `${provider.name}: using a metered API key`
            : `No subscription detected for ${provider.name}`}
      </div>
      <p className="text-muted-foreground/85">
        {notInstalled ? (
          <>Install the CLI, then check again:</>
        ) : harness === 'opencode' ? (
          <>Connect at least one upstream provider below, then check again.</>
        ) : metered && !provider.apiKeyVar ? (
          // The variable only bills because the CLI's own settings opted into
          // it (Antigravity's `"modelProvider": "gemini"`), so signing in alone
          // would not change anything.
          <>
            {apiKeyVar} is set and {provider.name} is configured to use it, so turns bill the API
            directly. Change that in {provider.name}&apos;s own settings to use your subscription instead.
          </>
        ) : metered ? (
          <>
            {connection.apiKeyVar ? `${connection.apiKeyVar} is set` : `${provider.name} is using an API key`}, so turns bill the API directly. Run{' '}
            <span className="font-mono text-foreground/80">{provider.loginCmd}</span> to use your subscription
            instead.
          </>
        ) : apiKeyVar ? (
          <>
            Sign in to use your subscription, then check again. Or set{' '}
            <span className="font-mono text-foreground/80">{apiKeyVar}</span> to bill the API.
          </>
        ) : (
          <>Sign in to use your subscription, then check again.</>
        )}
      </p>
      <code className="block rounded bg-muted/70 px-2 py-1 font-mono text-[11px] text-foreground/90">
        {notInstalled ? provider.installHint : provider.loginCmd}
      </code>
      <HarnessToolSetup harness={harness} installed={!notInstalled} onComplete={() => recheck.mutate(harness)} />
      <Button
        type="button"
        onClick={() => recheck.mutate(harness)}
        disabled={recheck.isPending}
        variant="secondary"
        size="sm"
        className="inline-flex items-center gap-1.5"
      >
        {recheck.isPending ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
        Check again
      </Button>
    </Callout>
  );
}

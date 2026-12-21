'use client';

import { setHarnessAuthentication } from '@/hooks/use-harness-connection';
import { useQueryClient } from '@tanstack/react-query';
import { ChoiceRow } from '@/components/system/choice-row';
import { Card } from '@/components/system/card';

import { Checkbox } from '@/components/ui/checkbox';

import { HarnessToolSetup } from '@/components/desktop/harness-tool-setup';
import { CursorCredentialPanel } from '@/components/settings/cursor-credential-panel';
import { HarnessPermissionNotice } from '@/components/settings/harness-permission-notice';
import { HarnessPicker } from '@/components/settings/harness-picker';
import { OpenCodeProviderPanel } from '@/components/settings/opencode-provider-panel';
import { Button } from '@/components/system/button';
import { useHarnessModels } from '@/hooks/use-harness-models';
import { apiErrorText } from '@/lib/api/client';
import { canVerifyHarness, hasSetupMethod, needsApiKeyConsent } from '@/lib/harness/setup-auth';
import { defaultModelFor } from '@/lib/harness/options';
import { DEFAULT_HARNESS, HARNESS_IDS, KNOWN_HARNESS_IDS, harnessDefinition, type HarnessId } from '@/lib/harness/registry';
import type { HarnessAuthResponse } from '@/lib/server/operations/harness/auth';
import type { HarnessVerifyResponse } from '@/lib/server/operations/harness/verify';
import { trpcClient } from '@/lib/trpc/client';
import {
	AlertCircle,
	AlertTriangle,
	Check,
	Loader2,
	Package,
	RefreshCw,
} from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useRef } from 'react';

/**
 * Setting up the harness Ri thinks with: pick a coding CLI, check its
 * sign-in, agree to API billing when needed, run one real request to prove
 * it answers, and pick a default model. It was the
 * `/welcome` wizard's harness step. It now appears in the main chat's first
 * run, only when the background check (`use-harness-check.ts`) couldn't set
 * a harness up on its own (docs/main-chat-onboarding.md).
 */

/** Wire shape returned by /api/harness/auth. */
export type HarnessAuthReport = HarnessAuthResponse;

export interface HarnessVerifyState {
  phase: 'idle' | 'running' | 'ok' | 'failed' | 'skipped';
  result?: HarnessVerifyResponse;
  error?: string;
}

export interface HarnessAuthState {
  phase: 'idle' | 'checking' | 'ready' | 'error';
  report?: HarnessAuthReport;
  error?: string;
  /** The real round trip that follows the fast auth check. */
  verify: HarnessVerifyState;
  /** Covers the test request and subsequent API-key billing. */
  acceptsApiKeyBilling: boolean;
}

export interface HarnessSetupState {
  harness: HarnessId;
  /** Explicit default model id for the chosen harness. */
  model: string;
  harnessAuth: HarnessAuthState;
}

export type HarnessSetupUpdate = (
  patch: Partial<HarnessSetupState> | ((s: HarnessSetupState) => Partial<HarnessSetupState>),
) => void;

export function initialHarnessSetup(harness: HarnessId = DEFAULT_HARNESS): HarnessSetupState {
  return {
    harness,
    model: defaultModelFor(harness),
    harnessAuth: { phase: 'idle', acceptsApiKeyBilling: false, verify: { phase: 'idle' } },
  };
}

/** Saving requires a model, a successful test and consent for the current billing method. */
export function harnessSetupReady(state: HarnessSetupState): boolean {
  if (!state.harness || !state.model) return false;
  const a = state.harnessAuth;
  if (a.phase !== 'ready' || !a.report) return false;
  return a.verify.phase === 'ok' && canVerifyHarness(state.harness, a.report, a.acceptsApiKeyBilling);
}

/**
 * The onboarding card copy for each harness. Name, sign-in and install
 * commands and the icon come from the registry. `envHint` is the alternative
 * to signing in, or null where the harness has none worth suggesting.
 */
const HARNESS_COPY: Record<HarnessId, { hint: string; envHint: string | null }> = {
  claude: { hint: 'Claude models with your Anthropic account', envHint: 'ANTHROPIC_API_KEY' },
  codex: { hint: 'OpenAI models with your ChatGPT account', envHint: 'OPENAI_API_KEY' },
  cursor: { hint: 'Cursor models, including Grok when available', envHint: 'CURSOR_API_KEY' },
  opencode: { hint: 'Models from your OpenCode providers', envHint: 'Configure a provider below' },
  // Signing in through `agy` is the way in. An API key needs a settings
  // change in the CLI as well, so it is not offered as the easy alternative.
  antigravity: { hint: 'Gemini models with your Google account', envHint: null },
};

interface HarnessCard {
  id: HarnessId;
  name: string;
  hint: string;
  loginCmd: string;
  envHint: string | null;
  installHint: string;
}

const HARNESSES: HarnessCard[] = KNOWN_HARNESS_IDS.map((id) => {
  const definition = harnessDefinition(id);
  return {
    id,
    name: definition.name,
    ...HARNESS_COPY[id],
    loginCmd: definition.loginCommand ?? '',
    installHint: definition.installHint,
  };
});

const HARNESS_BY_ID = Object.fromEntries(HARNESSES.map((h) => [h.id, h])) as Record<HarnessId, HarnessCard>;

/** "Claude Code", "Codex", ... */
export function harnessName(id: HarnessId): string {
  return HARNESS_BY_ID[id]?.name ?? id;
}

export function HarnessSetup({
  state,
  update,
}: {
  state: HarnessSetupState;
  update: HarnessSetupUpdate;
}) {
  const queryClient = useQueryClient();
  const harness = HARNESS_BY_ID[state.harness];
  const request = useRef(0);
  const cancelCheck = useCallback(() => { request.current++; }, []);
  // The picker can open automatically. Wait for evidence and consent before
  // sending anything billable, and ignore late replies even after A -> B -> A.
  const verify = useCallback(async (target: HarnessId, generation: number, acceptsApiKeyBilling: boolean) => {
    update(s => ({ harnessAuth: { ...s.harnessAuth, verify: { phase: 'running' } } }));
    try {
      const result = await trpcClient.harness.verifyPost.mutate({ body: { harness: target, acceptsApiKeyBilling } });
      if (request.current !== generation) return;
      const report = result.authentication && setHarnessAuthentication(queryClient, target, result.authentication);
      const ok = result.ok && report && canVerifyHarness(target, report, acceptsApiKeyBilling);
      update(s => ({
        harnessAuth: {
          ...s.harnessAuth,
          report: report ?? s.harnessAuth.report,
          verify: { phase: ok ? 'ok' : 'failed', result, error: ok ? undefined : result.errorMessage ?? 'Check the sign-in again.' },
        },
      }));
    } catch (error) {
      if (request.current !== generation) return;
      update(s => ({ harnessAuth: { ...s.harnessAuth, verify: { phase: 'failed', error: apiErrorText(error) } } }));
    }
  }, [queryClient, update]);

  const runCheck = useCallback(async (target: HarnessId, options: { fresh?: boolean } = {}) => {
    const generation = ++request.current;
    update({ harnessAuth: { phase: 'checking', acceptsApiKeyBilling: false, verify: { phase: 'idle' } } });
    try {
      const data = await trpcClient.harness.authPost.mutate({ body: { harness: target, fresh: options.fresh === true } });
      if (request.current !== generation) return;
      const report = setHarnessAuthentication(queryClient, target, data);
      update({ harnessAuth: { phase: 'ready', report, acceptsApiKeyBilling: false, verify: { phase: 'idle' } } });
      if (canVerifyHarness(target, report, false)) await verify(target, generation, false);
    } catch (error) {
      if (request.current !== generation) return;
      update({ harnessAuth: { phase: 'error', error: apiErrorText(error), acceptsApiKeyBilling: false, verify: { phase: 'idle' } } });
    }
  }, [queryClient, update, verify]);

  // The parent supplies an inline updater. Recheck only on a harness change.
  const checkSelection = useEffectEvent((id: HarnessId) => { void runCheck(id); });
  useEffect(() => {
    checkSelection(state.harness);
    return cancelCheck;
  }, [state.harness, cancelCheck]);

  const selectHarness = (id: HarnessId) => {
    if (id === state.harness) return;
    // Pick an explicit model from the destination catalog. The prior pick
    // belongs to a different provider and must never cross the boundary.
    cancelCheck();
    update(initialHarnessSetup(id));
  };

  const acceptApiKey = (checked: boolean) => {
    update(s => ({ harnessAuth: { ...s.harnessAuth, acceptsApiKeyBilling: checked } }));
    if (checked && !['ok', 'running'].includes(state.harnessAuth.verify.phase)) {
      void verify(state.harness, request.current, true);
    }
  };

  return (
    <div className="@container space-y-4">
      <div className="space-y-2">
        <div className="text-xs text-muted-foreground">Harness</div>
        <HarnessPicker
          harnesses={HARNESS_IDS.map((id) => HARNESS_BY_ID[id])}
          value={state.harness}
          onChange={selectHarness}
        />
      </div>

      <HarnessPermissionNotice harness={state.harness} />

      <AuthStatus
        state={state}
        harness={harness}
        onRecheck={() => void runCheck(state.harness, { fresh: true })}
        onAccept={acceptApiKey}
      />

      {!state.harnessAuth.report?.hasSubscription && <HarnessToolSetup harness={state.harness}
        installed={state.harnessAuth.report?.binary.installed === true}
        onComplete={() => void runCheck(state.harness, { fresh: true })} />}
      {state.harness === 'cursor' && <CursorCredentialPanel />}
      {state.harness === 'opencode' && <OpenCodeProviderPanel />}

      {state.harnessAuth.report?.binary.installed && (
        <ModelChoice
          harness={state.harness}
          selected={state.model}
          onSelect={(id) => update({ model: id })}
        />
      )}
    </div>
  );
}

// ── Default-model picker ────────────────────────────────────────────────

function ModelChoice({
  harness,
  selected,
  onSelect,
}: {
  harness: HarnessId;
  selected: string;
  onSelect: (id: string) => void;
}) {
  const { models: options, isLoading } = useHarnessModels(harness, { catalog: true });
  useEffect(() => {
    if (!selected && options[0]) onSelect(options[0].id);
  }, [onSelect, options, selected]);
  return (
    <div className="space-y-2">
      <div className="text-xs text-muted-foreground">Default model</div>
      {isLoading && <div className="text-xs text-muted-foreground">Loading models…</div>}
      <div className="grid max-h-72 grid-cols-1 gap-2 overflow-y-auto @min-[400px]:grid-cols-2">
        {options.map((opt) => {
          const active = selected === opt.id;
          return (
            <ChoiceRow aria-pressed={active}
              key={opt.id}
              type="button"
              onClick={() => onSelect(opt.id)}
              className={`flex flex-col items-start gap-0.5 text-left ${""}`}
            >
              <span className="text-sm font-medium">{opt.label}</span>
              {opt.hint && <span className="text-xs text-muted-foreground">{opt.hint}</span>}
            </ChoiceRow>
          );
        })}
      </div>
      {!isLoading && options.length === 0 && (
        <p className="text-xs text-amber-500">Connect the provider, then recheck to load its models.</p>
      )}
      <p className="text-xs text-muted-foreground">Change this anytime in settings.</p>
    </div>
  );
}

// ── Auth status card ────────────────────────────────────────────────────

function AuthStatus({
  state,
  harness,
  onRecheck,
  onAccept,
}: {
  state: HarnessSetupState;
  harness: HarnessCard;
  onRecheck: () => void;
  onAccept: (checked: boolean) => void;
}) {
  const auth = state.harnessAuth;
  const busy = auth.phase === 'checking' || auth.verify.phase === 'running';

  return (
    <Card padding="lg" shadow >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium">Authentication</div>
          <div className="truncate text-xs text-muted-foreground">
            Confirms the CLI is installed, authenticated, and responds to a request.
          </div>
        </div>
        <Button
          type="button"
          onClick={onRecheck}
          disabled={busy}
          variant="secondary"
          size="md"
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
          {auth.phase === 'checking'
            ? 'Checking…'
            : auth.verify.phase === 'running'
              ? 'Verifying…'
              : 'Recheck'}
        </Button>
      </div>

      {auth.phase === 'checking' && (
        <p className="mt-3 text-sm text-muted-foreground">Inspecting your environment…</p>
      )}

      {auth.phase === 'error' && (
        <div className="mt-3 flex items-start gap-2 text-sm text-destructive">
          <AlertCircle className="mt-0.5 size-4" />
          <span>{auth.error ?? 'Check failed'}</span>
        </div>
      )}

      {auth.phase === 'ready' && auth.report && (
        <ReadyState report={auth.report} harness={harness} auth={auth} onAccept={onAccept} />
      )}
    </Card>
  );
}

function ReadyState({
  report,
  harness,
  auth,
  onAccept,
}: {
  report: HarnessAuthReport;
  harness: HarnessCard;
  auth: HarnessAuthState;
  onAccept: (checked: boolean) => void;
}) {
  // State: CLI binary not installed. Everything else is moot.
  if (!report.binary.installed) {
    return (
      <div className="mt-3 space-y-2 text-sm">
        <div className="flex items-start gap-2 text-destructive">
          <Package className="mt-0.5 size-4" />
          <span>{harness.name} CLI is not installed.</span>
        </div>
        {report.binary.error && (
          <div className="text-xs text-muted-foreground">{report.binary.error}</div>
        )}
        <div className="text-muted-foreground">
          Install:{' '}
          <code className="rounded bg-muted px-1 py-0.5 text-xs">{harness.installHint}</code>
        </div>
      </div>
    );
  }

  const { hasSubscription, hasApiKey, hasBedrock, apiKeyVar, identity } = report;

  if (report.authState === 'unknown') {
    return <p className="mt-3 text-sm text-muted-foreground">Ri could not confirm your sign-in. Select Recheck to try again.</p>;
  }
  if (report.authState === 'connected' && !hasSetupMethod(report)) {
    return <p className="mt-3 text-sm text-muted-foreground">You’re signed in, but Ri could not confirm how this account is billed. Select Recheck to try again.</p>;
  }
  const needsConsent = needsApiKeyConsent(harness.id, report);
  if (hasSubscription && !needsConsent) {
    return (
      <>
        <div className="mt-3 flex items-start gap-2 text-sm text-emerald-400">
          <Check className="mt-0.5 size-4" />
          <span>{subscriptionReadyLine(identity)}</span>
        </div>
        {hasApiKey && <SubPlusKeyNote apiKeyVar={apiKeyVar} />}
        <VerifyLine verify={auth.verify} harnessName={harness.name} />
      </>
    );
  }

  // State: Bedrock configured (no subscription). Bedrock is metered but
  // implicitly opted into via AWS — no acknowledgement needed.
  if (hasBedrock && !needsConsent) {
    return (
      <>
        <div className="mt-3 flex items-start gap-2 text-sm text-emerald-400">
          <Check className="mt-0.5 size-4" />
          <span>Using AWS Bedrock</span>
        </div>
        <VerifyLine verify={auth.verify} harnessName={harness.name} />
      </>
    );
  }

  // The key can take precedence even on a machine with a subscription.
  if (needsConsent) {
    return (
      <>
        <div className="mt-3 flex items-start gap-2 text-sm text-amber-400">
          <AlertTriangle className="mt-0.5 size-4" />
          <span>
            {harness.name} will use an API key{apiKeyVar ? ` (${apiKeyVar})` : ''}. The test request and later chats bill your API account.
          </span>
        </div>
        <VerifyLine verify={auth.verify} harnessName={harness.name} />
        <label className="mt-3 flex items-start gap-2 text-sm">
          <Checkbox
            disabled={auth.verify.phase === 'running'}
            checked={auth.acceptsApiKeyBilling}
            onCheckedChange={(checked) => onAccept((checked === true))}
            className="mt-0.5"
          />
          <span>Use API key billing and send a test request</span>
        </label>
      </>
    );
  }

  if (report.authState === 'connected') {
    return <VerifyLine verify={auth.verify} harnessName={harness.name} />;
  }

  return (
    <p className="mt-3 text-sm text-muted-foreground">
      {harness.id === 'opencode' ? 'Connect a provider below, then select Recheck.'
        : <>Sign in with <code className="font-mono">{harness.loginCmd}</code>{harness.envHint && <> or set <code className="font-mono">{harness.envHint}</code></>}, then select Recheck.</>}
    </p>
  );
}

function VerifyLine({
  verify,
  harnessName,
}: {
  verify: HarnessVerifyState;
  harnessName: string;
}) {
  if (verify.phase === 'idle' || verify.phase === 'skipped') return null;

  if (verify.phase === 'running') {
    return (
      <div className="mt-2 flex items-start gap-2 text-sm text-muted-foreground">
        <Loader2 className="mt-0.5 size-4 animate-spin" />
        <span>Verifying…</span>
      </div>
    );
  }

  if (verify.phase === 'ok') {
    return (
      <div className="mt-2 flex items-start gap-2 text-sm text-emerald-400">
        <Check className="mt-0.5 size-4" />
        <span>{harnessName} verified</span>
      </div>
    );
  }

  return (
    <div className="mt-2 flex items-start gap-2 text-sm text-destructive">
      <AlertCircle className="mt-0.5 size-4" />
      <span>Test request failed: {verify.error ?? 'unknown error'}</span>
    </div>
  );
}

function subscriptionReadyLine(identity: HarnessAuthReport['identity']): string {
  if (!identity?.email && !identity?.subscriptionType) return 'Subscription active, ready to go';
  const parts: string[] = [];
  if (identity?.email) parts.push(`Signed in as ${identity.email}`);
  if (identity?.subscriptionType) parts.push(`${identity.subscriptionType} plan`);
  return parts.join(', ');
}

// Codex prefers its active subscription when an environment key is also available.
function SubPlusKeyNote({ apiKeyVar }: { apiKeyVar: string | null }) {
  return (
    <div className="mt-2 text-xs text-muted-foreground">
      Your subscription will be used. {apiKeyVar} is also set but Codex prefers subscription when
      both are available.
    </div>
  );
}

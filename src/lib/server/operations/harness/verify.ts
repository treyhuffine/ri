import { readHarnessAuthentication, type HarnessAuthentication } from '@/lib/harness/authentication';
import { canVerifyHarness } from '@/lib/harness/setup-auth';
import { homeSettingsAdmission } from '@/lib/home/settings-authority';
import { getAppRoot } from '@/lib/config/paths';
import { ensureHarnessSettings } from '@/lib/db/queries';
import { getHarnessModelCatalog, migrateLegacyAntigravitySettings } from '@/lib/harness/model-discovery';
import { defaultEffortOptionsForModel } from '@/lib/harness/options';
import { ONE_SHOT_ARGS } from '@/lib/harness/one-shot-args';
import { runtimeContextForHarness } from '@/lib/harness/runtime';
import { harnessHasUltracode } from '@/lib/harness/ultracode';
import { reply, type OperationContext } from '@/lib/server/operation';
import { clearAuthCache, getProvider } from '@agentex/agent';
import { z as rpcZ } from 'zod/v4';

/** Generous: the first call on a busy computer can take most of a minute, and a slow yes isn't a no. */
const VERIFY_TIMEOUT_SEC = 60;

export interface HarnessVerifyResponse {
  authentication?: HarnessAuthentication;
  ok: boolean;
  status: string;
  durationMs: number;
  costUsd: number | null;
  billingType: 'api' | 'subscription' | 'metered_api' | null;
  model: string | null;
  summary: string | null;
  errorMessage: string | null;
}

export async function POST(rpcInput: rpcZ.infer<typeof POSTInput>, _request: OperationContext) {
  const homeDenied = homeSettingsAdmission(_request.headers, 'manageSignIns');
  if (homeDenied) return homeDenied;
  try {
    const { harness } = rpcInput.body;

    const provider = getProvider(harness);
    const cwd = getAppRoot();
    const catalog = await getHarnessModelCatalog(harness, { cwd, refresh: true });
    const settings = harness === 'antigravity'
      ? migrateLegacyAntigravitySettings(catalog)
      : ensureHarnessSettings(harness);
    const model = (settings.defaultModel && catalog.some((entry) => entry.id === settings.defaultModel)
      ? settings.defaultModel
      : null)
      ?? settings.enabledModels.find((id) => catalog.some((entry) => entry.id === id))
      ?? catalog[0]?.id;
    if (!model) {
      return reply({ error: 'Select at least one model before verifying this harness' }, { status: 409 });
    }
    const selectedModel = catalog.find((entry) => entry.id === model) ?? null;
    const usesDefaultTuning = model === settings.defaultModel;
    const effortSupported = defaultEffortOptionsForModel(harness, selectedModel).some((option) => option.id === settings.defaultEffort);
    const runtime = await runtimeContextForHarness(harness, { cwd, refresh: true });
    // Status may have changed while the model catalog was loading.
    const current = await readHarnessAuthentication(harness, { fresh: true });
    if (!canVerifyHarness(harness, current, rpcInput.body.acceptsApiKeyBilling === true)) {
      return reply({
        authentication: current, ok: false, status: 'skipped', durationMs: 0, costUsd: null,
        billingType: null, model, summary: null, errorMessage: 'Check the sign-in and billing choice before sending a test request.',
      } satisfies HarnessVerifyResponse);
    }
    const start = Date.now();
    const result = await provider.execute({
      prompt: "Respond with 'ok'.",
      model,
      cwd,
      env: runtime.env,
      config: {
        ...runtime.config,
        model,
        ...(usesDefaultTuning && settings.defaultVariant ? { modelVariant: settings.defaultVariant } : {}),
        ...(usesDefaultTuning && settings.defaultEffort && effortSupported ? { effort: settings.defaultEffort } : {}),
        // A one-word test never needs a workflow of subagents, whatever Claude's own settings say.
        ...(harnessHasUltracode(harness) ? { ultracode: false } : {}),
        ...(ONE_SHOT_ARGS[harness].length ? { extraArgs: [...ONE_SHOT_ARGS[harness]] } : {}),
        timeoutSec: VERIFY_TIMEOUT_SEC,
        maxTurns: 1,
      },
    });

    const ok = result.status === 'completed';

    // Invalidate the 60s auth cache after a successful round-trip so the
    // next /api/harness/auth call re-reads from source (e.g., user just
    // finished `claude login` and the verify confirmed it works).
    if (ok) clearAuthCache();
    const authentication = ok ? await readHarnessAuthentication(harness, { fresh: true }) : current;

    const payload: HarnessVerifyResponse = {
      authentication,
      ok,
      status: result.status,
      durationMs: Date.now() - start,
      costUsd: result.costUsd,
      billingType: result.billingType,
      model: result.model,
      summary: result.summary,
      errorMessage: result.errorMessage,
    };

    return reply(payload);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return reply({ error: message }, { status: 500 });
  }
}

export const POSTInput = rpcZ.object({ body: rpcZ.object({
  harness: rpcZ.enum(['cursor', 'antigravity', 'claude', 'codex', 'opencode']),
  acceptsApiKeyBilling: rpcZ.boolean().optional(),
}).strict() }).strict();

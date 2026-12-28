import { homeSettingsAdmission } from '@/lib/home/settings-authority';
import { DEFAULT_EFFORT_LEVELS } from '@/db/types';
import { getAppRoot } from '@/lib/config/paths';
import { setHomeDefaultSelection } from '@/lib/db/queries';
import { resolveHarnessSelection } from '@/lib/harness/model-discovery';
import { KNOWN_HARNESS_IDS } from '@/lib/harness/registry';
import { splitLegacyUltracode, ultracodeRefusal } from '@/lib/harness/ultracode';
import { reply, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';

/**
 * Set the global default model: the harness, model, variant, effort and
 * Ultracode new chats and executions start on (docs/default-selection.md).
 * The one way it changes from the app: Settings' "Default model", a
 * model menu's "Make default" and first-run setup all come here. A harness's
 * own default (`PUT /harness/models/enabled`) is a separate setting.
 *
 * The pick must be one the harness offers now. Nothing is repaired or
 * swapped: a model, variant or effort it can't run is refused, saying which.
 */
export async function PUT(rpcInput: rpcZ.infer<typeof PUTInput>, _request: OperationContext) {
  const homeDenied = homeSettingsAdmission(_request.headers, 'manageSignIns');
  if (homeDenied) return homeDenied;
  const { harness, model, variant = null, serviceTier = null } = rpcInput.body;
  const { effort = null, ultracode = false } = splitLegacyUltracode(harness, rpcInput.body);
  let selection;
  try {
    selection = await resolveHarnessSelection(harness, { model, variant, effort, serviceTier, ultracode }, { cwd: getAppRoot() });
  } catch (error) {
    return reply({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
  if (effort && selection.effort !== effort) {
    return reply({ error: `${model} doesn't offer ${effort} effort` }, { status: 400 });
  }
  if (ultracode && !selection.ultracode) {
    return reply({ error: ultracodeRefusal(harness, model) }, { status: 400 });
  }
  const saved = {
    harness: selection.providerId,
    model: selection.model,
    variant: selection.variant,
    effort: selection.effort,
    serviceTier: selection.serviceTier ?? null,
    ultracode: selection.ultracode,
  };
  setHomeDefaultSelection(saved);
  return reply(saved);
}

export const PUTInput = rpcZ.object({
  body: rpcZ.object({
    harness: rpcZ.enum(KNOWN_HARNESS_IDS),
    model: rpcZ.string().trim().min(1),
    variant: rpcZ.string().trim().min(1).nullable().optional(),
    effort: rpcZ.enum(DEFAULT_EFFORT_LEVELS).nullable().optional(),
    serviceTier: rpcZ.string().trim().min(1).nullable().optional(),
    ultracode: rpcZ.boolean().optional(),
  }).strict(),
}).strict();

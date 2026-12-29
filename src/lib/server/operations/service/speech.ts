import { legacySchema } from '@/lib/server/inputs';
import { boundedInput, reply, type OperationContext } from '@/lib/server/operation';
import { isOwnDevice } from '@/lib/service/own-device';
import { managedSpeech } from '@/lib/stt/managed/manager';
import { MAX_SPELLINGS } from '@/lib/stt/managed/spelling';
import { SPEECH_MODEL_IDS } from '@/lib/stt/managed/model';
import { DEFAULT_VOICE_MODEL } from '@/constants/voice-models';
import { z } from 'zod';
import { z as rpcZ } from 'zod/v4';
const command = z.discriminatedUnion('action', [
  // Without a model: install the one with the most languages, or remove them all.
  z.object({ action: z.enum(['install', 'uninstall']), model: z.enum(SPEECH_MODEL_IDS).optional() }).strict(),
  z.object({ action: z.enum(['cancel', 'remove-old']) }).strict(),
  z.object({
    action: z.literal('configure'), enabled: z.boolean().optional(), cloudFallback: z.boolean().optional(),
    spellings: z.array(z.object({ word: z.string().trim().min(1).max(50), heardAs: z.array(z.string().trim().min(1).max(50)).max(8).default([]) }).strict()).max(MAX_SPELLINGS).optional(),
  }).strict(),
]);
/** The models are pinned and checked, so the owner sets speech up from any device of theirs. */
export async function GET(rpcInput: rpcZ.infer<typeof GETInput>, request: OperationContext) {
  if (!isOwnDevice(request)) return reply({ error: 'Only the owner of this Ri can set up speech on its computer' }, { status: 403 });
  return reply(managedSpeech().status(), { headers: { 'Cache-Control': 'no-store' } });
}
export async function POST(rpcInput: rpcZ.infer<typeof POSTInput>, request: OperationContext) {
  if (!isOwnDevice(request)) return reply({ error: 'Only the owner of this Ri can set up speech on its computer' }, { status: 403 });
  try {
    const value = command.parse(boundedInput(rpcInput.body, 64 * 1024));
    const manager = managedSpeech();
    if (value.action === 'install') return reply(manager.install(value.model ?? DEFAULT_VOICE_MODEL));
    if (value.action === 'cancel') return reply(await manager.cancel());
    if (value.action === 'remove-old') return reply(await manager.removeOld());
    if (value.action === 'uninstall') return reply(await manager.uninstall(value.model));
    if (value.action === 'configure') {
      const { enabled, cloudFallback, spellings } = value;
      return reply(manager.configure({
        ...(enabled === undefined ? {} : { enabled }), ...(cloudFallback === undefined ? {} : { cloudFallback }), ...(spellings === undefined ? {} : { spellings }),
      }));
    }
    return reply({ error: 'Unknown local speech action' }, { status: 400 });
  } catch (error) { return reply({ error: error instanceof Error ? error.message : 'Local speech could not be changed' }, { status: 400 }); }
}

export const GETInput = rpcZ.object({}).strict().default({});
export const POSTInput = rpcZ.object({ body: legacySchema(command) }).strict();

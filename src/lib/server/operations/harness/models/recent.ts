import { z } from 'zod/v4';
import { listRecentModels } from '@/lib/db/queries';
import { homeSettingsAdmission } from '@/lib/home/settings-authority';
import { reply, type OperationContext } from '@/lib/server/operation';

export const GETInput = z.object({}).strict();

/** Models this Home used lately, on every provider, for the model picker. */
export async function GET(_input: z.infer<typeof GETInput>, request: OperationContext) {
  const denied = homeSettingsAdmission(request.headers, 'read');
  if (denied) return denied;
  return reply({ models: listRecentModels() });
}

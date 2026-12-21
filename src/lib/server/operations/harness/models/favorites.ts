import { globalSessionChannel, publish } from '@/lib/realtime/bus';
import { z } from 'zod/v4';
import { getModelFavorites, setModelFavorite } from '@/lib/db/queries';
import { KNOWN_HARNESS_IDS } from '@/lib/harness/registry';
import { homeSettingsAdmission } from '@/lib/home/settings-authority';
import { isTeamAuthority } from '@/lib/home/authority';
import { getRequestKey } from '@/lib/auth/request-key';
import { requireTeamCapability } from '@/lib/team/capability-authority';
import { requestHasSessionAuthority } from '@/lib/actions/mcp-caller';
import { reply, type OperationContext } from '@/lib/server/operation';

function viewer(request: OperationContext) {
  return isTeamAuthority() ? requireTeamCapability(getRequestKey(request.headers), 'read').id : undefined;
}
export const GETInput = z.object({}).strict();
export const PUTInput = z.object({ body: z.object({
  harness: z.enum(KNOWN_HARNESS_IDS), modelId: z.string().trim().min(1).max(512), favorite: z.boolean(),
}).strict() }).strict();

export async function GET(_input: z.infer<typeof GETInput>, request: OperationContext) {
  const denied = homeSettingsAdmission(request.headers, 'read');
  if (denied) return denied;
  return reply({ favorites: getModelFavorites(viewer(request)) });
}
export async function PUT(input: z.infer<typeof PUTInput>, request: OperationContext) {
  const denied = homeSettingsAdmission(request.headers, 'read');
  if (denied) return denied;
  if (requestHasSessionAuthority(request.headers)) return reply({ error: 'Only a signed-in person can change model favorites.' }, { status: 403 });
  const favorites = setModelFavorite(input.body, viewer(request));
  publish(globalSessionChannel, { kind: 'model_favorites_updated' });
  return reply({ favorites });
}

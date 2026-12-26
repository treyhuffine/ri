/**
 * Persistent is one chat's choice (docs/persistent-mode.md): the requests that
 * start or change a chat take it, and the ones that save a default, a schedule
 * or a check-in refuse it. The types hold the same line in the code. This
 * holds it at the edge, where a request is only JSON.
 */
import { describe, expect, it } from 'vitest';
import { PATCHInput as patchChat } from '@/lib/server/operations/sessions/[id]';
import { POSTInput as newChatBeside } from '@/lib/server/operations/sessions/[id]/new-chat';
import { POSTInput as startChat } from '@/lib/server/operations/workspaces/[id]/sessions';
import { PUTInput as saveDefault } from '@/lib/server/operations/harness/default';
import { PUTInput as saveHeartbeat } from '@/lib/server/operations/heartbeat';
import { PATCHInput as patchTrigger } from '@/lib/server/operations/triggers/[id]';
import { actions } from '@/lib/actions/registry';
import { providerModelOption } from './model-discovery';

const params = { id: 'x' };
const takes = (schema: { safeParse: (value: unknown) => { success: boolean } }, body: (effort: string) => unknown) =>
  ({ persistent: schema.safeParse(body('persistent')).success, high: schema.safeParse(body('high')).success });

describe('who may ask for Persistent', () => {
  it('is a chat', () => {
    const yes = { persistent: true, high: true };
    expect(takes(patchChat, (effort) => ({ params, body: { effort } }))).toEqual(yes);
    expect(takes(newChatBeside, (effort) => ({ params, body: { effort } }))).toEqual(yes);
    expect(takes(startChat, (effort) => ({ params, body: { effort } }))).toEqual(yes);
  });

  it('is never a default, a schedule or a check-in', () => {
    const no = { persistent: false, high: true };
    expect(takes(saveDefault, (effort) => ({ body: { harness: 'codex', model: 'gpt-6.3-astra', effort } }))).toEqual(no);
    expect(takes(saveHeartbeat, (effort) => ({ body: { effort } }))).toEqual(no);
    expect(takes(patchTrigger, (effort) => ({ params, body: { effort } }))).toEqual(no);
  });

  it('is never an agent starting work for another', () => {
    for (const action of actions) {
      const effort = action.params?.effort;
      if (effort) expect({ action: action.name, takes: effort.safeParse('persistent').success }).toEqual({ action: action.name, takes: false });
    }
  });
});

describe('a model that has it', () => {
  it('lists it, and never starts on it even if the provider says to', () => {
    const model = providerModelOption('codex', { id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', supportedEfforts: ['medium', 'high', 'persistent'], defaultEffort: 'persistent' });
    expect(model.supportedEfforts).toEqual(['medium', 'high', 'persistent']);
    expect(model.defaultEffort).toBeUndefined();
  });
});

import { beforeAll, expect, it } from 'vitest';
import { harnessHasDependentWork } from './harness-auth';
let q: typeof import('./queries');
beforeAll(async () => { q = await import('./queries'); });

it('requires a sign-in for the chosen default rather than every installed harness', () => {
  q.updateUserState({ defaultHarness: 'codex' });
  expect(harnessHasDependentWork('codex', [])).toBe(true);
  expect(harnessHasDependentWork('claude', [])).toBe(false);
});
it('counts enabled scheduled work and ignores disabled schedules', () => {
  const trigger=q.createTrigger({name:'Auth test schedule',harness:'claude',targetKind:'coordinator',prompt:'test',kind:'every',intervalSeconds:600,enabled:true});
  expect(harnessHasDependentWork('claude', [])).toBe(true);
  q.updateTrigger(trigger.id,{enabled:false});
  expect(harnessHasDependentWork('claude', [])).toBe(false);
});
it('counts a running chat by primary key, without treating every old open chat as active work', () => {
  const session=q.createChatSession({harness:'cursor',type:'content',model:'test-model'});
  expect(harnessHasDependentWork('cursor', [])).toBe(false);
  expect(harnessHasDependentWork('cursor', [session.id])).toBe(true);
});

it('follows a scheduled chat through a harness switch and stops counting it when archived', () => {
  q.updateUserState({ defaultHarness: 'codex' });
  const chat = q.createChatSession({ harness: 'claude', type: 'content', model: 'test-model' });
  const trigger = q.createTrigger({
    name: 'Scheduled chat', harness: 'claude', targetKind: 'session', targetSessionId: chat.id,
    prompt: 'test', kind: 'every', intervalSeconds: 600, enabled: true,
  });
  q.updateChatSession(chat.id, { harness: 'cursor' });
  expect(harnessHasDependentWork('claude', [])).toBe(false);
  expect(harnessHasDependentWork('cursor', [])).toBe(true);
  q.updateTrigger(trigger.id, { enabled: false });
  expect(harnessHasDependentWork('cursor', [])).toBe(false);
  q.updateTrigger(trigger.id, { enabled: true });
  q.archiveChatSession(chat.id);
  expect(harnessHasDependentWork('cursor', [])).toBe(false);
});

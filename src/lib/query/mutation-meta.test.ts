import { expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { carryInput, countUnsavedMutations } from './mutation-meta';

it('counts only requests carrying typed input, never work the home finishes on its own', async () => {
  const client = new QueryClient();
  let finishJob!: () => void; let finishSend!: () => void;
  const job = client.getMutationCache().build(client, {
    mutationFn: () => new Promise<void>(resolve => { finishJob = resolve; }),
  });
  const send = client.getMutationCache().build(client, {
    mutationFn: () => new Promise<void>(resolve => { finishSend = resolve; }),
    meta: { carriesInput: true },
  });
  const jobDone = job.execute(undefined);
  expect(client.isMutating()).toBe(1);
  expect(countUnsavedMutations(client)).toBe(0);
  const sendDone = send.execute(undefined);
  expect(countUnsavedMutations(client)).toBe(1);
  await new Promise(resolve => setTimeout(resolve, 0));
  finishSend(); await sendDone;
  expect(countUnsavedMutations(client)).toBe(0);
  finishJob(); await jobDone;
  expect(client.isMutating()).toBe(0);
});

it('holds a reload for something typed that no component is sending, until it went or failed', async () => {
  const client = new QueryClient();
  let answer!: { resolve(value: string): void; reject(error: Error): void };
  const send = () => new Promise<string>((resolve, reject) => { answer = { resolve, reject }; });
  const went = carryInput(client, send);
  expect(countUnsavedMutations(client)).toBe(1);
  await new Promise(resolve => setTimeout(resolve, 0));
  answer.resolve('saved');
  expect(await went).toBe('saved');
  expect(countUnsavedMutations(client)).toBe(0);

  const failed = carryInput(client, send);
  await new Promise(resolve => setTimeout(resolve, 0));
  answer.reject(new Error('offline'));
  await expect(failed).rejects.toThrow('offline');
  expect(countUnsavedMutations(client)).toBe(0);
});

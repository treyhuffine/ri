import { expect, it } from 'vitest';
import { closeDialogDetail, closeHandshake, closeHold, closeHoldLog } from './close-guard';
import { UNLOAD_BLOCKER_MESSAGES } from '../src/lib/client/unload-blockers';

it('lets a page close only on ok, and takes only a known name from its answer', () => {
  expect(closeHold({ ok: true })).toBeNull();
  // A page names a blocker even if it also says ok, so ok alone decides.
  expect(closeHold({ ok: true, waitingFor: 'request' })).toBeNull();
  expect(closeHold({ ok: false, waitingFor: 'request' })).toBe('request');
  expect(closeHold({ ok: false, waitingFor: 'capture' })).toBe('capture');
  // A page from before pages named it, or one that names something else.
  expect(closeHold({ ok: false })).toBe('unsaved');
  expect(closeHold({ ok: false, waitingFor: '<b>Click here</b>' })).toBe('unsaved');
  expect(closeHold({ ok: 'true' })).toBe('unsaved');
});

it('leads the dialog with what the page named, and logs why it asked', () => {
  expect(closeDialogDetail('request')).toMatch(new RegExp(`^${UNLOAD_BLOCKER_MESSAGES.request} Keep Ri open`));
  expect(closeDialogDetail('no-answer')).toMatch(/^Keep Ri open/);
  expect(closeDialogDetail('unsaved')).toBe(closeDialogDetail('no-answer'));
  expect(closeHoldLog('no-answer')).toBe('Asked before closing (no-answer). The page did not answer within 15 seconds.');
  expect(closeHoldLog('unsaved')).toBe('Asked before closing (unsaved). The page has unsaved work.');
  expect(closeHoldLog('input')).toBe(`Asked before closing (input). ${UNLOAD_BLOCKER_MESSAGES.input}`);
  for (const hold of ['request', 'no-answer', 'unsaved'] as const) {
    expect(closeDialogDetail(hold)).not.toMatch(/[—–;]/);
    expect(closeHoldLog(hold)).not.toMatch(/[—–;]/);
  }
});

it('says what staying keeps open, the window or all of Ri', () => {
  expect(closeDialogDetail('unsaved', 'this window')).toMatch(/^Keep this window open to finish/);
  expect(closeDialogDetail('request', 'this window')).toMatch(/Keep this window open to finish/);
});

/** A window's page: what it was asked, and what happens when it goes. */
function page(id: number) {
  const gone = new Set<() => void>();
  const asked: string[] = [];
  return {
    asked, listeners: gone,
    contents: {
      id, isDestroyed: () => false, send: (_channel: string, nonce: string) => { asked.push(nonce); },
      once: (_event: string, listener: () => void) => { gone.add(listener); },
      removeListener: (_event: string, listener: () => void) => { gone.delete(listener); },
    } as never,
    destroy: () => { for (const listener of [...gone]) listener(); },
  };
}

it('hears back from each window about itself only', async () => {
  let nonce = 0;
  const closing = closeHandshake(() => `n${++nonce}`);
  const [one, two] = [page(1), page(2)];
  const answers = [closing.ask(one.contents), closing.ask(two.contents)];
  // Another window's answer, a made-up one and one that isn't an answer change nothing.
  closing.answered(2, { nonce: one.asked[0], ok: true });
  closing.answered(1, { nonce: 'guess', ok: true });
  closing.answered(3, { nonce: one.asked[0], ok: true });
  closing.answered(1, null);
  closing.answered(1, { nonce: one.asked[0], ok: false, waitingFor: 'request' });
  closing.answered(2, { nonce: two.asked[0], ok: true });
  await expect(Promise.all(answers)).resolves.toEqual(['request', null]);
  expect(one.listeners.size + two.listeners.size).toBe(0);
});

it('asks a window once for its close button and a Quit at the same time, and again the next time', async () => {
  let nonce = 0;
  const closing = closeHandshake(() => `n${++nonce}`);
  const only = page(1);
  const both = [closing.ask(only.contents), closing.ask(only.contents)];
  expect(only.asked).toEqual(['n1']);
  closing.answered(1, { nonce: 'n1', ok: true });
  await expect(Promise.all(both)).resolves.toEqual([null, null]);
  void closing.ask(only.contents);
  expect(only.asked).toEqual(['n1', 'n2']);
});

it('stops waiting for a window that is gone, and says when one never answers', async () => {
  const closing = closeHandshake(() => 'n', 20);
  const gone = page(1);
  const answer = closing.ask(gone.contents);
  gone.destroy();
  await expect(answer).resolves.toBeNull();
  await expect(closing.ask(page(2).contents)).resolves.toBe('no-answer');
});

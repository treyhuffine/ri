/** Before Ri closes or replaces its page, the page saves what it can and answers
 * whether anything would still be lost (src/components/desktop/desktop-chrome.tsx).
 * When something would be, Ri asks the person first. These name why. */
import { isUnloadBlocker, UNLOAD_BLOCKER_MESSAGES, type UnloadBlocker } from '../src/lib/client/unload-blockers';

/** How long a page has to answer before Ri asks anyway. */
export const CLOSE_ANSWER_MS = 15_000;

/**
 * Whether a page has something unsaved, asked the way a browser asks as it
 * closes one, without closing it. Like Chrome, only a page they've used counts.
 */
export const HOLDS_CHANGES = `(() => {
  if (!navigator.userActivation?.hasBeenActive) return false;
  const event = document.createEvent('BeforeUnloadEvent');
  event.initEvent('beforeunload', false, true);
  dispatchEvent(event);
  return event.defaultPrevented || !!event.returnValue;
})()`;

/** What the page named, `unsaved` from a page that only says no (one from
 * before pages named it), or `no-answer` when none came in time. */
export type CloseHold = UnloadBlocker | 'unsaved' | 'no-answer';

/** A page's answer. Null lets it close. Only a known name is taken from it. */
export function closeHold(reply: { ok?: unknown; waitingFor?: unknown }): CloseHold | null {
  if (reply.ok === true) return null;
  return isUnloadBlocker(reply.waitingFor) ? reply.waitingFor : 'unsaved';
}

const general = (kept: string) => `Keep ${kept} open to finish your recording or upload and retry pending saves. Saved document, chat and capture drafts can be recovered. Content that could not be saved on this device may be lost if you continue.`;

/** The dialog's detail, led by what the page said is still unsaved. `kept` is what staying keeps open. */
export function closeDialogDetail(hold: CloseHold, kept = 'Ri'): string {
  return isUnloadBlocker(hold) ? `${UNLOAD_BLOCKER_MESSAGES[hold]} ${general(kept)}` : general(kept);
}

/** One line for the app's log, so a run stopped at this dialog says why. */
export function closeHoldLog(hold: CloseHold): string {
  const why = hold === 'no-answer' ? `The page did not answer within ${CLOSE_ANSWER_MS / 1000} seconds.`
    : hold === 'unsaved' ? 'The page has unsaved work.'
    : UNLOAD_BLOCKER_MESSAGES[hold];
  return `Asked before closing (${hold}). ${why}`;
}

/** A window's page, as much of it as asking needs. */
type AskedPage = Pick<Electron.WebContents, 'id' | 'send' | 'isDestroyed' | 'once' | 'removeListener'>;

/** Asking a window's page to save, and hearing back from that page only. Asked
 * twice at once (its close button, then Quit), it answers once for both. */
export function closeHandshake(newNonce: () => string, limitMs = CLOSE_ANSWER_MS) {
  const waiting = new Map<number, { nonce: string; settle(hold: CloseHold | null): void; answer: Promise<CloseHold | null> }>();
  return {
    /** Null once nothing would be lost, or what would be. */
    ask(page: AskedPage): Promise<CloseHold | null> {
      const asked = waiting.get(page.id);
      if (asked) return asked.answer;
      const nonce = newNonce();
      let settle!: (hold: CloseHold | null) => void;
      const answer = new Promise<CloseHold | null>(resolve => {
        // A page that's gone has nothing left to lose.
        const gone = () => settle(null);
        const timer = setTimeout(() => settle('no-answer'), limitMs);
        settle = hold => {
          if (waiting.get(page.id)?.nonce !== nonce) return;
          waiting.delete(page.id);
          clearTimeout(timer);
          if (!page.isDestroyed()) page.removeListener('destroyed', gone);
          resolve(hold);
        };
        page.once('destroyed', gone);
      });
      waiting.set(page.id, { nonce, settle, answer });
      page.send('desktop:prepare-close', nonce);
      return answer;
    },
    answered(pageId: number, message: unknown) {
      if (!message || typeof message !== 'object') return;
      const reply = message as { nonce?: unknown; ok?: unknown; waitingFor?: unknown };
      const asked = waiting.get(pageId);
      if (asked && reply.nonce === asked.nonce) asked.settle(closeHold(reply));
    },
  };
}

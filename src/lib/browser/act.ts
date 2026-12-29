/**
 * Act on the current page. One interaction per call (or a batch), flat `kind`
 * discriminator.
 *
 * Targeting: `ref` is an aria-ref id from a snapshot read (`e12`), resolved
 * statelessly against the live DOM. A `mark` id from a screenshot read (`m3`)
 * is resolved through the chat's stored set-of-marks to a viewport click.
 *
 * Acts behave like a person at the keyboard. `type` sends real key events per
 * character by default, so autocompletes, rich editors and contenteditables
 * react as they do for a human (a `fill` only sets the value and fires one
 * input event, which most suggestion widgets never see). After the act the page
 * gets to settle (settle.ts), so suggestions that load after a debounce are in
 * the result.
 *
 * Every act reports the resulting page state, downloads, dialogs, new tabs, and
 * a blocked signal, so the agent always sees the consequence of what it did.
 * The page state leads with what appeared since the agent's last look, and on a
 * big page it is only the changes (snapshot.ts).
 */

import type { Locator, Page } from 'playwright-core';
import { attachmentPath } from '@/lib/attachments/save';
import type { Attachment } from '@/db/types';
import { ActionError } from '@/lib/actions/types';
import { untilOver, untilTaken, type AgentTurn } from './control';
import { detectBlocked, settleInterstitial, type BlockedSignal, type Mark } from './read';
import {
  drainNewDownloads,
  settleDownloads,
  goOnIn,
  pageAfter,
  pageNow,
  baselineFor,
  rememberBaseline,
  inStep,
  isWatched,
  pointAt,
  openPages,
  settledPages,
  type BrowserSession,
  type ChatWork,
  type DialogRecord,
} from './runtime';
import { baselineOf, buildPageView, captureSnapshot, type PageState } from './snapshot';
import {
  ActivityTracker,
  armMutationClock,
  settlePage,
  SETTLE_DEFAULT,
  SETTLE_STEP,
  SETTLE_TYPING,
  type SettleTiming,
} from './settle';
import { looksOf, setLooks, type PageAppearance, type PageDevice } from './looks';
import { EvaluateGuard, finishValue, originOf, runScript, type EvalRequests } from './evaluate';

export type ActKind =
  | 'click'
  | 'type'
  | 'press'
  | 'hover'
  | 'select'
  | 'scroll'
  | 'wait'
  | 'upload'
  | 'evaluate'
  | 'emulate'
  | 'back'
  | 'forward'
  | 'reload';

export type WaitFor = 'load' | 'domcontentloaded' | 'networkidle';

/** How `type` enters text: real key events, or setting the value at once. */
export type Typing = 'keys' | 'fill';

export interface ActInput {
  kind: ActKind;
  /** aria-ref (e12) or set-of-marks id (m3). */
  ref?: string;
  /** text for `type`. */
  text?: string;
  /** press Enter after typing. */
  submit?: boolean;
  /** For `type`: `keys` (default up to 1,000 chars) or `fill` (default above). */
  typing?: Typing;
  /** key for `press` (e.g. Enter, Control+A). */
  key?: string;
  /** option values for `select`. */
  values?: string[];
  /** Ri attachment fileName for `upload`. */
  attachmentFile?: string;
  /** milliseconds for `wait`/scroll delta, or timeout for a selector/state wait. */
  ms?: number;
  /** CSS selector for `wait` (wait until it appears). */
  selector?: string;
  /** load state for `wait`. */
  waitFor?: WaitFor;
  /** JS for `evaluate`, run in the main frame. `{{cookie:<name>}}` in a request it sends is filled server-side. */
  fn?: string;
  /** For `emulate`: show the page as this does. What isn't given stays as it was. */
  device?: PageDevice;
  appearance?: PageAppearance;
  /** Accept (vs dismiss) a JS dialog this action triggers. */
  acceptDialog?: boolean;
  /** Text to answer a prompt dialog with, when accepting. */
  dialogText?: string;
}

/** What the audit trail records about one evaluate. */
export interface EvaluateRecord {
  fn: string;
  /** The tab's origin when the script started. */
  origin: string | null;
  resultChars?: number;
  requests?: EvalRequests;
  error?: string;
}

export interface ActOptions {
  /** Names spill files (the profile). */
  session?: string;
  /** The agent's turn at the page. It ends early when the person takes over. */
  turn?: AgentTurn;
  /** Called once per evaluate, success or failure, for the audit trail. */
  onEvaluate?: (record: EvaluateRecord) => void;
}

export interface ActResult {
  ok: true;
  kind: ActKind;
  navigated: boolean;
  pageState: PageState;
  downloads: Attachment[];
  /** A JS dialog the action triggered (already handled per acceptDialog). */
  dialog?: DialogRecord;
  /** A tab the action opened. The active tab auto-switches to it. */
  newTab?: { index: number; url: string; title: string };
  /** A login or challenge wall detected on the resulting page. */
  blocked?: BlockedSignal;
  /** What the page is shown as, once it was asked for. */
  emulating?: ReturnType<typeof looksOf>;
  /** Set when the tab closed under what was done there, and the page is the one it came from. */
  closed?: string;
  /** Return value of an `evaluate` action. A truncated JSON preview when large. */
  evalResult?: unknown;
  /** The tab's origin the script ran on. */
  evalOrigin?: string | null;
  /** Cookie placeholders filled or not, and requests refused, for an `evaluate`. */
  evalRequests?: EvalRequests;
  /** Set when the eval value was too large and spilled to evalSpillPath. */
  evalTruncated?: boolean;
  evalSpillPath?: string;
}

/** Longer text is filled at once: typing it key by key would take too long. */
export const FILL_OVER_CHARS = 1_000;

/** Per-key delay: human-paced for short text (what autocompletes expect), quick for longer. */
export function keyDelay(length: number): number {
  if (length <= 50) return 30;
  if (length <= 300) return 8;
  return 0;
}

/** The typing a `type` uses when the caller didn't choose. */
export function resolveTyping(text: string, typing?: Typing): Typing {
  return typing ?? (text.length > FILL_OVER_CHARS ? 'fill' : 'keys');
}

/** Longer than any page needs to settle, and short enough that taking over never drags. */
const acting = (turn: AgentTurn | undefined) => ({ timeout: 10_000, signal: turn?.over });

/** By the time a page answers, the person may have it. */
function stopIfOver(turn: AgentTurn | undefined): void {
  if (turn?.over.aborted) throw turn.stopped();
}

function isMark(ref: string): boolean {
  return /^m\d+$/.test(ref);
}

function requireRef(input: ActInput): string {
  if (!input.ref) {
    throw new ActionError('invalid_params', `The '${input.kind}' action needs a ref from a prior read.`);
  }
  return input.ref;
}

/** Resolve an aria-ref to a Playwright locator. */
function locatorForRef(page: Page, ref: string): Locator {
  return page.locator(`aria-ref=${ref}`);
}

const saysClosed = (err: unknown) => err instanceof Error && /has been closed/i.test(err.message);

/** Approving a sign-in can close its window under the click. That's the click having worked, and what it led to is seen next. */
async function untilItCloses(page: Page, action: Promise<void>): Promise<void> {
  try { await action; }
  catch (err) {
    if (err instanceof ActionError || !saysClosed(err)) throw err;
    // It can say so a moment before the tab is gone.
    if (!page.isClosed()) await page.waitForEvent('close', { timeout: 1_000 }).catch(() => {});
    if (!page.isClosed()) throw err;
  }
}

/** Run a locator action, mapping "element not found / detached" to a stale-ref hint. */
async function withStaleRefGuard<T>(ref: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ActionError || saysClosed(err)) throw err;
    const message = err instanceof Error ? err.message : String(err);
    if (/aria-ref|not found|no element|detached|resolve|Timeout/i.test(message)) {
      throw new ActionError(
        'invalid_params',
        `Ref ${ref} did not resolve. The page likely changed. Re-read to get fresh refs.`,
      );
    }
    throw err;
  }
}

/**
 * Type into an element. `type` replaces the field's text either way. With
 * keys, the field is cleared first (when it is a field), then each character
 * goes in as keydown, keypress/input, keyup, the way a person types.
 */
async function typeInto(loc: Locator, text: string, typing: Typing | undefined, turn: AgentTurn | undefined): Promise<void> {
  if (resolveTyping(text, typing) === 'fill') {
    await loc.fill(text, { signal: turn?.over });
    return;
  }
  const isField = await loc.evaluate(
    (el) => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable,
  );
  // Something that takes keys without being a field (a custom widget) has nothing to clear.
  if (isField) await loc.clear(acting(turn));
  await loc.pressSequentially(text, { delay: keyDelay(text.length), signal: turn?.over });
}

/** What a person would press to do it. For the others they'd only go there. */
const PRESSES: ReadonlySet<ActKind> = new Set(['click', 'type', 'select']);

/** Show whoever is watching where this is about to happen. Nothing waits for them to have seen it. */
async function point(work: ChatWork, page: Page, target: Locator | Mark, kind: ActKind): Promise<void> {
  if (!isWatched(work, page)) return;
  let at: { x: number; y: number } | null = 'mark' in target ? target : null;
  if (!('mark' in target)) {
    await target.scrollIntoViewIfNeeded({ timeout: 500 }).catch(() => {});
    const box = await target.boundingBox({ timeout: 500 }).catch(() => null);
    at = box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }
  if (at) pointAt(work, page, { x: Math.round(at.x), y: Math.round(at.y), click: PRESSES.has(kind) });
}

async function performRefAction(page: Page, work: ChatWork, input: ActInput, turn: AgentTurn | undefined): Promise<void> {
  const ref = requireRef(input);
  const loc = locatorForRef(page, ref);
  await point(work, page, loc, input.kind);
  stopIfOver(turn);
  await withStaleRefGuard(ref, async () => {
    switch (input.kind) {
      case 'click':
        await loc.click(acting(turn));
        return;
      case 'type':
        await typeInto(loc, input.text ?? '', input.typing, turn);
        if (input.submit) await loc.press('Enter', { signal: turn?.over });
        return;
      case 'press':
        if (!input.key) throw new ActionError('invalid_params', "The 'press' action needs a key.");
        await loc.press(input.key, acting(turn));
        return;
      case 'hover':
        await loc.hover(acting(turn));
        return;
      case 'select':
        await loc.selectOption(input.values ?? [], acting(turn));
        return;
      case 'scroll':
        await loc.scrollIntoViewIfNeeded(acting(turn));
        return;
      case 'upload': {
        if (!input.attachmentFile) throw new ActionError('invalid_params', "The 'upload' action needs an attachment.");
        await loc.setInputFiles(attachmentPath(input.attachmentFile), { signal: turn?.over });
        return;
      }
      default:
        throw new ActionError('invalid_params', `The '${input.kind}' action does not target a ref.`);
    }
  });
}

/** The page has to answer the move first, so a click never lands on a stuck one after the person has it. */
async function clickMark(page: Page, { x, y }: Mark, turn: AgentTurn | undefined): Promise<void> {
  await page.mouse.move(x, y);
  stopIfOver(turn);
  await page.mouse.down();
  await page.mouse.up();
}

async function performMarkAction(page: Page, work: ChatWork, input: ActInput, turn: AgentTurn | undefined): Promise<void> {
  const ref = requireRef(input);
  const mark = work.marks.get(ref);
  if (!mark) {
    throw new ActionError(
      'invalid_params',
      `Mark ${ref} is unknown. Take a fresh screenshot read to refresh the marks.`,
    );
  }
  await point(work, page, mark, input.kind);
  switch (input.kind) {
    case 'click':
      await clickMark(page, mark, turn);
      return;
    case 'hover':
      await page.mouse.move(mark.x, mark.y);
      return;
    case 'type': {
      const text = input.text ?? '';
      await clickMark(page, mark, turn);
      const letters = resolveTyping(text, input.typing) === 'fill' ? null : [...text];
      stopIfOver(turn);
      if (!letters) await page.keyboard.insertText(text);
      for (const letter of letters ?? []) {
        await page.keyboard.type(letter, { delay: keyDelay(text.length) });
        stopIfOver(turn);
      }
      if (input.submit) await page.keyboard.press('Enter');
      return;
    }
    default:
      throw new ActionError('invalid_params', `Mark targeting supports click, hover, and type, not '${input.kind}'.`);
  }
}

/** Every kind but evaluate (which runs inside its request guard, see runEvaluateStep). */
async function applyAction(page: Page, work: ChatWork, input: ActInput, turn?: AgentTurn): Promise<void> {
  stopIfOver(turn);
  switch (input.kind) {
    case 'wait': {
      const wait = input.selector ? page.waitForSelector(input.selector, { timeout: input.ms ?? 15_000 })
        : input.waitFor ? page.waitForLoadState(input.waitFor, { timeout: input.ms ?? 15_000 })
          : page.waitForTimeout(Math.max(0, Math.min(input.ms ?? 500, 30_000)));
      await untilTaken<unknown>(turn, wait);
      return;
    }
    case 'emulate':
      if (!input.device && !input.appearance) throw new ActionError('invalid_params', "The 'emulate' action needs a device, an appearance or both.");
      await setLooks(work.session, page, input);
      return;
    case 'back':
      await page.goBack({ waitUntil: 'domcontentloaded', signal: turn?.over }).catch(() => {});
      return;
    case 'forward':
      await page.goForward({ waitUntil: 'domcontentloaded', signal: turn?.over }).catch(() => {});
      return;
    case 'reload':
      await page.reload({ waitUntil: 'domcontentloaded', signal: turn?.over });
      return;
    case 'scroll':
      if (input.ref) {
        await performRefAction(page, work, input, turn);
      } else {
        await page.mouse.wheel(0, input.ms ?? 600);
      }
      return;
    case 'evaluate':
      throw new ActionError('invalid_params', 'evaluate runs through runEvaluateStep.');
    default:
      await untilItCloses(page, input.ref && isMark(input.ref) ? performMarkAction(page, work, input, turn) : performRefAction(page, work, input, turn));
  }
}

/**
 * Start an evaluate: arm the request guard and run the script. The guard is
 * returned armed, so the caller disarms it after the act settles (requests the
 * script fires and forgets are still guarded).
 */
async function runEvaluateStep(
  session: BrowserSession,
  page: Page,
  input: ActInput,
  opts: ActOptions,
): Promise<{ guard: EvaluateGuard; value: unknown }> {
  if (!input.fn) throw new ActionError('invalid_params', "The 'evaluate' action needs fn (a JS expression).");
  const origin = originOf(page.url());
  const guard = new EvaluateGuard(session.agent.context, page, origin);
  await guard.arm();
  try {
    stopIfOver(opts.turn);
    // A script goes on clicking and typing whoever has the page, so they get it once it's done.
    return { guard, value: await untilOver(opts.turn, runScript(page, input.fn)) };
  } catch (err) {
    await guard.disarm();
    opts.onEvaluate?.({
      fn: input.fn,
      origin,
      requests: guard.report(),
      error: err instanceof Error ? err.message : String(err),
    });
    if (opts.turn?.signal.aborted) throw opts.turn.stopped('The script had started, and didn\'t get to its end.');
    throw err;
  }
}

/** Finish an evaluate after the settle: disarm, scrub and cap the value, record it. */
async function finishEvaluateStep(
  input: ActInput,
  guard: EvaluateGuard,
  value: unknown,
  opts: ActOptions,
): Promise<Pick<ActResult, 'evalResult' | 'evalOrigin' | 'evalRequests' | 'evalTruncated' | 'evalSpillPath'>> {
  await guard.disarm();
  const outcome = finishValue(value, guard, opts.session ?? 'agent');
  const requests = guard.report();
  opts.onEvaluate?.({ fn: input.fn ?? '', origin: guard.origin, resultChars: outcome.resultChars, requests });
  return {
    ...(outcome.value !== undefined ? { evalResult: outcome.value } : {}),
    evalOrigin: guard.origin,
    ...(requests ? { evalRequests: requests } : {}),
    ...(outcome.truncated ? { evalTruncated: true, evalSpillPath: outcome.spillPath } : {}),
  };
}

/** How long to let the page settle after one act. */
function timingFor(kind: ActKind): SettleTiming {
  return kind === 'type' || kind === 'press' ? SETTLE_TYPING : SETTLE_DEFAULT;
}

interface Before {
  page: Page;
  urlBefore: string;
  startedBefore: number;
  dialogsBefore: number;
  /** A tab a step of a batch already opened and went on in. */
  opened?: Page;
}

function snapshotBefore(work: ChatWork): Before {
  return {
    page: work.page,
    urlBefore: work.page.url(),
    startedBefore: work.downloadsStarted,
    dialogsBefore: work.dialogs.length,
  };
}

/** Go on in the tab the step opened, if it opened one. */
async function followNewTab(work: ChatWork): Promise<Page | null> {
  await settledPages(work.session);
  const opened = work.step?.opened.splice(0).findLast((page) => !page.isClosed()) ?? null;
  if (opened) await goOnIn(work, opened);
  return opened;
}

/** Everything to observe once the page has settled: new tab, downloads, dialog, page view. */
async function observe(
  work: ChatWork,
  before: Before,
  ref: string | undefined,
  spillName: string,
): Promise<Pick<ActResult, 'navigated' | 'pageState' | 'downloads' | 'dialog' | 'newTab' | 'blocked' | 'emulating' | 'closed'>> {
  const { session } = work;
  await (await pageAfter(work)).waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => {});

  let newTab: ActResult['newTab'];
  const opened = (await followNewTab(work)) ?? before.opened;
  if (opened && !opened.isClosed()) {
    await opened.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => {});
    newTab = { index: openPages(session).indexOf(opened), url: opened.url(), title: await opened.title().catch(() => '') };
  }

  if (work.downloadsStarted > before.startedBefore) {
    await settleDownloads(work, work.downloadsStarted);
  }

  const dialog = work.dialogs.length > before.dialogsBefore ? work.dialogs[work.dialogs.length - 1] : undefined;
  const active = await pageAfter(work);
  // If the act triggered a navigation into a bot interstitial, wait it out.
  await settleInterstitial(active);
  const blocked = await detectBlocked(active);

  const url = active.url();
  const snap = await captureSnapshot(active);
  const pageState = buildPageView({
    snap,
    url,
    title: await active.title().catch(() => ''),
    baseline: baselineFor(session, active),
    ref,
    session: spillName,
  });
  rememberBaseline(session, active, baselineOf(snap, url));
  const emulating = looksOf(active);

  return {
    navigated: url !== before.urlBefore || !!newTab,
    pageState,
    downloads: drainNewDownloads(work),
    ...(before.page.isClosed() ? { closed: 'The tab closed while you did this, as a sign-in\'s window does once it\'s done. Part of it may not have gone through, so check. This is the page it was opened from.' } : {}),
    ...(dialog ? { dialog } : {}),
    ...(newTab ? { newTab } : {}),
    ...(blocked ? { blocked } : {}),
    ...(emulating ? { emulating } : {}),
  };
}

/** Perform one action, returning the new page state, downloads, dialogs, tabs. */
export const performAct = (work: ChatWork, input: ActInput, opts: ActOptions = {}): Promise<ActResult> => inStep(work, () => act(work, input, opts));

async function act(work: ChatWork, input: ActInput, opts: ActOptions): Promise<ActResult> {
  const { turn } = opts;
  const { session } = work;
  const page = pageNow(work);
  const before = snapshotBefore(work);
  const tracker = new ActivityTracker(session.agent.context, () => work.page).start();
  await armMutationClock(page);

  // The dialog policy holds through the settle: a dialog the act causes may
  // open a beat later (after a fetch), and it is still this act's.
  work.dialogPolicy = input.acceptDialog ? 'accept' : 'dismiss';
  work.dialogPromptText = input.dialogText;
  let evaluated: { guard: EvaluateGuard; value: unknown } | undefined;
  try {
    if (input.kind === 'evaluate') {
      evaluated = await runEvaluateStep(session, page, input, opts);
    } else {
      await applyAction(page, work, input, turn);
    }
    const ran = `The ${input.kind} went through first, but its result wasn't read.`;
    await untilTaken(turn, settlePage(() => work.page, tracker, timingFor(input.kind)), ran);
    const evalFields = evaluated ? await finishEvaluateStep(input, evaluated.guard, evaluated.value, opts) : {};
    evaluated = undefined;
    const observed = await untilTaken(turn, observe(work, before, input.ref, opts.session ?? 'agent'), ran);
    return { ok: true, kind: input.kind, ...observed, ...evalFields };
  } finally {
    tracker.stop();
    if (evaluated) await evaluated.guard.disarm();
    work.dialogPolicy = 'dismiss';
    work.dialogPromptText = undefined;
  }
}

export interface BatchStepResult {
  kind: ActKind;
  ok: boolean;
  error?: string;
  evalResult?: unknown;
  evalOrigin?: string | null;
  evalRequests?: EvalRequests;
  evalTruncated?: boolean;
  evalSpillPath?: string;
}

export interface BatchResult {
  ok: true;
  steps: BatchStepResult[];
  aborted?: { afterStep: number; reason: 'error' | 'navigation' };
  pageState: PageState;
  downloads: Attachment[];
  dialog?: DialogRecord;
  newTab?: ActResult['newTab'];
  blocked?: BlockedSignal;
  emulating?: ReturnType<typeof looksOf>;
  closed?: string;
}

/**
 * How long to settle after a batch step. Typing gets the full wait when what
 * follows could depend on what it loaded (a press or click on a suggestion) or
 * it ends the batch; a run of plain form fields moves on quickly.
 */
export function stepTiming(steps: ActInput[], i: number): SettleTiming {
  const step = steps[i];
  const next = steps[i + 1];
  if (step.kind === 'type' || step.kind === 'press') {
    return !next || next.kind !== 'type' ? SETTLE_TYPING : SETTLE_STEP;
  }
  return next ? SETTLE_STEP : SETTLE_DEFAULT;
}

/**
 * Run several acts in one call, one model round-trip. Stops when a step errors
 * or navigates (the agent's refs were for the pre-navigation DOM), reporting
 * which step and why. Returns the final page state once.
 */
export const performBatch = (work: ChatWork, steps: ActInput[], opts: ActOptions = {}): Promise<BatchResult> => inStep(work, () => batch(work, steps, opts));

async function batch(work: ChatWork, steps: ActInput[], opts: ActOptions): Promise<BatchResult> {
  const { session } = work;
  const { context } = session.agent;
  const { turn } = opts;
  pageNow(work);
  const before = snapshotBefore(work);
  const tracker = new ActivityTracker(context, () => work.page).start();

  const results: BatchStepResult[] = [];
  let aborted: BatchResult['aborted'];
  /** The person took over: say how far this got, since the agent can't look until they're done. */
  const stopIfTaken = () => {
    if (turn?.signal.aborted) throw turn.stopped(`${results.length} of ${steps.length} steps ran first.`, { steps: results });
  };

  try {
    for (let i = 0; i < steps.length; i++) {
      stopIfTaken();
      const step = steps[i];
      const page = pageNow(work);
      const stepUrlBefore = page.url();
      await armMutationClock(page);

      work.dialogPolicy = step.acceptDialog ? 'accept' : 'dismiss';
      work.dialogPromptText = step.dialogText;
      let evaluated: { guard: EvaluateGuard; value: unknown } | undefined;
      try {
        if (step.kind === 'evaluate') evaluated = await runEvaluateStep(session, page, step, opts);
        else await applyAction(page, work, step, turn);
        await settlePage(() => work.page, tracker, stepTiming(steps, i), turn?.signal);
        const evalFields = evaluated ? await finishEvaluateStep(step, evaluated.guard, evaluated.value, opts) : {};
        evaluated = undefined;
        results.push({ kind: step.kind, ok: true, ...evalFields });
      } catch (err) {
        stopIfTaken();
        results.push({ kind: step.kind, ok: false, error: err instanceof Error ? err.message : String(err) });
        aborted = { afterStep: i, reason: 'error' };
        break;
      } finally {
        if (evaluated) await evaluated.guard.disarm();
        work.dialogPolicy = 'dismiss';
        work.dialogPromptText = undefined;
      }

      await page.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => {});
      before.opened = (await followNewTab(work)) ?? before.opened;
      if ((await pageAfter(work, { steps: results })).url() !== stepUrlBefore) {
        aborted = { afterStep: i, reason: 'navigation' };
        break;
      }
    }
  } finally {
    tracker.stop();
  }

  // A batch reports the final state, not per-step navigation. The view diffs
  // against the agent's last look, so a suggestion a step opened is listed first.
  const lastRef = [...steps.slice(0, results.length)].reverse().find((s) => s.ref)?.ref;
  stopIfTaken();
  const observed = await untilTaken(turn, observe(work, before, lastRef, opts.session ?? 'agent'), `${results.length} of ${steps.length} steps ran first.`);
  return {
    ok: true,
    steps: results,
    ...(aborted ? { aborted } : {}),
    pageState: observed.pageState,
    downloads: observed.downloads,
    ...(observed.dialog ? { dialog: observed.dialog } : {}),
    ...(observed.newTab ? { newTab: observed.newTab } : {}),
    ...(observed.blocked ? { blocked: observed.blocked } : {}),
    ...(observed.emulating ? { emulating: observed.emulating } : {}),
    ...(observed.closed ? { closed: observed.closed } : {}),
  };
}

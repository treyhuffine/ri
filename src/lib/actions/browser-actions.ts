/**
 * Native agent browser actions. Registered into the action registry, so
 * they light up on both the CLI (`ri agent browser_...`) and the HTTP MCP.
 *
 * Small, stable surface: two verbs the agent drives (`browser_read`,
 * `browser_act`) plus operational actions. See docs/browser-capability-proposal.md.
 *
 * Tabs: each chat works in one of its own, so an agent's chats don't wait for
 * each other. `workFor` says which (`runtime.ts`).
 *
 * Profiles: a `profile` says whose tabs. Every action takes an optional
 * `profile`. A chat's calls default to its own agent's, the ones the person
 * sees beside it, and a terminal's to "agent", the person's. Those are all in
 * one browser, signed in to the same sites. Each profile the person made, and
 * any other name, is a separate one (`browserOf`).
 * `browser_profiles` lists them.
 *
 * Trust is the login scope (proposal §6): every act, `evaluate` included, runs
 * for any caller within what the profile is signed into. What is recorded is
 * oversight, never a gate: the audit trail names the chat, and an evaluate's
 * whole script is kept (audit.ts).
 */

import { z } from 'zod';
import { defineAction, ActionError, type ActionContext } from './types';
import {
  requireBrowser,
  isBrowserEnabled,
  getHeadlessDefault,
  browserConfigSummary,
  listBrowserProfiles,
  resolveProfile,
} from '@/lib/browser/config';
import {
  getSession,
  inStep,
  lend,
  moveTo,
  newTab,
  openPages,
  openSessionOf,
  pageNow,
  setMarks,
  tabClosed,
  stopBrowser,
  listTabs,
  tabAt,
  tabOf,
  rememberBaseline,
  answerDialog,
  closeTab,
  usedByOthers,
  workFor,
  workGoingOn,
  staysUp,
  leaveItUp,
  type BrowserSession,
  type CallIsFor,
  type ChatWork,
} from '@/lib/browser/runtime';
import { isBrowserOpen, isRunningHidden } from '@/lib/browser/session';
import { passwordBoxOf, signedInto, withoutPassword } from '@/lib/browser/site-password';
import { assertAgentMayRead, askPerson, endAgentTurns, inChatLine, personIsAt, untilTaken, usedByAnotherChat, withAgentTurn, type AgentTurn, type BrowserCaller } from '@/lib/browser/control';
import { browserIdentity, browserOf, chatBrowserProfile, listBrowserIdentities, sharesSignIns, theirProfileCalled } from '@/lib/browser/profiles';
import { flushBrowserHistory } from '@/lib/browser/history';
import { agentName, showBrowserRequest } from '@/lib/browser/hand-back';
import { asksToSignIn } from '@/lib/browser/request-events';
import { lastPersonMessageAt } from '@/lib/db/queries';
import { readPage } from '@/lib/browser/read';
import { startRecording, stopRecording } from '@/lib/browser/recording';
import { performAct, performBatch, type ActInput, type ActOptions } from '@/lib/browser/act';
import { assertNavigable } from '@/lib/browser/confine';
import { ownAddresses } from '@/lib/browser/own-addresses';
import { PAGE_APPEARANCES, PAGE_DEVICES, looksOf } from '@/lib/browser/looks';
import { importCookies } from '@/lib/browser/import/home';
import { SOURCE_KINDS } from '@/lib/browser/import/sources';
import { appendAudit, readAuditTail, storeScript } from '@/lib/browser/audit';

const readMode = z.enum(['snapshot', 'text', 'screenshot', 'pdf']);
const actKind = z.enum([
  'click',
  'type',
  'press',
  'hover',
  'select',
  'scroll',
  'wait',
  'upload',
  'evaluate',
  'emulate',
  'back',
  'forward',
  'reload',
]);
const waitFor = z.enum(['load', 'domcontentloaded', 'networkidle']);
const typing = z.enum(['keys', 'fill']);
const profileParam = z.string().optional().describe(
  'Whose tabs to use. An already-open profile is reused automatically. Use browser_tabs to select an existing tab or open a new one.',
);

/** The fields shared by a single act and a batch step (minus the kind). */
const actStepFields = {
  ref: z.string().optional(),
  text: z.string().optional(),
  submit: z.boolean().optional(),
  typing: typing.optional(),
  key: z.string().optional(),
  values: z.array(z.string()).optional(),
  attachment: z.string().optional(),
  ms: z.number().int().nonnegative().optional(),
  selector: z.string().optional(),
  wait_for: waitFor.optional(),
  fn: z.string().optional(),
  device: z.enum(PAGE_DEVICES).optional(),
  appearance: z.enum(PAGE_APPEARANCES).optional(),
  accept_dialog: z.boolean().optional(),
  dialog_text: z.string().optional(),
};
const actStepSchema = z.object({ kind: actKind, ...actStepFields });

/** Map the wire (snake_case) act shape to the internal ActInput. */
function toActInput(s: z.infer<typeof actStepSchema>): ActInput {
  return {
    kind: s.kind,
    ref: s.ref,
    text: s.text,
    submit: s.submit,
    typing: s.typing,
    key: s.key,
    values: s.values,
    attachmentFile: s.attachment,
    ms: s.ms,
    selector: s.selector,
    waitFor: s.wait_for,
    fn: s.fn,
    device: s.device,
    appearance: s.appearance,
    acceptDialog: s.accept_dialog,
    dialogText: s.dialog_text,
  };
}

/** The chat whose agent is calling, when the transport knew it. */
function chatOf(ctx: ActionContext): string | undefined {
  return ctx.actor?.sessionId ?? undefined;
}

/** The browser a call means: the one it names, else its chat's own. */
function profileFor(ctx: ActionContext, name: string | undefined): string {
  const chat = chatOf(ctx);
  return resolveProfile(name ? theirProfileCalled(name) ?? name : chat ? chatBrowserProfile(chat) : null);
}

/** Who is asking for the page: the chat's agent, by the name the person knows it by. */
function callerOf(ctx: ActionContext): BrowserCaller {
  const chat = chatOf(ctx) ?? null;
  return {
    chat,
    name: chat ? agentName(chat) : 'A command',
    lastMessageAt: () => {
      const at = chat ? lastPersonMessageAt(chat) : null;
      return at ? Date.parse(at) : null;
    },
    signal: ctx.signal,
  };
}

/** One call that uses the chat's tab. Anything the person left open there is closed first. */
function withBrowser<T>(ctx: ActionContext, profile: string, call: CallIsFor, use: (work: ChatWork, turn: AgentTurn) => Promise<T>, headless = getHeadlessDefault()): Promise<T> {
  const caller = callerOf(ctx);
  return onTab(profile, caller, async () => workFor(await getSession({ profile, headless }), caller, call), use);
}

/** The same, on the tab `pick` puts it on. */
function onTab<T>(profile: string, caller: BrowserCaller, pick: () => Promise<ChatWork>, use: (work: ChatWork, turn: AgentTurn) => Promise<T>): Promise<T> {
  return withAgentTurn(profile, caller, async () => { const work = await pick(); return { work, tab: tabOf(work.page) }; }, (turn, { work }) => inStep(work, async () => {
    // It can close while this waited for whoever was in it.
    if (work.page.isClosed()) throw tabClosed();
    await answerDialog(work.session, work.page, false);
    const result = await use(work, turn);
    await flushBrowserHistory(profile);
    return result;
  }, turn));
}

/** The person isn't interrupted, wherever they are. */
function leavePersonAlone(session: BrowserSession, caller: BrowserCaller): void {
  for (const page of openPages(session)) assertAgentMayRead(tabOf(page), caller);
}

/** Two chats can call different things by one name, such as "submit-1". */
const onceKey = ({ chat }: ChatWork, key: string | undefined) => key && `${chat}/${key}`;

/** Act options that audit each evaluate in full, success or failure. */
function actOptions(ctx: ActionContext, profile: string, turn: AgentTurn): ActOptions {
  return {
    session: profile,
    turn,
    onEvaluate: (record) =>
      appendAudit({
        action: 'evaluate',
        session: profile,
        chat: chatOf(ctx),
        origin: record.origin ?? undefined,
        script: storeScript(record.fn),
        resultChars: record.resultChars,
        requests: record.requests,
        error: record.error,
      }),
  };
}

async function goto(address: string, work: ChatWork, turn: AgentTurn): Promise<void> {
  const { session } = work;
  // They can have filled something in while this waited for them to pause.
  if (staysUp(work)) await leaveItUp(work);
  const { page } = work;
  const { url, as } = withoutPassword(address);
  const open = () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  try {
    await untilTaken(turn, as ? signedInto(session.agent.context, page, url, as, open) : open(), 'The page was still loading.');
  } catch (err) {
    if (err instanceof ActionError) throw err;
    // It did answer, and what it says is that it wants to know who they are.
    if (passwordBoxOf(page)) return;
    throw new ActionError(
      'unsupported',
      `Navigation to ${url} failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export const browser_read_action = defineAction({
  name: 'browser_read',
  description:
    'Read a web page through the agent browser. Reuses an already-open profile automatically, launching only when needed. Do not ask the user to close the browser to take it over. Navigates when a url is given, then returns the page. mode "snapshot" (default) is the accessibility tree of the whole page with [ref=..] ids to act on (selector narrows it to one element\'s subtree, the way to look at part of a big page), "text" is the readable article body, "screenshot" is a set-of-marks image for canvas or shadow-DOM pages, "pdf" files the page as a Ri attachment. Reads are ungated within the login scope you curate. A "blocked" field describes a detected login or challenge wall, not an automatic stop. Working in an account includes signing in with credentials available for that site and account from the user or a credential source they have given you access to, such as a 1Password vault. Do not ask for separate login permission. Login-form testing can proceed without credentials when the test does not need them. If needed credentials are unavailable or verification requires the user, call browser_open with a reason so they can sign in, then reuse the saved session. Try CAPTCHA and verification challenges through the normal browser controls. Hand back if you cannot complete them, they require the user, or the site reports a hard block. Do not loop on failed attempts. profile selects which logged-in identity to use (default: this chat\'s own, or "agent" from a terminal).',
  params: {
    url: z.string().url().optional(),
    profile: profileParam,
    mode: readMode.optional(),
    selector: z.string().optional(),
    max_chars: z.number().int().positive().optional(),
    efficient: z.boolean().optional(),
    full_page: z.boolean().optional(),
  },
  cli: { positional: ['url'] },
  handler: async (ctx, input) => {
    requireBrowser();
    const profile = profileFor(ctx, input.profile);
    const read = async (work: ChatWork) => {
      const { session } = work;
      // The one it's on as this starts. Its next call can already take it to another.
      const page = pageNow(work);
      const result = await readPage(page, {
        mode: input.mode,
        selector: input.selector,
        maxChars: input.max_chars,
        efficient: input.efficient,
        fullPage: input.full_page,
        session: profile,
        // What the agent just saw, so the next act can say what is new.
        onSnapshot: (baseline) => rememberBaseline(session, page, baseline),
      });
      if (result.marks && work.page === page) setMarks(work, result.marks);
      const emulating = looksOf(page);
      return emulating ? { ...result, emulating } : result;
    };
    const { url } = input;
    if (url) assertNavigable(url, ownAddresses());
    let result: Awaited<ReturnType<typeof read>>;
    if (url) {
      result = await withBrowser(ctx, profile, 'visit', async (work, turn) => {
        await goto(url, work, turn);
        return untilTaken(turn, read(work), 'The page opened, but it wasn\'t read.');
      });
    } else {
      // Looking at the page the person has open is fine. Looking over their shoulder isn't.
      const caller = callerOf(ctx);
      const headless = getHeadlessDefault();
      const session = await getSession({ profile, headless });
      const work = workGoingOn(session, caller.chat) ?? await inChatLine(profile, caller, async () => workFor(await getSession({ profile, headless }), caller, 'look'));
      const tab = tabOf(work.page);
      assertAgentMayRead(tab, caller);
      // A box the person left open stops the page answering at all, so this waits its turn to close it.
      result = work.session.boxes.has(work.page) ? await withBrowser(ctx, profile, 'look', read) : await read(work);
      assertAgentMayRead(tab, caller);
      work.at = Date.now();
    }

    appendAudit({
      action: 'browser_read',
      session: profile,
      chat: chatOf(ctx),
      url: result.url,
      detail: `mode=${result.mode} refs=${result.refCount ?? ''}`,
      blocked: result.blocked?.kind,
    });
    return result;
  },
});

export const browser_act_action = defineAction({
  name: 'browser_act',
  description:
    'Perform one interaction on the current tab: click, type, press, hover, select, scroll, wait, upload, evaluate, emulate, back, forward, or reload. Target with ref (an aria-ref id like e12 from a snapshot read) or a mark id (m3 from a screenshot read). type replaces the field\'s text using real key presses, so autocompletes, comboboxes and rich editors react as they do for a person (typing="fill" sets the value at once instead, the default above 1,000 chars). After an act the page settles, so suggestions that load after a debounce are in the result. pageState lists what appeared since your last look first (a suggestion list that just opened is there). On a big page pageState holds only the new and changed elements and the region around the ref, and the refs you already have keep working. browser_read returns the whole page. wait can take a selector or a wait_for load state, not only ms. evaluate runs JS (fn, an expression, a promise is awaited) in the page, signed in as the profile. To send an HttpOnly cookie such as an xsrf token, write {{cookie:<name>}} in a request header or body: it is filled as the request leaves, only for the page\'s own origin, and the value never reaches you. evalRequests reports which placeholders were filled. emulate shows the tab as another device does, to check something you built: device is phone, tablet or computer, appearance is light or dark, and each stays until you change it. Pass an idempotency_key so a retry never repeats a side effect. Set accept_dialog=true (with dialog_text for a prompt) to accept a JS dialog the action triggers, otherwise dialogs are dismissed. The result includes the new page state, downloads (as Ri attachments), a dialog it triggered, a blocked signal, and newTab if it opened one (the active tab switches to it).',
  mutating: true,
  params: {
    profile: profileParam,
    kind: actKind,
    ...actStepFields,
    idempotency_key: z.string().optional(),
  },
  handler: async (ctx, input) => {
    requireBrowser();
    const profile = profileFor(ctx, input.profile);
    return withBrowser(ctx, profile, 'refs', async (work, turn) => {
      const { appliedKeys } = work.session;
      const once = onceKey(work, input.idempotency_key);
      if (once && appliedKeys.has(once)) return appliedKeys.get(once);

      const result = await performAct(work, toActInput(input), actOptions(ctx, profile, turn));

      if (once) appliedKeys.set(once, result);
      appendAudit({
        action: 'browser_act',
        session: profile,
        chat: chatOf(ctx),
        url: result.pageState.url,
        kind: input.kind,
        ref: input.ref,
        detail: `navigated=${result.navigated} downloads=${result.downloads.length}`,
      });
      return result;
    });
  },
});

export const browser_batch_action = defineAction({
  name: 'browser_batch',
  description:
    'Run several acts in one call, one round-trip. Each step has the same fields as browser_act (kind, ref, text, typing, fn, ...). Good for a known sequence like filling a form: type, type, click. Stops if a step errors or navigates (refs are for the pre-navigation page) and reports which step and why. Returns the final page state once, led by what appeared since your last look.',
  mutating: true,
  params: {
    profile: profileParam,
    steps: z.array(actStepSchema).min(1),
    idempotency_key: z.string().optional(),
  },
  handler: async (ctx, input) => {
    requireBrowser();
    const profile = profileFor(ctx, input.profile);
    return withBrowser(ctx, profile, 'refs', async (work, turn) => {
      const { appliedKeys } = work.session;
      const once = onceKey(work, input.idempotency_key);
      if (once && appliedKeys.has(once)) return appliedKeys.get(once);

      const result = await performBatch(work, input.steps.map(toActInput), actOptions(ctx, profile, turn));
      if (once) appliedKeys.set(once, result);
      appendAudit({
        action: 'browser_batch',
        session: profile,
        chat: chatOf(ctx),
        url: result.pageState.url,
        detail: `steps=${input.steps.length} aborted=${result.aborted?.reason ?? 'no'}`,
      });
      return result;
    });
  },
});

export const browser_tabs_action = defineAction({
  name: 'browser_tabs',
  description:
    'Use the already-open browser without closing or restarting it. Each chat works in a tab of its own, so chats of one agent can browse at the same time. action=list (default) returns every tab with its index, url and title. active marks the one this chat is on, and in_use says when another chat or a person is using one. action=select needs index (puts this chat on that tab). action=close needs index. action=new opens a tab (optionally at url) in the same signed-in profile and puts this chat on it. Reads and acts operate on the chat\'s tab. If another driver reports the profile is already in use, use this tool instead of asking the user to close the browser.',
  mutating: true,
  params: {
    profile: profileParam,
    action: z.enum(['list', 'select', 'close', 'new']).optional(),
    index: z.number().int().nonnegative().optional(),
    url: z.string().url().optional(),
  },
  handler: async (ctx, input) => {
    requireBrowser();
    const profile = profileFor(ctx, input.profile);
    const action = input.action ?? 'list';
    const { index, url } = input;
    if ((action === 'select' || action === 'close') && index === undefined) {
      throw new ActionError('invalid_params', `${action} needs an index.`);
    }
    if (action === 'new' && url) assertNavigable(url, ownAddresses());

    const caller = callerOf(ctx);
    const { chat } = caller;
    const open = () => getSession({ profile, headless: getHeadlessDefault() });
    if (action === 'new') {
      await onTab(profile, caller, async () => { const session = await open(); return moveTo(session, chat, await newTab(session)); }, async (work, turn) => { if (url) await goto(url, work, turn); });
    } else if (action !== 'list') {
      const page = tabAt(await open(), index!);
      const tab = tabOf(page);
      if (action === 'close' && usedByAnotherChat(tab, chat)) throw new ActionError('conflict', 'Another chat is using that tab.', 'Leave it open. It isn\'t in your way.');
      await withAgentTurn(profile, caller, async () => ({ tab }), async () => {
        const session = await open();
        if (action === 'select') lend(session, chat, page);
        else await closeTab(session, page, chat);
      });
    }
    const tabs = (await listTabs(await open(), chat)).map(({ inUse, ...tab }) => ({ ...tab, ...(inUse ? { in_use: inUse } : {}) }));
    appendAudit({ action: 'browser_tabs', session: profile, chat: chatOf(ctx), detail: `${action} tabs=${tabs.length}` });
    return { action, tabs };
  },
});

export const browser_record_action = defineAction({
  name: 'browser_record',
  description:
    'Record a video of what this chat does in the browser, with the pointer shown, for the person to watch: something you built working from start to end, or the steps that make something go wrong. action=start, then do what it should show with browser_act, then action=stop. stop returns the video as a Ri attachment. Include that record in your handoff\'s attachments, or write [[file:<fileName>]] with its fileName in a note or task. Open the page first and keep it short: only the steps worth watching. It ends by itself after five minutes or when the person starts using the tab, and follows this chat to another tab. You can\'t watch it yourself, so check your work with browser_read.',
  mutating: true,
  params: { action: z.enum(['start', 'stop']) },
  handler: async (ctx, { action }) => {
    requireBrowser();
    const chat = callerOf(ctx).chat ?? '';
    const video = action === 'stop' ? await stopRecording(chat) : null;
    if (!video) await startRecording(chat);
    appendAudit({ action: 'browser_record', session: profileFor(ctx, undefined), chat: chatOf(ctx), detail: action });
    return video ?? { recording: true };
  },
});

export const browser_open_action = defineAction({
  name: 'browser_open',
  description:
    'Bring the person into the browser. Pass reason when you need them to do something there themselves, such as signing in with credentials you don\'t have, entering a code, or passing a check you couldn\'t: say it in a few plain words that start with a verb ("Sign in to Northwind"). They get a card in this chat that opens the same page you are on, from any of their devices. Then end your turn. You get a message when they hand the page back, and the sign-in is saved in this profile. If credentials for that site and account are available, sign in with browser_act instead, without asking for separate login permission. Login-form testing also uses browser_act. Without a reason this only connects to the browser. headless=false opens it in a window on the person\'s computer, with its tabs, which only someone sitting there can use. For ordinary browsing use browser_read or browser_tabs directly, which also connect automatically. profile selects which identity to open (default: this chat\'s own, or "agent" from a terminal).',
  mutating: true,
  params: {
    url: z.string().url().optional(),
    reason: z.string().trim().min(1).max(200).optional(),
    profile: profileParam,
    headless: z.boolean().optional(),
  },
  cli: { positional: ['url'] },
  handler: async (ctx, input) => {
    requireBrowser();
    const profile = profileFor(ctx, input.profile);
    const { url: target, reason } = input;
    if (target) assertNavigable(target, ownAddresses());
    // The person comes to the page through the app, so nothing needs a window here unless it's asked for.
    const headless = input.headless ?? getHeadlessDefault();
    const caller = callerOf(ctx);
    const opened = await onTab(profile, caller, async () => {
      if (input.headless === false && (await isRunningHidden(browserOf(profile)))) {
        const open = openSessionOf(profile);
        if (open) leavePersonAlone(open, caller);
        const busy = open && openPages(open).some((page) => personIsAt(tabOf(page)) || usedByAnotherChat(tabOf(page), caller.chat));
        if (busy || usedByOthers(browserOf(profile), profile)) throw new ActionError('conflict', 'Someone else is using this browser, and opening it in a window would close their pages. Sign in from Browser in Ri, or try again later.', 'Leave out headless, and it opens without a window.');
        await stopBrowser(profile);
      }
      // Asking the person in is about the page this chat is on, not one they looked at since.
      return workFor(await getSession({ profile, headless }), caller, target ? 'visit' : reason ? 'here' : 'look');
    }, async (work, turn) => {
      if (target) await goto(target, work, turn);
      // A window was asked for to look at this.
      if (input.headless === false) await work.page.bringToFront().catch(() => {});
      return { url: work.page.url(), work };
    }).then(({ url, work }) => ({ url, asked: reason ? askForPerson(ctx, profile, reason, work) : null }));
    appendAudit({ action: 'browser_open', session: profile, chat: chatOf(ctx), url: opened.url });
    return {
      ok: true, opened: true, profile, headless, url: opened.url,
      ...(opened.asked === null ? {} : {
        asked: opened.asked,
        next: opened.asked
          ? 'The person has a card in this chat that opens the page. End your turn now. You get a message when they hand it back.'
          : 'No card could be shown for this caller. Tell the person what you need and that they can open Browser to do it.',
      }),
    };
  },
});

/** Put the card in the asking chat and hold the page open for the person. */
function askForPerson(ctx: ActionContext, profile: string, reason: string, { page }: ChatWork): boolean {
  const { chat, name } = callerOf(ctx);
  if (!chat) return false;
  const tab = tabOf(page);
  const id = showBrowserRequest(chat, {
    profile, reason, workspaceId: browserIdentity(profile).workspaceId, site: siteOf(page.url()), tabId: tab.id, everywhere: asksToSignIn(reason) && sharesSignIns(profile),
  });
  if (!id) return false;
  askPerson(tab, { id, chat, name, reason });
  return true;
}

function siteOf(url: string): string | null {
  const { protocol, host } = new URL(url);
  return protocol === 'http:' || protocol === 'https:' ? host.replace(/^www\./, '') : null;
}

export const browser_profiles_action = defineAction({
  name: 'browser_profiles',
  description:
    'List the browser profiles. A profile has its own tabs, and nobody else\'s calls touch them. The default is this chat\'s own, or "agent" from a terminal. The person\'s profile ("agent") and their agents\' are open in one browser, so they\'re signed in to the same sites (shares_sign_ins). The person can make other profiles, each a separate browser with accounts of its own, and put agents on one (signed_in_as). called is the name they know a profile by. Pass profile=<name> to any browser action to use a different one, by either name: a name of your own opens a separate browser that starts signed out. "agent" and the profiles they made have the person\'s own tabs, so use one from an agent\'s chat only when they ask you to.',
  params: {},
  handler: (ctx) => {
    const profile = profileFor(ctx, undefined);
    const mine = browserIdentity(profile);
    return {
      default: profile, shares_sign_ins: sharesSignIns(profile), signed_in_as: mine.signedInAs,
      profiles: listBrowserIdentities().map((known) => ({ name: known.profile, called: known.name, isDefault: known.kind === 'default', shares_sign_ins: sharesSignIns(known.profile), signed_in_as: known.signedInAs })),
    };
  },
});

export const browser_import_cookies_action = defineAction({
  name: 'browser_import_cookies',
  description:
    'Only when the user asks for it, and only from the computer Ri runs on. Copy one site\'s sign-in from another browser on this computer into a profile\'s browser, so everyone who uses that browser is signed in without a manual login. What was there for the site is replaced, unless the other browser isn\'t signed in to it. domain is any address of the site, such as github.com. source defaults to chrome. On a Mac, macOS asks the user first, in a window on that computer, and this waits up to three minutes for each answer. Safari needs Full Disk Access instead. On Windows only Firefox and Zen can be read. chrome_profile is which profile of that browser, by its folder or its name (its default one if left out). profile (the browser to copy into) defaults to this chat\'s own, or "agent" from a terminal. The user can do the same for every site at once with Import sign-ins in the Browser.',
  mutating: true,
  params: {
    domain: z.string().min(1),
    source: z.enum(SOURCE_KINDS).optional(),
    chrome_profile: z.string().optional(),
    profile: profileParam,
  },
  handler: async (ctx, input) => {
    requireBrowser();
    // A command here goes through the running Home, which has the browser. A key of this computer can read these files without Ri.
    if (ctx.remote !== false && ctx.caller?.location !== 'home') {
      throw new ActionError('unsupported', 'Sign-ins can only be copied by a command on the computer Ri runs on.');
    }
    const profile = profileFor(ctx, input.profile);
    const result = await importCookies({
      domain: input.domain,
      source: input.source,
      from: input.chrome_profile,
      profile,
    });
    appendAudit({
      action: 'browser_import_cookies',
      session: profile,
      detail: `${result.source} ${result.domain} imported=${result.imported}`,
    });
    return result;
  },
});

export const browser_status_action = defineAction({
  name: 'browser_status',
  description:
    'Report the agent browser status: whether one is open, the configured browser, the profiles that exist, and the recent audit trail (which pages were read and what was done). open=true means the profile is available to connect to with browser_read or browser_tabs. Do not ask the user to close an open browser before using it.',
  params: {
    profile: profileParam,
    audit_limit: z.number().int().positive().max(200).optional(),
  },
  handler: async (ctx, input) => {
    const open = await isBrowserOpen(browserOf(profileFor(ctx, input.profile)));
    return {
      enabled: isBrowserEnabled(),
      open,
      config: browserConfigSummary(),
      profiles: listBrowserProfiles(),
      audit: readAuditTail(input.audit_limit ?? 20),
    };
  },
});

export const browser_close_action = defineAction({
  name: 'browser_close',
  description:
    'Close every tab in the profile, and the browser with them unless others are using it. The kill switch, not routine cleanup after browsing. The tabs open again next time. Connecting to an open browser or opening another tab does not require this tool. Idempotent: closing when nothing is open is a no-op. profile selects which one to close (default: this chat\'s own, or "agent" from a terminal).',
  mutating: true,
  params: {
    profile: profileParam,
  },
  handler: async (ctx, input) => {
    const profile = profileFor(ctx, input.profile);
    // It stops anything stuck, so it never waits its turn. An agent still can't close it on the person.
    const session = openSessionOf(profile);
    if (chatOf(ctx) && isBrowserEnabled() && session) leavePersonAlone(session, callerOf(ctx));
    endAgentTurns(profile);
    // An agent closes its own tabs. The person can stop the browser itself, whoever is in it.
    const result = await stopBrowser(profile, { whole: !chatOf(ctx) && browserOf(profile) === profile });
    appendAudit({ action: 'browser_close', session: profile, detail: `closed=${result.closed}` });
    return result;
  },
});

export const browserActions = [
  browser_read_action,
  browser_act_action,
  browser_batch_action,
  browser_tabs_action,
  browser_record_action,
  browser_open_action,
  browser_profiles_action,
  browser_import_cookies_action,
  browser_status_action,
  browser_close_action,
];

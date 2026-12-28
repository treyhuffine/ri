/**
 * Native agent browser actions. Registered into the action registry, so
 * they light up on both the CLI (`ri agent browser_...`) and the HTTP MCP.
 *
 * Small, stable surface: two verbs the agent drives (`browser_read`,
 * `browser_act`) plus operational actions. See docs/browser-capability-proposal.md.
 *
 * Profiles: a `profile` says whose tabs. Every action takes an optional
 * `profile`. A chat's calls default to its own agent's, the ones the person
 * sees beside it, and a terminal's to "agent", the person's. Those are all in
 * one browser, signed in to the same sites. An agent given sign-ins of its own
 * and any other name each have a separate one (`browserOf`).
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
  getActivePage,
  setMarks,
  stopBrowser,
  listTabs,
  selectTab,
  closeTab,
  openTab,
  rememberBaseline,
  answerDialog,
  returnToTab,
  sawTab,
  targetIdOf,
  usedByOthers,
  type BrowserSession,
  type TabInfo,
} from '@/lib/browser/runtime';
import { isBrowserOpen, isRunningHidden } from '@/lib/browser/session';
import { assertAgentMayRead, askPerson, endAgentTurns, untilTaken, withAgentTurn, type AgentTurn, type BrowserCaller } from '@/lib/browser/control';
import { browserIdentity, browserOf, chatBrowserProfile, sharesSignIns } from '@/lib/browser/profiles';
import { flushBrowserHistory } from '@/lib/browser/history';
import { agentName, showBrowserRequest } from '@/lib/browser/hand-back';
import { asksToSignIn } from '@/lib/browser/request-events';
import { lastPersonMessageAt } from '@/lib/db/queries';
import { readPage, type ReadResult } from '@/lib/browser/read';
import { performAct, performBatch, type ActInput, type ActOptions } from '@/lib/browser/act';
import { assertNavigable } from '@/lib/browser/confine';
import { importCookies } from '@/lib/browser/cookie-import';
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
  return resolveProfile(name ?? (chat ? chatBrowserProfile(chat) : null));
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

/** One call that uses the page. Anything the person left open is closed first. */
function withBrowser<T>(
  ctx: ActionContext, profile: string, where: 'my tab' | 'my refs' | 'the open tab', work: (session: BrowserSession, turn: AgentTurn) => Promise<T>, headless = getHeadlessDefault(),
): Promise<T> {
  const chat = chatOf(ctx) ?? null;
  return withAgentTurn(profile, callerOf(ctx), async (turn) => {
    const session = await getSession({ profile, headless });
    await answerDialog(session, false);
    if (where !== 'the open tab') await returnToTab(session, chat, where === 'my refs');
    try {
      const result = await work(session, turn);
      await flushBrowserHistory(profile);
      return result;
    } finally {
      // Someone who took over may have moved on already. What this chat saw is where it was.
      if (!turn.signal.aborted) sawTab(session, chat);
    }
  });
}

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

async function goto(url: string, session: BrowserSession, turn: AgentTurn): Promise<void> {
  const page = await getActivePage(session);
  try {
    await untilTaken(turn, page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 }), 'The page was still loading.');
  } catch (err) {
    if (err instanceof ActionError) throw err;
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
    const read = async (session: BrowserSession) => {
      const page = await getActivePage(session);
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
      if (result.marks) setMarks(session, result.marks);
      return result;
    };
    const { url } = input;
    if (url) assertNavigable(url);
    let result: ReadResult;
    if (url) {
      result = await withBrowser(ctx, profile, 'my tab', async (session, turn) => {
        await goto(url, session, turn);
        return untilTaken(turn, read(session), 'The page opened, but it wasn\'t read.');
      });
    } else {
      // Looking at the page the person has open is fine. Looking over their shoulder isn't.
      const caller = callerOf(ctx);
      assertAgentMayRead(profile, caller);
      const session = await getSession({ profile, headless: getHeadlessDefault() });
      // A box the person left open stops the page answering at all, so this waits its turn to close it.
      result = session.pendingDialog
        ? await withBrowser(ctx, profile, 'the open tab', read)
        : await read(session);
      assertAgentMayRead(profile, caller);
      sawTab(session, caller.chat);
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
    'Perform one interaction on the current tab: click, type, press, hover, select, scroll, wait, upload, evaluate, back, forward, or reload. Target with ref (an aria-ref id like e12 from a snapshot read) or a mark id (m3 from a screenshot read). type replaces the field\'s text using real key presses, so autocompletes, comboboxes and rich editors react as they do for a person (typing="fill" sets the value at once instead, the default above 1,000 chars). After an act the page settles, so suggestions that load after a debounce are in the result. pageState lists what appeared since your last look first (a suggestion list that just opened is there). On a big page pageState holds only the new and changed elements and the region around the ref, and the refs you already have keep working. browser_read returns the whole page. wait can take a selector or a wait_for load state, not only ms. evaluate runs JS (fn, an expression, a promise is awaited) in the page, signed in as the profile. To send an HttpOnly cookie such as an xsrf token, write {{cookie:<name>}} in a request header or body: it is filled as the request leaves, only for the page\'s own origin, and the value never reaches you. evalRequests reports which placeholders were filled. Pass an idempotency_key so a retry never repeats a side effect. Set accept_dialog=true (with dialog_text for a prompt) to accept a JS dialog the action triggers, otherwise dialogs are dismissed. The result includes the new page state, downloads (as Ri attachments), a dialog it triggered, a blocked signal, and newTab if it opened one (the active tab switches to it).',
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
    return withBrowser(ctx, profile, 'my refs', async (session, turn) => {
      if (input.idempotency_key && session.appliedKeys.has(input.idempotency_key)) {
        return session.appliedKeys.get(input.idempotency_key);
      }

      const result = await performAct(session, toActInput(input), actOptions(ctx, profile, turn));

      if (input.idempotency_key) session.appliedKeys.set(input.idempotency_key, result);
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
    return withBrowser(ctx, profile, 'my refs', async (session, turn) => {
      if (input.idempotency_key && session.appliedKeys.has(input.idempotency_key)) {
        return session.appliedKeys.get(input.idempotency_key);
      }

      const result = await performBatch(session, input.steps.map(toActInput), actOptions(ctx, profile, turn));
      if (input.idempotency_key) session.appliedKeys.set(input.idempotency_key, result);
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
    'Use the already-open browser without closing or restarting it. action=list (default) returns every tab with its index, url, title, and which is active. action=select needs index (makes that tab active). action=close needs index. action=new opens a tab (optionally at url) in the same signed-in profile and makes it active. Reads and acts operate on the active tab. If another driver reports the profile is already in use, use this tool instead of asking the user to close the browser.',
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
    if (action === 'new' && url) assertNavigable(url);

    let tabs: TabInfo[];
    if (action === 'list') {
      assertAgentMayRead(profile, callerOf(ctx));
      tabs = await listTabs(await getSession({ profile, headless: getHeadlessDefault() }));
    } else {
      tabs = await withBrowser(ctx, profile, 'the open tab', async (session, turn) => {
        if (action === 'select') selectTab(session, index!);
        else if (action === 'close') await closeTab(session, index!);
        else {
          await openTab(session);
          if (url) await goto(url, session, turn);
        }
        return listTabs(session);
      });
    }
    appendAudit({ action: 'browser_tabs', session: profile, chat: chatOf(ctx), detail: `${action} tabs=${tabs.length}` });
    return { action, tabs };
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
    if (target) assertNavigable(target);
    // The person comes to the page through the app, so nothing needs a window here unless it's asked for.
    const headless = input.headless ?? getHeadlessDefault();
    const opened = await withAgentTurn(profile, callerOf(ctx), async (turn) => {
      if (input.headless === false && (await isRunningHidden(browserOf(profile)))) {
        if (usedByOthers(browserOf(profile), profile)) throw new ActionError('conflict', 'Someone else is using this browser, and opening it in a window would close their pages. Sign in from Browser in Ri, or try again later.', 'Leave out headless, and it opens without a window.');
        await stopBrowser(profile);
      }
      const session = await getSession({ profile, headless });
      await answerDialog(session, false);
      // Asking the person in is about the page this chat is on, not whichever one is in front.
      if (target || reason) await returnToTab(session, chatOf(ctx) ?? null, false);
      if (target) await goto(target, session, turn);
      await flushBrowserHistory(profile);
      const page = await getActivePage(session);
      // A window was asked for to look at this.
      if (input.headless === false) await page.bringToFront().catch(() => {});
      sawTab(session, chatOf(ctx) ?? null);
      const url = page.url();
      const tabId = reason ? await targetIdOf(session, page).catch(() => null) : null;
      return { url, asked: reason ? askForPerson(ctx, profile, reason, url, tabId) : null };
    });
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
function askForPerson(ctx: ActionContext, profile: string, reason: string, url: string, tabId: string | null): boolean {
  const { chat, name } = callerOf(ctx);
  if (!chat) return false;
  const id = showBrowserRequest(chat, {
    profile, reason, workspaceId: browserIdentity(profile).workspaceId, site: siteOf(url), tabId, everywhere: asksToSignIn(reason) && sharesSignIns(profile),
  });
  if (!id) return false;
  askPerson(profile, { id, chat, name, reason });
  return true;
}

function siteOf(url: string): string | null {
  const { protocol, host } = new URL(url);
  return protocol === 'http:' || protocol === 'https:' ? host.replace(/^www\./, '') : null;
}

export const browser_profiles_action = defineAction({
  name: 'browser_profiles',
  description:
    'List the browser profiles. A profile has its own tabs, and nobody else\'s calls touch them. The default is this chat\'s own, or "agent" from a terminal. The person\'s profile ("agent") and their agents\' are open in one browser, so they\'re signed in to the same sites (shares_sign_ins). An agent they gave sign-ins of its own has a separate browser. Pass profile=<name> to any browser action to use a different one: a name of your own opens a separate browser that starts signed out. "agent" has the person\'s own tabs, so use it from an agent\'s chat only when they ask you to.',
  params: {},
  handler: (ctx) => {
    const profile = profileFor(ctx, undefined);
    return { default: profile, shares_sign_ins: sharesSignIns(profile), profiles: listBrowserProfiles().map((known) => ({ ...known, shares_sign_ins: sharesSignIns(known.name) })) };
  },
});

export const browser_import_cookies_action = defineAction({
  name: 'browser_import_cookies',
  description:
    'macOS only, trusted local callers only. Copy a domain\'s cookies from your everyday Chrome or Brave into a profile\'s browser, so everyone who uses that browser is signed in without a manual login. Triggers a one-time Keychain prompt. source defaults to chrome, chrome_profile to Default, profile (the browser to copy into) to this chat\'s own, or "agent" from a terminal.',
  mutating: true,
  params: {
    domain: z.string().min(1),
    source: z.enum(['chrome', 'brave']).optional(),
    chrome_profile: z.string().optional(),
    profile: profileParam,
  },
  handler: async (ctx, input) => {
    requireBrowser();
    if (ctx.remote ?? true) {
      throw new ActionError('unsupported', 'Cookie import is restricted to trusted local callers.');
    }
    const profile = profileFor(ctx, input.profile);
    const result = await importCookies({
      domain: input.domain,
      source: input.source,
      chromeProfile: input.chrome_profile,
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
    if (chatOf(ctx) && isBrowserEnabled()) assertAgentMayRead(profile, callerOf(ctx));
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
  browser_open_action,
  browser_profiles_action,
  browser_import_cookies_action,
  browser_status_action,
  browser_close_action,
];

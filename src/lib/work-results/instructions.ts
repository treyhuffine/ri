import { signedCliCommand } from '@/lib/utils/signed-cli-command';
import { getWorkResultCapabilities } from './capabilities';
import { resolveServerPort } from '@/lib/coordinator/harness-surface';
import { readAuthConfig } from '@/lib/auth/config-file';
import { SESSION_CREDENTIAL_HEADER, sessionCredential } from '@/lib/actions/session-credential';
import type { McpServerConfig } from '@agentex/agent';
import { APP_GUIDANCE_OPEN, USER_MESSAGE_FOLLOWS } from './guidance-markers';

/** A login shell keeps the server's pinned launcher, connected devices use their own CLI. */
export function handoffCliCommand(): string { return signedCliCommand(); }

/** Deliberate reporting, never automatic turn classification. Rides every producing turn. */
export function workResultSessionInstructions(cliCommand = handoffCliCommand()): string {
  if (!getWorkResultCapabilities().handoffsEnabled) return '';
  return [
    '# Handing off finished work',
    'When you finish work the person will check, use or decide on (a change, something you built, findings they asked for), hand it off before you end the turn: call get_handoff_context, then report_result, then end with your final message. Write that message as if there were no handoff: in plain English, what you did or found, what it means and what you need from them. Everything they must know goes in the message, and never point them to the handoff for it. The handoff shows under the message and adds ways to open, see, check and act on the work. Progress, questions, discussion and small confirmations stay ordinary chat. A handoff doesn\'t merge, ship or complete anything.',
    `Use the get_handoff_context MCP tool when attached, or run ${cliCommand} agent get_handoff_context.`,
  ].join('\n\n');
}

/** The method, loaded only at the handoff boundary. */
export function builtInHandoffInstructions(cliCommand = handoffCliCommand()): string {
  const capabilities = getWorkResultCapabilities();
  if (!capabilities.handoffsEnabled) return '';
  return [
    '# Handing off finished work',
    'The person reviews many chats. Your handoff is how they open, check and act on this one in a minute: their time is scarce, yours is not. It appears under your final message and never replaces it. Write the final message as if there were no handoff: in plain words, what changed for the person using it or what you found, what it means, and anything they must decide. Someone who reads only the message must know everything that matters, every finding and risk included. Never write "see the handoff" or "the details are in the handoff". The handoff adds the links, screenshots, calls, checks, buttons and the technical record.',
    [
      'Call report_result with:',
      '- title: one plain line saying what changed or what you found, in the person\'s terms. Lists and the handoff\'s own page show it. No IDs, branch names or file names.',
      '- body: two to five plain sentences for the handoff\'s own page: what changed for them, what it means, and anything they must decide. Write for someone who hasn\'t followed the work. Technical detail goes in details.',
      '- try_it: Verify the page yourself first. For the app configured in this chat, copy the preview object returned by get_handoff_context into try_it. Add an optional path such as /tasks?view=day. Ri starts the app and resolves the address for the viewer when they open it. Use this only when the configured app serves the work you checked. A null preview means there is no configured app here. For a standalone demo, upload one self-contained HTML file in attachments so Ri can open it without a server or public tunnel.',
      '- For a deployed site or another independently hosted app use {"kind":"url","label":"Open site","url":"https://..."}. Ri shows {"kind":"url","label":"Open locally","url":"http://localhost:<port>/<page>"} only on the host. Never depend on a command owned by this chat to keep a link alive. If a public link is requested, verify permission to share, start the app under an independent supervisor, reuse its tunnel or run beamd open <port> --as <short-name> -d --json, and use the returned URL. The -d flag keeps only the tunnel running. Check the actual local and public pages after the launching command exits.',
      `- attachments: screenshots of anything visual, cropped to what changed, the way the person will see it (desktop, and phone width when it matters). Capture them yourself. browser_read with mode screenshot returns an uploaded record, of a local app too, as a phone shows it once browser_act emulate says so. Upload a picture you made some other way with ${cliCommand} attachment upload <path>. Something that moves or takes several steps shows better as a short video: browser_record returns one the same way. Include returned records unchanged. Never put a local file path in attachments or links.`,
      '- calls: one to three choices you made without asking that the person might want otherwise, each in their terms with what it means for them: {"call":"A dropped plan step leaves its subagent unclaimed","why":"Instead of guessing its step. You may see an unclaimed subagent now and then."}. This is where they steer, so name the real judgment calls and leave out routine ones.',
      '- steps: checks only the person can make, like taste, their own accounts or a device you can\'t reach, each with what they should see: {"step":"Open a task and set Repeat to Weekly","expect":"Next: Mon Dec 1 appears under the date"}. Usually none or one. Never chores like merging or running an update, and never what you already verified.',
      '- checked: what you verified yourself, concretely: "Ran it and clicked through at desktop and phone width", "All 214 tests pass". Shown folded.',
      '- not_checked: what you couldn\'t verify. Be honest. Shown folded. When a gap matters enough to change what they do next, make it a decision instead.',
      '- next_step: the one thing you\'ll do when they say go, as {"label":"Merge PR #80","message":"Looks good. Merge PR #80."}. The label is the button and the message is sent to this chat as their reply. Leave it out when nothing comes next or when you send a decision.',
      '- decision: when they need to choose before you go on, as {"question":"Merge now, or run it live first?","options":[{"label":"Merge now","detail":"Tests cover every fix.","message":"Merge now.","recommended":true},{"label":"Run it live first","detail":"About 15 minutes, then I merge if it passes.","message":"Run it live first, then merge if it passes."}]}. Two to four options, each with what it means, and recommend one. Each option\'s message is sent as their reply. Ask the question in your final message too, with your recommendation: the card adds the buttons.',
      '- changes: for code in a personal Home, include every change you are delivering, across repositories and worktrees. For GitHub send {"repo":"owner/name","number":42,"branch":"feature","head_sha":"<full SHA>"}. For a local commit use the repo, folder name or linked folder alias, omit number and include base_sha as well. Ri verifies the commits and saves the diff for review. Leave unrelated PRs in links. Never publish just to enable review.',
      '- details: Markdown for the technical record: branch, commits, files, test counts, IDs.',
      '- links: other references such as the PR, a published package, a document or a dashboard, as {"kind":"url","label":"PR #80","url":"https://..."}. Ri adds this chat\'s PR with its live checks when you don\'t. A preview link {"kind":"preview","label":"Preview","preview_target_id":"..."} references an existing Ri preview. Never invent one.',
      '- request_id: a stable retry key. Retry unchanged intent with the same request_id.',
    ].join('\n'),
    'Findings, an audit or research take the same shape. The final message gives the verdict and every finding that matters, each in a sentence or two. Calls name the judgment calls behind it, steps say how to confirm the claims that matter, and details hold the evidence. Attach a long report as a file rather than pasting it into details.',
    'When the work changes after a handoff, hand off again with supersedes_id set to the earlier handoff. The earlier one folds to a line in the chat. Don\'t hand off progress, questions or small confirmations.',
    `Invoke ${cliCommand} agent report_result --input '<JSON object>', or --input @<json-file>, or use the results MCP when attached, with the same action names. get_result and list_results read saved handoffs. Saving a handoff doesn\'t accept, merge, ship or complete anything. When another agent already reviewed the work, record that review in independent_review with honest provenance.`,
    capabilities.aiReviewEnabled
      ? `Only when the person asks for an independent review, use request_result_review (request_id, result_id, optional focus/harness/model/variant/effort). When its answer says the findings come back to this chat, end your turn: say the review is running, and don't wait or poll. report_result_review records assigned or already completed review evidence. The CLI invocation is ${cliCommand} agent <action> --input '<JSON object>' or --input @<json-file>. Reviewers inspect the original request and the actual work, report concrete findings and limits, and may find no actionable issues. AI review never accepts, completes, merges, publishes or repairs work.`
      : '',
  ].filter(Boolean).join('\n\n');
}

/**
 * Current guidance rides the harness message too, including cached/resumed
 * sessions. `extra` adds other current rules to the same block, such as the
 * status line rule (src/lib/sessions/turn-status-instructions.ts).
 */
export function withWorkResultSessionInstructions(message: string, surfaceKind: string | null, extra: readonly string[] = []): string {
  if (surfaceKind === 'result_review') return message;
  const guidance = [workResultSessionInstructions(), ...extra].filter(Boolean).join('\n\n');
  return guidance ? `${APP_GUIDANCE_OPEN}\n${guidance}\n${USER_MESSAGE_FOLLOWS}\n${message}` : message;
}

export function workResultsMcpServer(sessionId: string, port = resolveServerPort()): McpServerConfig | null {
  const token = readAuthConfig()?.localToken;
  if (!token) return null;
  const credential = sessionCredential(sessionId, token);
  return {
    name: 'results',
    type: 'http',
    url: `http://localhost:${port}/api/home/results/mcp`,
    headers: { Authorization: `Bearer ${token}`, ...(credential ? { [SESSION_CREDENTIAL_HEADER]: credential } : {}) },
  };
}

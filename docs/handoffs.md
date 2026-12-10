# Handoffs: making finished work quick to check

Status: current design, revised December 29, 2026. It replaces the record-keeping surface of the durable results pilot ([spec](durable-results-spec.md), [pilot](durable-results-pilot.md), [personal](durable-results-personal.md)). Storage, actions, AI review and retention from those documents still apply.

## Why it changed

Handoffs shipped in October behind two switches that were off by default, and no Home ever turned them on. On November 30 they were turned on in the owner's Home. In five hours agents saved 81 handoffs across 25 chats, so agents do make them on their own (78 came from Codex, and most Claude chats that day were at their usage limit). The cards didn't help with checking the work:

- They were engineer reports. Most ran 1,000 to 4,000 characters and several ran 8,000 to 15,000, full of commit and deployment IDs.
- 17 of 81 had a screenshot. None of the 126 links was a link to try the work (97 were GitHub). None said how to check the work.
- Every handoff was followed by a final message that said the same thing again, shorter and usually better.
- The card was saved mid-turn, so it sat above the final message, and it rendered as a small loading box that then grew. Both moved the transcript.
- Nobody pressed Accept, Request changes or Dismiss. The person replied in the chat instead.

The instructions caused much of this. They told agents not to "create extra artifacts", called live previews unreliable, and never asked for plain language or for steps to check the work.

## What a person needs

Agents produce work faster than a person can check it, so the person's attention is the scarce part. Coming back to a finished chat, they need to answer one question: do I understand this well enough to let it go, or to redirect it?

The December 8 revision came from how the owner actually answered handoffs. In the first week (Dec 1 to 8, 696 handoffs), 78 asked to merge, land, deploy or publish. Of the 61 the owner answered, 16 replies were a plain go. Most of the other 45 were about understanding it ("tldr in plain english, what's next?", "What's Charts Worker?"), questioning a choice the agent made ("Do you think that was the right call?", "did you add that?"), or steering ("Remove this line too", "Same for api"). Almost none said a check failed, and **Didn't work** was never pressed. The next-step button was offered 196 times and never pressed, which the owner put down to a busy card where actions didn't look like buttons.

So a handoff is for understanding and steering first, checking second. In order:

1. Open it: the app running locally, a link that opens on any device, the PR and its live checks.
2. See it: screenshots.
3. The calls the agent made without asking, which is where the person steers.
4. The checks only the person can make, often none.
5. What happens next: one go step, or a decision between options.
6. What the agent verified and couldn't, and the technical record, behind one button.

## The design

**The final message is the answer, and the handoff never replaces it.** The handoff renders at the end of its turn, after the final message, whether the turn is live or done (`placeHandoffsLast` in `src/components/chat-ui/activity/transcript-grouping.ts`). A turn ends where the harness says it does (`turnEndIds`, from the stored `result` rows), not at the person's next message: an agent carries on by itself when a subagent or a timer comes back, and that work goes below the card rather than between it and its message. Its buttons stay live meanwhile, since nobody has answered it. In a chat it renders nothing until it has loaded, so it appears once at full size. Agents are told to write the final message as if there were no handoff, every finding and decision included, and never to point at the handoff for them. The card drops its headline and folds its body into the agent checks only when the turn's final message is at least as long as that body (`handoffSummaryInMessage`). A message that just points at the handoff keeps the summary on the card.

Why: the first instructions asked for "a short plain-English final message" and told agents not to repeat the handoff in it. Codex followed that literally. In the week of December 1, 271 of its 445 final messages were shorter than the handoff's own body, against 30 of 223 for Claude. On December 9 a Codex review of PR #138 ended with "Findings and regression evidence are in the handoff", and the owner had to ask "Tell me in the chat". Duplicating a summary costs a few lines. Hiding a finding costs a wrong merge.

**Actions stay visible.** One frame holds the links, files and sections. Thin dividers and short headings separate choices, personal checks and the decision. The footer uses the same system buttons as other chat cards. At widths below 470 px the footer stacks its buttons and the checks label shortens to a count. The card measures the space available in the chat, including beside a preview.

**The parts** are optional fields on `report_result`, stored together as `work_results.walkthrough` (JSON, so new parts need no migration): `try_it`, `calls`, `steps` (each with `expect`), `checked`, `not_checked`, `next_step` (`label` and the `message` sent as the person's reply), `decision` (`question` and two to four `options`, each with `label`, `detail`, `message` and at most one `recommended`) and `details`. Each renders only when present.

- **Links.** A local address (`isLocalAddress`) shows only when the page runs on that computer (`clientIsHost`). Elsewhere it's left out, and if it was the only way in the card says where it opens. The chat's PR shows its live checks when its head is the commit the handoff saved, and Ri adds the PR when the agent didn't link it.
- **Agent checks** sits beside the links. It expands to show the checks, anything the agent couldn't test, the summary, technical details and a link to the handoff on its own. With no checks the label is **Details**.
- **What the agent chose.** Each choice includes what it means and a **Change this** button to start a reply.
- **For you to check.** Each step shows what to expect, with **Didn't work** to start a reply. Multiple steps get numbers.
- **Your decision** uses a neutral header and a question followed by one system `ChoiceRow` per answer. The subtle surface uses 2.5% of the theme's track color at rest and the normal selected color on hover. The arrow signals that each option sends a reply immediately. The chat offers a single next step in the footer when there is no decision. Once the person has moved on, choices are read-only and the next step disappears.

**Reviews by another agent.** The card has no button for one (removed 2026-12-29: nobody pressed it, it didn't say which agent would look, and the findings opened on a page away from the chat). The person asks in the chat, and its agent calls `request_result_review` and ends its turn. **Whoever asked gets the answer:** when the review ends, Ri sends its findings, or why there are none, to the chat that asked, as a message its agent acts on (`returnReview` in `src/lib/db/work-result-runtime-queries.ts`, worded in `src/lib/work-results/review-words.ts`). The agent checks each finding, does what the person asked for, and its reply is what they read. Before 2026-12-29 the findings only landed on the card, so the agent polled for them or the person carried them over.

The message is saved in the transaction that ends the review and delivered like any message between chats (`src/lib/coordination/service.ts`), so a busy chat, a Hold or a restart delays it and nothing loses or repeats it. In the chat it's one line with who reviewed the work and **Read findings** (`review-line.tsx`). A cancelled review starts nobody. One that failed comes back with the error, and the agent asks once more. If a review of the same handoff failed before, it tells the person instead, so a reviewer that can't work isn't paid for again and again. When another chat gave this one the work, that assignment stays open until the review ends (`assignmentId` on the review), also when the review was already running and this chat only joined it, so the chat that's waiting gets the finished answer and not "waiting for the review". Cancelling the review tells an open assignment, which would otherwise wait forever. Team Homes don't send these messages yet, so there the findings stay on the card and the chat turns unread.

**Review before handoff** in the agent's settings requests one on every handoff. No chat asked for that one, so it starts no turn: an agent that fixed things would hand off again, get reviewed again, and go around. Its findings wait on the card.

On the card, the status sits above the footer with the harness, model and effort Ri started the reviewer with (`reviewerName`: the model really seen running wins, and no harness reports the effort it applied), and Cancel while it runs. **Read findings** opens the whole report there. **Ask to address it** starts a reply, for as long as this is the current handoff and unless this chat's agent asked for the review and so has the findings. A request that reused an earlier review shows that review (`currentReview`). The chat itself shows as working, then unread (docs/chat-lenses.md). It starts off because each review takes time and uses the person's plan. A reviewer can read the work and send its findings back without asking (`REVIEW_TOOLS` in `src/lib/runner/local-runner.ts`). It can't edit, and anything else it needs still asks.

**Reading saved ones.** Handoffs are read where you are, never on a page you leave for (`ResultsBrowser` in `src/components/results/`): a list of titles and times, newest first, and the one you pick with a way back. A chat's own are **Results** in its Tools, beside the chat, and links to a handoff in its messages open there too. Anywhere else they open in the Results window: **Saved results** in ⌘K, a task's **All results**. `ResultLink` picks the place, and stays a real link, so ⌘-click and pages without the window (`/results/<id>`, a task's own page) still work.

**One current handoff per chat.** A handoff saved with `supersedes_id` records it on its chat event (`raw.supersedesId`), so the transcript folds the replaced one to a line before any card loads. Older events without that field fold once their saved successor is known.

**What agents are told** lives in `src/lib/work-results/instructions.ts`. Every turn carries a short rule. `get_handoff_context` returns the method: spend agent effort to make the check cheap, check the work and offer a preview that can reopen after the chat finishes, crop screenshots to what changed, name the real judgment calls, keep person checks to what only the person can do, fold the rest, and ask a decision as buttons instead of in the final message.

### Opening a preview after the chat finishes

For a live app, `get_handoff_context` offers a preview when the producing chat has an active execution here and its agent has a start command. The agent copies that object into `try_it` with an optional root-relative page, query and fragment. The save transaction binds `current` to the execution's default preview target after checking for retries. Saving reserves no port and starts no process. A signed producer can only link its own preview targets.

The person's click goes through the normal Preview permission checks and supervisor. The viewer chooses local or remote. A remote viewer needs a configured provider or a manual URL. Ri verifies the local listener before asking Beamd for a tunnel. The open preview keeps the app warm through status reads. Idle eviction can stop the app and close its matching tunnel. Reopening the handoff resolves both again. A raw URL has no such lifecycle. The live app follows the current files and requires the original execution and folder.

For a standalone HTML demo, save the file as an attachment. The handoff opens that copy in the shared viewer (below) through the sandboxed HTML route after checking membership on the result. Normal downloads and plain text reads stay unchanged. Forwarded team files keep the team relay's script restrictions.

### Nothing opens inside the card

A picture, a PDF and saved HTML open in the chat's file viewer: beside the chat as a tab, or large, wherever files last opened ("Files beside the chat" in [chat-sessions.md](chat-sessions.md)). `ArtifactButton` is the saved HTML's button, with the same corner icon as a file's card and pressed while its file is in sight. It is one of the files Previous and Next move through, after the screenshots.

The live app opens in its chat's **Preview** tab, the one place a chat's app is shown, at the page the handoff saved. In the chat (or its Results) the button asks the tools beside it (`requestAppPreview` in `view-request.ts`). From anywhere else (the Results window, a handoff's own address, an agent's main chat) it goes to the chat first. The click is what starts the app: `openApp` in `use-preview-controller.ts` starts it only when it isn't up, so asking again keeps what the person was doing in it, and coming back to the tab later never starts it. A chat that was archived reopens first, and the ask waits for its folder and setup.

The first version put HTML in a frame inside the card, 65% of the screen tall, and the live app in one 320 px tall. The frame scrolled inside the chat's own scroll, so the wheel moved one or the other depending on where the pointer was, the chat's own controls sat over the page, and the top of the demo read as more of the card. The owner couldn't tell what they were looking at (December 29).

The second version gave the live app a view of its own among the chat's files (same day, never released). A review found it was a weaker copy of Preview: its sandbox had no origin, so a Vite app drew a blank page, it started the app again whenever its view came back, and moving it between beside and large reloaded it. One place for the app removed all three.

**On by default.** `handoffsEnabled` and `aiReviewEnabled` are on unless set to `false` (`src/lib/work-results/capabilities.ts`). The switches in Settings, General remain as the way to turn them off.

## Next

The final message, the status line and the handoff still overlap at the end of a turn. Since the next step and decision are structured, they could later answer from the needs-you list or a notification without opening the chat. The status line and the handoff could then become one record per turn, shown as a row in lists and as this card in the chat.

## Removed

The card's Accept, Dismiss, Request changes, Update handoff, Accept and complete, reviewer picker, review focus field, "Saved by" line and provenance block, and the per-message Save as handoff and Prepare handoff buttons. The client code behind them (`result-feedback.tsx`, `result-completion-action.tsx`, `completion-retry.ts`, `output-handoff-actions.tsx` and their hooks) is deleted. The server routes and tables for decisions, completion and preparing a handoff remain, so earlier decisions stay readable on a handoff's page, with feedback delivery retry. Removing those routes is a separate cleanup.

On December 8 the card's ⋯ menu went too. Its page link moved under **Show details**, and **Review with AI** became the review button on the card. Hover-only **Didn't work** became a visible button, and the empty circles for what wasn't checked became a plain list under **Show details**.

The December 17 update removes nested panels and the uppercase yellow label. **Your decision** stays visible in the same style as a chat question. The review button stays at the bottom, separate from checks that have already run.

## Checking it

- Gallery: the **Handoffs** example has five states: a change to check, a decision for you, findings, replaced by a newer one, and its own page.
- Tests: `transcript-grouping.test.ts` (placement, fold, next step, offer), `result-renderer.test.ts` (card contents by placement), `handoff-card.browser.test.ts` (phone wrapping, footer actions, decision fill and hover, saved HTML beside the chat and large, where the live app opens), `open-app.browser.test.ts` (the click starts the app once, at its page, after a stop from another device, and once a reopening chat is ready), `results-browser.browser.test.ts` (reading saved ones in place), `result-actions.test.ts` (saving the parts, conflicts, refused links, replaced events), `capabilities.test.ts` and `adapter.instructions.test.ts` (on by default, guidance delivery).

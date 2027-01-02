# Shared chat interfaces

Ri's built-in interactive chat components live here. Main chat, focused chats,
execution transcripts, entity views and the gallery import the same components.
Import the component you need directly from its family, for example:

```tsx
import { EmailComposer } from '@/components/chat-ui/email/email-composer';
import { MessageFileChip } from '@/components/chat-ui/artifacts/message-file-chip';
import { PendingInputArea } from '@/components/chat-ui/pending-input-area';
```

| Family | Components and responsibility |
| --- | --- |
| `chat-transcript.tsx` | Common event grouping, paging, scroll anchoring and subagent navigation. Personal and team adapters provide data and attribution slots. |
| `chat-composer.tsx` | Common composer layout around `ChatInputEditor` and contextual actions. Transport, receipts and allowed tools stay in their adapters. |
| `add-menu/` | The composer's +: files and photos, tasks, notes, available agents and skills before and after launch. Existing chats also offer connectors, schedules, linked folders, apps and plugins where supported |
| `app-prompts/` | A personal app's prompts in the `/` menu: the small form for a prompt's arguments, and the picker that puts the app's text in the draft unsent |
| `chat-capabilities.tsx` | Explicit delivery and result interactions, without enabling personal endpoints in a team transcript. |
| `chat-menu.tsx` | A chat's ⋯ menu: coordination preferences (personal chats) and Restart chat for whoever may stop it, personal or shared |
| `chat-recovery.tsx` | The inline reason and Restart chat, shown only while a chat is blocked on a harness that hasn't confirmed it stopped |
| `email/` | Shared email draft editor and delivery receipt |
| `questions/` | Structured questions, answer choices and free-form answers |
| `permissions/` | Tool permission requests and their input preview |
| `approvals/` | Account action approvals and account access requests |
| `references/` | Pull request links in the transcript and task, note, scratchpad, team record and app-source reference chips (`docs/team-links.md`) |
| `artifacts/` | Files, images, HTML previews, the preview provider (large or beside the chat) and file diffs |
| `turn-changes/` | What changed in a chat's folders during each turn, the restore preview, its line in the chat and settling one that didn't finish (`docs/turn-changes-and-restore.md`) |
| `forks/` | Changing a message where it is so the chat goes on from it, the Edited mark that opens what it replaced, Fork from here, and the line in a forked chat between the messages it starts with and its own (`docs/forking-chats.md`) |
| `edits/` | Entity change chips, comparison dialogs, undo and history controls |
| `handoffs/` | Saved handoff rendering, feedback, review and presentation helpers |
| `activity/` | Transcript events, grouped activity and background task displays |
| `messages/` | Agent response markup, copy controls, linked chat origins and sent receipts, voice indicators |
| `model-picker/` | The model menu: favorites and recent models, every provider's catalog, effort, variants and speed (`docs/model-menu.md`) |
| `queue/` | The message queue above the message box: messages written while a chat works, with Send now, Edit and Delete (`docs/message-queue.md`) |
| `gallery/` | The catalog, gallery page and isolated preview fixtures |

`PendingInputArea` is the small shared wrapper that selects a question or
permission card from the current pending requests. The cards own their separate
UI state and use the existing pending-input hooks.

The + has one row for files on every device. A phone's own sheet asks whether
to take a photo, pick one or browse files, so Ri never asks that first. Tasks,
Notes, Agents and Connectors open the `@` menu narrowed to that kind, by typing
its prefix (`@task:`) for you, so there is no second picker. Connectors stay one
row rather than one per account, since a Home can hold dozens of accounts.
Skills opens the `/` menu at the start of the message and keeps what is already
written as the skill's input. Typing `/` opens the same picker at the start of
any line or after whitespace inline, inserting the selected skill where it was
typed. Selections use `[[skill:<name>]]` markers through drafts and the queue.
The runner loads them for the harness on its own device. Sent messages display
their slash names as plain text. Plain slash text does not become a selection.

New chat uses the same `ComposerMentionRows` as an existing chat. Task and note
searches use the shared reference picker, with the selected agent's work first,
without creating a chat. These are references added to the message. The launcher's
separate Start from controls choose a task to work on, a PR or branch to fork,
or a chat to continue. Connector and app sources need a chat ID, so their rows
appear once the chat exists. Scheduling, linked-folder setup and plugin setup
remain with the existing chat's contextual actions.

Message copy buttons stay visible on touch devices and devices without hover.
Coarse pointers get a 44 px tap target. With a mouse, user-message copy buttons
appear on row hover or button focus, while agent-message copy buttons stay
visible. These controls are shared across chat surfaces.

Active collaboration and incoming pause appear inside the composer card, above
the editor. The status, linked chat and pause action share its border and width.
Idle chats have no status row. Pending outgoing approvals stay above the editor until decided, independently of transcript paging, and are also actionable in the chat menu. Approve, Always and Decline use the same human-only decision endpoint. Standing preferences remain in the chat menu.
The coordination gallery uses this same composition, including long chat titles.

Restart chat lives in the chat menu, never as a row on a working chat. When a
previous harness hasn't confirmed it stopped, the next send retries that check
by itself and goes on once it holds. Until then the composer shows the reason
and Restart chat, which runs the same check on demand. A failed message offers
Retry, not Restart.

## Boundaries

Component-specific presentation helpers and their tests stay beside the
components. Shared data hooks remain in `src/hooks/`, domain operations in
`src/lib/`, and schema-derived types in `src/db/types.ts`.

Chat/session orchestration and page layouts stay in `src/components/chat/` and
`src/components/executions/`. Results list pages and placement controls stay in
`src/components/results/`. Generic UI primitives remain in `src/components/ui/`
and installed AI Elements remain in `src/components/ai-elements/`.

`ExecutionTranscript` is the personal data adapter. Team chats consume the same
`ChatTranscript`, adding member authors and serialized-turn status around its
events. Team history omits provider raw payloads. AI off keeps that history
readable. Both composers use `ChatInputEditor`. The retained legacy tool-only
team runtime has an explicit attachment capability of false until its replacement
execution environment is qualified. This extraction alone does not enable that
replacement runtime.

Connected app view hosts remain in `src/components/mcp-apps/`, the app companion
beside a chat and the Apps library in `src/components/apps/`, and their shared
host in `packages/mcp-apps-host/`. The gallery imports their actual UI and labels
its origin and requirements. No connected app or account is required to explore
those fictional examples.

## Adding a chat interface

1. Add the reusable component and any presentation helpers under its family.
2. Import it from the chat or feature surface that displays it.
3. Add an entry to `gallery/catalog.ts` with its source paths, origin,
   requirements and meaningful states.
4. Reuse that component in `gallery/preview.tsx` with fictional data and local
   operations. Keep live APIs out of the preview.

See [the gallery documentation](../../../docs/chat-ui-gallery.md) for the
preview architecture and verification commands.

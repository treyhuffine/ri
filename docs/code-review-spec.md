# Code review

A person can open a GitHub pull request across agents, understand the work and decide what to do without hunting for its chat. This is a personal Home surface. The account is the active github.com account in GitHub CLI on the Home computer. No team member procedures, separate service, webhook, or new background worker.

## Navigation and presentation

- The sidebar, command palette and `?codeReview=1` select the native review tool on the active execution, agent or Home. A chat with no tools of its own (a main chat, for one) opens Home's, so a click never does nothing. On Home, More can open it in either column. The phone uses its normal full-width navigation. Only review and merge confirmations use dialogs.
- Use the system Field, ChoiceRow, StatusBadge, SegmentedRoot and panels, IconButton, Button, MenuAction, NativeSelect and TextArea. Under 900 px of panel width the list gives way to the selected PR. A known chat PR seeds the selection: while the chat's PR is still being looked up, nothing is picked from the list. Hidden tabs pause polling.
- Show requests needing a review before the person's own work. Keep selection stable across polling. Search the loaded lists locally. A pasted github.com PR permalink is a separate destination, even outside the list.
- Summary presents external Markdown without Ri entity actions or automatic external images. Show the account, PR state, author, branches, review decision, reviewers, checks, labels, related chats and handoff links. Changes reuses the execution viewer for local before and after blobs.
- **Add to chat** restores and focuses the current chat and adds a removable reference to its existing draft. It never sends or redirects to the author. The menu can open the regular launcher with a removable PR link and a matching agent.
- Messages and handoffs keep their own pull request links. The mixed `@` menu shows up to three relevant pull requests from this chat. The `@#` picker searches GitHub issues and pull requests, including finished work. A mention never links a chat automatically.

## Read path

The personal tRPC router and the read actions share the operations in `src/lib/server/operations/code-review.ts`. The local CLI and signed Home chats can call `list_pull_requests` and `get_pull_request`. External content clients and team callers cannot. Only the viewing client gets the write controls.

On open, read the saved snapshot and refresh in parallel. Under a single account, search GraphQL for open PRs authored by the viewer and open review requests in parallel, paging each to GitHub's search limit of 1,000. A failed search leaves the previous membership intact. An organization that requires SSO, or an IP allow list, hides its PRs from a token not authorized for it: GitHub answers with a null node and an error for each, so keep the rest and fail only on other errors. Refresh on focus and every two minutes while mounted. The list omits the expensive per-commit check tree. Retain known check state for the same head.

Read the REST pull with its last ETag. GitHub CLI reports a 304 as a nonzero exit. Reuse the snapshot on 304 but still read the latest reviews, permissions, mergeability and checks from GraphQL. Reject inconsistent base and head pairs. Read up to 100 current review entries and 100 check contexts. Poll every 30 seconds while pending. Refresh after review actions, push and merge. Requests in flight are shared per Home, never across a write: a read asked for after a review, comment or merge starts fresh. The saved snapshot remains visible on transient failures.

## Storage and provenance

- Migration 0052 adds two empty tables. No migration reads or rewrites existing rows.
- `pull_requests` is disposable. Its ID combines the account, lowercase owner/repository and PR number. Store the list projection, section, detail JSON, version tag and fetch time. Detail payloads stay out of inbox reads. Clear stale details on a new head or base commit, not on other activity: a comment or label moves the update time without changing the code, and the ETag already brings fresh details. Prune out-of-list entries after 30 days.
- `pull_request_chats` is independent of the cache. Capture successful creation tool outputs and PR links on handoff writes. Join by owner, repository and number, independent of branch renames. Existing handoffs are indexed lazily in batches of 50 once per process and Home. Never walk old chat events. Look up the creating call through the existing tool call index. Also show chats launched or linked by PR number for a verified matching agent repository.
- A short-lived lookup resolves local agent folders by their GitHub origin. Compare the base and head commit IDs through their merge base. If needed, fetch objects without updating branches, submodules or FETCH_HEAD. No checkout or working files. Clients select a file by its path in this list, and Git only sees the list's own entry. A position would point at another file whenever the list is rebuilt in a different order. Read selected text blobs up to 1 MiB each.
- Fall back to GitHub's paged files endpoint and verify the PR revisions after reading. Show omissions and a link for abbreviated patches. Keep only six comparisons in process memory, keyed by Home, viewer, repository, PR and both commits. No diff data in SQLite. A selected local file also gets a three-line context patch. Both the unified view and the split viewer use the same hunk line numbers.

## Writes and boundaries

The confirmation captures both commit IDs. Verify the account, PR state and revisions again before a write. Bind the review to the head commit and pass the head SHA to the merge endpoint. Mark ready and Convert to draft use GitHub's PR node ID after the same preflight. Reviewers, teams and labels change with the PR, not its code, so they need no pinned revision: the account must match and the live PR must be open and updatable, then the change goes straight to GitHub without a dialog. The pickers list GitHub's suggested reviewers, then assignable users, and the repository's labels, read when a picker opens. The author's avatar comes only from GitHub's own avatar host, so no third party sees when someone opens a review. Other people show their initial. GitHub enforces repository rules. Never delete the branch or automatically retry a submission.

Read the paginated issue comments, submitted review bodies and review comments on demand. Group replies under their root, label outdated lines, and refresh once a minute while Comments or Changes is open. The discussion stays in client memory, and so do unsent comments, for as long as the window is open. The separate Post on GitHub action targets a conversation, a specific line on the pinned commit, or the root of a line thread. GitHub checks line validity and permissions. A changed revision rejects the write. Keep private chat drafts out of this path.

Run `pnpm test src/lib/github/review src/components/code-review` for storage, Git, simulated GitHub writes and browser coverage. Browser tests use a synthetic account and the real system CSS. Set `REVIEW_SCREENSHOTS` to an existing output folder to capture the views.

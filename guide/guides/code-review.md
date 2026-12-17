---
title: Code review
description: Read GitHub pull requests, see what changed and ask the chat that did the work.
---

Open **Code review** in the sidebar of your personal Home. On a phone, open **More**, then **Code review**. You can also search for **Open code review**.

Ri uses the GitHub account signed in on your Home computer. If it asks you to sign in, install [GitHub CLI](https://cli.github.com/) there and run `gh auth login`. Check the account name below the list.

## Find a pull request

**Needs my review** comes first. **Authored by me** shows your open pull requests, including drafts. Search by title, repository, author, branch or number. You can also paste a GitHub pull request link and press Enter, even for one outside those lists.

Ri shows a saved copy while it checks GitHub. Use **Refresh pull requests** to check the list again or **Refresh pull request** to check the one you're reading. On a phone, use the three dots for refresh, copy link and **Open on GitHub**.

## See what changed

**Summary** shows the description, branches, reviewers, checks and labels. Under **In Ri**, open a linked [chat or handoff](/docs/concepts/chats) to see the work behind the change.

**Changes** compares the proposed code with the point where it branched off. Pick a file or use the arrows to move between files. Ri uses the agent's local repository when it can, without switching branches or touching your edits. Otherwise it shows the patch from GitHub. GitHub can shorten large patches and omit binary files.

## Ask a question or leave a review

To ask privately, use **Ask about this pull request**. When Ri can send the question to a linked chat, it shows you the chat's name first. Otherwise it opens a new chat with the link attached. Choose the agent if Ri hasn't found a matching folder.

**Review** opens a form for a comment or a request for changes on GitHub. You can also **Approve** someone else's work. **Mark ready** takes a draft out of draft, and **Merge** lets you choose a method the repository allows. Each action asks you to confirm. If the code changed while you were reviewing it, refresh and check the changes again.

For comments on individual lines, open the pull request on GitHub.

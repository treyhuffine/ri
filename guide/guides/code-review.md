---
title: Code review
description: Review GitHub changes beside your chat, ask the agent privately, and post comments on GitHub.
---

Open **Code review** from the sidebar of your personal Home or search for **Open code review**. The pull request opens beside your chat. You can also find it under **Tools** in a chat, in an agent's tools, or under **More** in a Home panel. On a phone, use **More** on Home, **Tools** in a chat, or **PRs** on an agent.

Ri uses the GitHub account signed in on your Home computer. If it asks you to sign in, install [GitHub CLI](https://cli.github.com/) there and run `gh auth login`. Check the account name below the list.

Click a GitHub pull request link in a chat to open it in Code review. On a phone the review opens full screen. To open these links on GitHub instead, choose **Settings**, **General**, **Pull request links in chat**. This setting applies to this browser. Command-click or Ctrl-click opens GitHub for just that link. Links to specific files, checks, and comments still take you to the right spot on GitHub.

## Find a pull request

Beside a chat, the list starts with **This chat**: the pull requests it created or handed off. Beside an agent it's **This agent**, with those from all its chats. Choose **Show all pull requests** for the rest. **Code review** in the sidebar always opens the full list.

A chat with a known pull request can open it directly. Use the back arrow in a narrow panel to see the list. Leave a chat with a pull request open, and it's still open when you come back.

In the full list, **Needs my review** comes first. **Authored by me** shows your open pull requests, including drafts. Search by title, repository, author, branch, or number. You can also paste a GitHub pull request link and press Enter, even for one outside those lists.

Ri shows a saved copy while it checks GitHub. Use **Refresh pull requests** to check the list again. The three dots on a pull request let you refresh it, copy its link, or open it on GitHub.

## Work on several changes

Open a pull request from a message or a handoff. To bring it up again, type `@` in your message. **Pull requests in this chat** suggests up to three. Search by number, title, branch, or repository. Type `@#` for the full list, including issues and finished work.

Pick more than one to ask the agent to compare them. Each reference includes the repository, so even two pull requests with the same number stay distinct.

A handoff can save changes from several repositories. Each has a short commit ID. **Local** opens a saved diff for a commit on your computer. You can have it reviewed without publishing anything. A review of the handoff covers those saved diffs, including after a branch moves. Uncommitted edits are outside that review.

Open a pull request from the handoff to see its current status. If the changes differ, Ri pauses GitHub actions until you choose **Review current changes**. Check the new diff before you approve or merge.

## Ask the agent privately

Choose **Add to chat** in Code review to put the pull request in your current draft. You can ask a question or give instructions. You decide when to send the message. It stays in Ri.

To start a separate chat, choose **New chat with this pull request** under the three dots. To see the work behind the change, open a linked [chat or handoff](/docs/concepts/chats) under **In Ri** on the summary.

## Leave a comment on GitHub

**Summary** shows the description, branches, reviewers, checks, and labels. If you can change the pull request, the plus beside **Reviewers** asks someone to review it, with GitHub's suggestions first, and the plus beside **Labels** adds or removes labels. These go straight to GitHub, the way they do there. **Comments** shows the discussion, reviews, and line threads. Write a general comment there or choose **Reply** under a line thread. **Post on GitHub** shares it with people who can read the pull request.

**Changes** shows every changed file in one scroll, each under its own header with the lines it adds and removes. On a wide panel the files are listed beside the changes, so you can jump to one, and on a narrow one they're in a menu at the top. A file you've finished with can be hidden from its header. A very large file, like a lockfile, starts hidden, and its header says how many lines it changes.

To comment on one line, find it in **Changes** and choose the plus beside it. Check the filename and line number before posting. If new code arrives after you pick the line, Ri asks you to check the new version first. Removed lines use the old file's numbers. Added lines use the new file's numbers.

Ri compares committed code without switching branches or touching your edits. With a local copy you can switch between a unified diff and a side-by-side view. Otherwise Ri shows the patch from GitHub. GitHub can shorten large patches and omit binary files.

## Review and merge

**Review** opens a form for a review comment or a request for changes. You can also **Approve** someone else's work. On a phone, choose **Approve** under **Review**. **Mark ready** takes a draft out of draft, and **Convert to draft**, in the menu beside **Add to chat**, puts it back. **Merge** lets you choose a method the repository allows. Each action asks you to confirm. Before a merge, Ri tells you if checks failed or are still running, or if a reviewer asked for changes. If that happens after you open the form, Ri stops and tells you, and you decide whether to merge anyway. If the code changed while you were reviewing it, refresh and check the changes again.

To leave the waiting to Ri, ask a chat to [watch the pull request](/docs/concepts/chats#have-a-chat-watch-a-pull-request). It can fix failing checks, merge once they pass, or just tell you when it's ready.

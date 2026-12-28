import type { IssueMentionItem, PrMentionItem } from './types'

/**
 * Format a PR reference as the single-line context string the agent
 * sees. The PR chip's serializer calls this directly from its attrs
 * (`chat-input-editor.tsx`), so the agent receives title + URL + branch
 * context without an extra `gh pr view` round-trip.
 *
 *   PR chip for #193
 *     →
 *   "PR #193 \"Add SEO footer\" (head: codex/seo-footer, base: main,
 *     state: OPEN) https://github.com/owner/repo/pull/193"
 *
 * Both the mention menu and Code review add this chip. A number typed
 * as plain text stays exactly as typed.
 */
export function formatPrRef(pr: PrMentionItem): string {
  if (pr.state === 'UNKNOWN') return pr.url
  const draft = pr.isDraft ? ', draft' : ''
  return `PR #${pr.number} "${pr.title}" (head: ${pr.headRefName}, base: ${pr.baseRefName}, state: ${pr.state}${draft}) ${pr.url}`
}

/**
 * The same single line for an issue picked from `@#`. An issue has no
 * branches, so it carries its state and link, which is what the agent needs
 * to open it with `gh issue view`.
 *
 *   "Issue #412 \"Login loops on Safari\" (state: OPEN)
 *     https://github.com/owner/repo/issues/412"
 */
export function formatIssueRef(issue: IssueMentionItem): string {
  return `Issue #${issue.number} "${issue.title}" (state: ${issue.state}) ${issue.url}`
}

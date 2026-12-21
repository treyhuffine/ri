import { extractPullRequestUrl, type PrRef } from '@/lib/executions/pr-link'
import type { PrMentionItem } from './types'

type ChatPull = Pick<PrRef, 'repo' | 'number'>

/** Keep full repository identity even when two repositories use the same number. */
export function chatPullMentions(list: PrMentionItem[], changes: ChatPull[], linked?: string): PrMentionItem[] {
  const byUrl = new Map(list.map(item => [item.url.toLowerCase(), item]))
  const current = extractPullRequestUrl(linked)
  const rows = current ? [current, ...changes] : changes
  for (const { repo, number } of rows) {
    if (!number || !/^[\w-]+\/[\w.-]+$/.test(repo) || /\/\.{1,2}$/.test(repo)) continue
    const url = 'https://github.com/' + repo + '/pull/' + number
    const key = url.toLowerCase()
    const live = byUrl.get(key)
    if (live) {
      byUrl.set(key, { ...live, chatRepo: repo })
    } else {
      byUrl.set(key, {
        number, url, chatRepo: repo, title: 'Pull request',
        headRefName: '', baseRefName: '',
        state: 'UNKNOWN', isDraft: false, updatedAt: '',
      })
    }
  }
  return [...byUrl.values()]
}

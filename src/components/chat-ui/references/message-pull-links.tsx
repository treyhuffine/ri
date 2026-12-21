import type { ReactNode } from 'react';
import { InlineAction } from '@/components/system/inline-action';
import { Tip } from '@/components/ui/tip';
import { extractPullRequestUrl } from '@/lib/executions/pr-link';

// Only collapse the exact prefix written by formatPrRef for this number.
// A pasted URL still works. Leave file and comment destinations intact.
const context = /\bPR #(\d+) "([^\n]{1,300}?)" \(head: \S+, base: \S+, state: (?:OPEN|MERGED|CLOSED)(?:, draft)?\) $/;
const link = /\bhttps?:\/\/github\.com\/[\w-]+\/[\w.-]+\/pull\/\d+\b(?:[/?#][^\s<>"']*)?/gi;

export function MessagePullLinks({ text }: { text: string }) {
  if (!text.includes('/pull/')) return text;
  const nodes: ReactNode[] = [];
  let start = 0;
  for (const match of text.matchAll(link)) {
    const href = match[0].replace(/[.,;:!?)\]]+$/, '');
    const ref = extractPullRequestUrl(href);
    if (!ref) continue;
    const before = text.slice(start, match.index);
    const deep = href.replace(/^http:/, 'https:').replace(/\/$/, '') !== ref.url;
    const meta = !deep && before.match(context);
    const chip = meta && Number(meta[1]) === ref.number ? meta : null;
    nodes.push(chip ? before.slice(0, chip.index) : before);
    nodes.push(
      <Tip key={match.index} label={chip?.[2] ?? href} onlyWhenTextHidden={deep}>
        <InlineAction asChild appearance={deep ? 'link' : 'chip'} bubble>
          <a data-chat-links="" href={href} target="_blank" rel="noopener noreferrer">
            {deep ? href : ref.repo + '#' + ref.number}
          </a>
        </InlineAction>
      </Tip>,
    );
    start = match.index + href.length;
  }
  // The message bubble lays out its direct children in a column.
  return nodes.length ? <span className="min-w-0 wrap-anywhere">{nodes}{text.slice(start)}</span> : text;
}

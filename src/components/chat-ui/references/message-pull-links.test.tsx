import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { formatPrRef } from '@/components/chat/editor/github-refs/format';
import { TipProvider } from '@/components/ui/tip';
import { MessagePullLinks } from './message-pull-links';

function render(text: string) {
  return renderToStaticMarkup(<TipProvider><MessagePullLinks text={text} /></TipProvider>);
}

describe('pull requests in a sent message', () => {
  const url = 'https://github.com/example/calendar/pull/7';
  const other = 'https://github.com/example/site/pull/7';
  const chip = formatPrRef({
    number: 7, title: 'Remember "Friday"', headRefName: 'date', baseRefName: 'main',
    state: 'OPEN', isDraft: true, url, updatedAt: '',
  });

  it('shows the repository on each clickable chip and preserves the surrounding words', () => {
    const html = render('Compare ' + chip + ' with ' + other + '.');
    expect(html).toContain('href="' + url + '"');
    expect(html).toContain('href="' + other + '"');
    expect(html.replace(/<[^>]*>/g, '')).toBe('Compare example/calendar#7 with example/site#7.');
    expect(html).not.toContain('head:');
  });

  it('preserves deep links and never hides a mismatched label', () => {
    const deep = url + '/files#diff-a';
    const html = render('Review (' + deep + ') and ' + chip.replace('PR #7', 'PR #9'));
    expect(html).toContain('href="' + deep + '"');
    expect(html).toContain('PR #9');
    expect(render('Issue #7 and https://github.com/example/../pull/7')).not.toContain('<a ');
  });
});

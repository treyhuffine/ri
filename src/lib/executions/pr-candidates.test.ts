import { describe, expect, it } from 'vitest';
import { extractPrCandidates, recentPrCandidates } from './pr-candidates';

const ref = (number: number, repo: string | null = null) => ({ number, repo });

describe('PR candidate text', () => {
  it.each(['#123', 'PR #123', 'pr#123', 'Pr 123', 'PR123', 'pull request #123', 'Pull Request 123'])('recognizes %s', text => {
    expect(extractPrCandidates(`Review ${text}, please.`)).toEqual([ref(123)]);
  });
  it('preserves an explicit repository and strips URL suffixes', () => {
    expect(extractPrCandidates('See [PR](https://github.com/Owner/Repo/pull/123/files?diff=split).')).toEqual([ref(123, 'owner/repo')]);
  });
  it.each(['https://github.com/o/r/issues/123', 'https://example.com/#123', 'https://github.com/o/r/pull/123abc', 'color#123', '##123', '#123abc', '#0', 'PR 9007199254740992'])('does not treat %s as a PR', text => {
    expect(extractPrCandidates(text)).toEqual([]);
  });
});

describe('recent chat references', () => {
  const user = (content: string) => ({ role: 'user', source: 'user', content });
  it('ignores tool output, thinking, and system messages', () => {
    expect(recentPrCandidates([
      user('review pr 123'),
      { role: 'tool', source: 'tool', content: '#456' },
      { role: 'assistant', source: 'thinking', content: '#789' },
      { role: 'user', source: 'system', content: '#999' },
    ])).toEqual([ref(123)]);
  });
  it('uses the newest three distinct references, with agent replies included', () => {
    expect(recentPrCandidates([user('#1 #2 #3'), { role: 'assistant', source: 'agent', content: 'PR #3 and #4' }])).toEqual([ref(4), ref(3), ref(2)]);
  });
  it('can count only GitHub links, so bare numbers after a link don\'t hide it', () => {
    const chat = [user('https://github.com/o/web/pull/7'), user('see #12'), user('#13'), user('PR 14')];
    expect(recentPrCandidates(chat)).toEqual([ref(14), ref(13), ref(12)]);
    expect(recentPrCandidates(chat, { links: true })).toEqual([ref(7, 'o/web')]);
  });
  it('keeps a foreign URL separate from a repository-local number', () => {
    expect(recentPrCandidates([user('#123 https://github.com/foreign/repo/pull/123')])).toEqual([ref(123, 'foreign/repo'), ref(123)]);
  });
  it('does not scan older pages or unbounded message bodies', () => {
    expect(recentPrCandidates([user('#123'), ...Array.from({ length: 200 }, () => user('hello'))])).toEqual([]);
    expect(recentPrCandidates([user('#123' + ' '.repeat(16_000))])).toEqual([]);
  });
});

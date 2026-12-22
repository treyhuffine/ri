import { describe, expect, it } from 'vitest';
import type { ProviderId } from '@/lib/harness/options';
import { firstView, pickerSections, rowKey, searchRows, type PickerRow } from './picker-sections';

const row = (harness: ProviderId, id: string, extra: Partial<PickerRow> = {}, model: Partial<PickerRow['model']> = {}): PickerRow =>
  ({ harness, model: { id, label: id, ...model }, listed: true, usedAt: null, ...extra });
const favorite = (key: string) => { const [harness, modelId] = key.split(':'); return { harness: harness as ProviderId, modelId }; };
const lists = (sections: ReturnType<typeof pickerSections>) => Object.fromEntries(sections.map(section => [section.heading, section.rows.map(rowKey)]));

const rows = [
  row('codex', 'sol', { usedAt: 30, current: true }),
  row('codex', 'astra', { usedAt: 50 }),
  row('codex', 'terra', { listed: false }),
  row('claude', 'opus', { usedAt: 40 }),
  row('claude', 'haiku'),
  row('claude', 'retired', {}, { availability: 'unavailable' }),
  row('opencode', 'grok', { listed: false }, { providerName: 'xAI' }),
  row('opencode', 'gpt', { listed: false }, { providerName: 'OpenAI' }),
  row('opencode', 'mini', { listed: false }, { providerName: 'OpenAI' }),
];

describe('the first list', () => {
  it('puts favorites in the order they were starred, then the rest of what was used, newest first', () => {
    expect(lists(pickerSections(rows, [favorite('claude:opus'), favorite('codex:sol')], 'quick'))).toEqual({
      Favorites: ['claude:opus', 'codex:sol'], Recent: ['codex:astra'],
    });
  });

  it('keeps the current model even when it was never used', () => {
    const fresh = [row('claude', 'haiku', { current: true }), ...rows.map(item => ({ ...item, current: false }))];
    expect(lists(pickerSections(fresh, [], 'quick')).Recent).toEqual(['claude:haiku', 'codex:astra', 'claude:opus', 'codex:sol']);
  });

  it('starts on everything when nothing is starred or used yet', () => {
    const unused = rows.map(item => ({ ...item, usedAt: null }));
    expect(firstView(unused, [])).toBe('all');
    expect(firstView(unused, [favorite('claude:opus')])).toBe('quick');
    expect(firstView(rows, [])).toBe('quick');
  });
});

describe('the longer lists', () => {
  it('shows the models kept in the menu under each provider and counts the rest', () => {
    const sections = pickerSections(rows, [], 'all');
    expect(lists(sections)).toEqual({ Codex: ['codex:sol', 'codex:astra'], 'Claude Code': ['claude:opus', 'claude:haiku'], OpenCode: [] });
    expect(sections.map(section => section.more?.count)).toEqual([1, undefined, 3]);
  });

  it('keeps an unavailable favorite, and drops any other', () => {
    expect(lists(pickerSections(rows, [favorite('claude:retired')], 'claude'))['Claude Code']).toContain('claude:retired');
    expect(lists(pickerSections(rows, [], 'claude'))['Claude Code']).not.toContain('claude:retired');
  });

  it('groups what a provider carries by the company behind it, after yours', () => {
    const sections = pickerSections([...rows, row('opencode', 'kimi', {}, { providerName: 'Moonshot' })], [], 'opencode');
    expect(lists(sections)).toEqual({ 'Your OpenCode models': ['opencode:kimi'], xAI: ['opencode:grok'], OpenAI: ['opencode:gpt', 'opencode:mini'] });
  });
});

describe('search', () => {
  const find = (text: string, from = rows) => searchRows(from, [favorite('claude:haiku')], text).map(rowKey);

  it('covers everything that can run, with yours before the rest', () => {
    expect(find('code')).toEqual(['claude:haiku', 'codex:astra', 'claude:opus', 'codex:sol', 'codex:terra', 'opencode:grok', 'opencode:gpt', 'opencode:mini']);
    expect(find('claude')).toEqual(['claude:haiku', 'claude:opus']);
    expect(find('retired')).toEqual([]);
  });

  it('puts a name that starts with what was typed first', () => {
    const named = [row('opencode', 'a', { usedAt: 9 }, { label: 'Claude Opus 5.5' }), row('claude', 'b', {}, { label: 'Opus' }), row('claude', 'c', { listed: false }, { label: 'Opus 4.8' })];
    expect(find('opus', named)).toEqual(['claude:b', 'claude:c', 'opencode:a']);
  });

  it('matches words in any order and any field, without the punctuation', () => {
    const named = [row('codex', 'gpt-6.1-sol', {}, { label: '6.1 Sol' }), row('opencode', 'openai/gpt-5.5', {}, { label: 'GPT-5.5', providerName: 'OpenAI' })];
    expect(find('codex sol', named)).toEqual(['codex:gpt-6.1-sol']);
    expect(find('gpt5', named)).toEqual(['opencode:openai/gpt-5.5']);
    expect(find('openai', named)).toEqual(['opencode:openai/gpt-5.5']);
    expect(find('older', named)).toEqual([]);
  });
});

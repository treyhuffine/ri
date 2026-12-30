import { describe, expect, it } from 'vitest';
import type { ExternalAgentDiscovery, ExternalAgentSessionCandidate } from '@/lib/import/types';
import { chosenProjects, importOrder, nameSome, plural, setupProjects } from './project-selection';

const NOW = Date.parse('2026-12-29T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW - days * 24 * 60 * 60 * 1000).toISOString();

/** A folder with `count` chats, the newest `days` ago and each one a day older. */
function project(name: string, count: number, days: number, more: Partial<ExternalAgentDiscovery['projects'][number]> = {}, chat: Partial<ExternalAgentSessionCandidate> = {}) {
  return {
    id: name, name, cwd: `/code/${name}`, pathExists: true, isProject: true,
    sessions: Array.from({ length: count }, (_, i) => ({
      key: `${name}-${i}`, source: i % 2 ? 'codex' : 'claude', updatedAt: daysAgo(days + i), imported: false, importable: true, ...chat,
    })),
    ...more,
  } as unknown as ExternalAgentDiscovery['projects'][number];
}
const discovery = (...projects: ExternalAgentDiscovery['projects']) => ({ projects } as ExternalAgentDiscovery);
const ticked = (...projects: ExternalAgentDiscovery['projects']) => setupProjects(discovery(...projects), NOW).filter((p) => p.active).map((p) => p.name);

describe('which projects come in', () => {
  it('ticks every one used in the last 30 days with 3 or more chats, however many there are', () => {
    const many = Array.from({ length: 25 }, (_, i) => project(`shop-${i}`, 3, i));
    expect(ticked(...many)).toHaveLength(25);
    expect(ticked(project('busy', 3, 29), project('quiet', 2, 1), project('old', 40, 31))).toEqual(['busy']);
  });

  it('lists the rest unticked, after the active ones, each newest first', () => {
    const found = setupProjects(discovery(project('old', 9, 90), project('one-off', 1, 1), project('site', 4, 5), project('shop', 4, 2)), NOW);
    expect(found.map((p) => [p.name, p.active])).toEqual([['shop', true], ['site', true], ['one-off', false], ['old', false]]);
  });

  it('never offers a folder that isn’t a project, is gone, or has nothing left to bring in', () => {
    expect(setupProjects(discovery(
      project('home', 50, 0, { isProject: false }),
      project('deleted', 5, 0, { pathExists: false }),
      project('here-already', 5, 0, {}, { imported: true }),
      project('unreadable', 5, 0, {}, { importable: false }),
    ), NOW)).toEqual([]);
  });

  it('brings in what they ticked once they’ve touched it, even nothing', () => {
    const found = setupProjects(discovery(project('shop', 4, 2), project('site', 4, 5), project('old', 9, 90)), NOW);
    expect(chosenProjects(found, null).map((p) => p.name)).toEqual(['shop', 'site']);
    expect(chosenProjects(found, ['/code/old', '/code/gone']).map((p) => p.name)).toEqual(['old']);
    expect(chosenProjects(found, [])).toEqual([]);
  });

  it('starts with the newest chat of each, so every agent is there at once', () => {
    const found = setupProjects(discovery(project('shop', 3, 2), project('site', 3, 5)), NOW);
    expect(importOrder(found)).toEqual(['shop-0', 'site-0', 'shop-1', 'shop-2', 'site-1', 'site-2']);
  });
});

describe('the words for them', () => {
  it('names a few and counts the rest', () => {
    expect(nameSome(['shop'])).toBe('shop');
    expect(nameSome(['shop', 'site'])).toBe('shop and site');
    expect(nameSome(['shop', 'site', 'blog'])).toBe('shop, site and blog');
    expect(nameSome(['shop', 'site', 'blog', 'api'])).toBe('shop, site and 2 more');
    expect([plural(1, 'chat'), plural(1200, 'chat')]).toEqual(['1 chat', '1,200 chats']);
  });
});

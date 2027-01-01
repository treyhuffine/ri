import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { INTERFACE_PAGES, NEXT_PAGES, PAGE_MODULES, routeFor } from './routes';

/** Every address Next has a page for, as its folders name them. */
function nextPages(folder = 'src/app', at = ''): string[] {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    if (entry.isDirectory()) return nextPages(path.join(folder, entry.name), `${at}/${entry.name}`);
    return entry.name === 'page.tsx' ? [at || '/'] : [];
  });
}

describe('the pages of the Vite interface', () => {
  it('has every page Next has, or leaves it to Next by name', () => {
    expect([...Object.keys(INTERFACE_PAGES), ...NEXT_PAGES].sort()).toEqual(nextPages().sort());
  });

  it('has one module for each page it can draw', () => {
    const modules = fs.readdirSync('src/interface/pages').map(name => path.parse(name).name);
    expect(modules.sort()).toEqual([...PAGE_MODULES].sort());
  });
});

describe('routeFor', () => {
  it.each([
    ['/', 'dashboard', {}],
    ['/apps', 'dashboard', {}],
    ['/apps/linear/connect', 'dashboard', { path: ['linear', 'connect'] }],
    ['/note/n-1', 'dashboard', { id: 'n-1' }],
    ['/results', 'results', {}],
    ['/results/r-1', 'result', { id: 'r-1' }],
    // The fixed address, not a schedule called "new".
    ['/triggers/new', 'new-trigger', {}],
    ['/triggers/t-1', 'trigger', { id: 't-1' }],
    // As it stands in the address, which is how Next hands it over too.
    ['/results/a%20b', 'result', { id: 'a%20b' }],
  ])('draws %s with %s', (address, page, params) => {
    expect(routeFor(address, false)).toEqual({ page, params, space: null });
  });

  it('draws the team pages in a team’s own Home', () => {
    expect(routeFor('/', true)).toMatchObject({ page: 'team' });
    expect(routeFor('/note/n-1', true)).toMatchObject({ page: 'team-note' });
    expect(routeFor('/task/t-1', true)).toMatchObject({ page: 'team-task' });
    expect(routeFor('/join', true)).toMatchObject({ page: 'join' });
    expect(routeFor('/notes', true)).toEqual({ redirect: '/?view=notes' });
  });

  it('knows which team a space shows, and has none inside a team', () => {
    const team = '01a2c8f7-8c44-73d7-bce2-1095b97cac3d';
    expect(routeFor(`/space/${team}`, false)).toEqual({ page: 'space', params: { teamId: team }, space: team });
    expect(routeFor(`/space/${team}/results/r-1`, false)).toEqual({ page: 'result', params: { teamId: team, id: 'r-1' }, space: team });
    expect(routeFor(`/space/${team}`, true)).toBeNull();
    // An address no browser can read is Next's to refuse.
    expect(routeFor('/space/%E0%A4%A', false)).toBeNull();
  });

  it('sends the old addresses where they lead now', () => {
    expect(routeFor('/welcome', false)).toEqual({ redirect: '/' });
    expect(routeFor('/join', false)).toEqual({ redirect: '/' });
  });

  it.each(['/connect', '/oauth/authorize', '/nothing', '/note', '/note/a/b', '/runs/', '//runs', '/results//r-1', 'runs', ''])(
    'leaves %s to Next', address => { expect(routeFor(address, false)).toBeNull(); },
  );
});

import { expect, it } from 'vitest';
import { appsAliasCommands, type PaletteCommand } from '@/constants/commands';
import { matchCommands } from './command-search-items';

const open = (name: string): PaletteCommand => ({ id: `open-app:${name}`, label: `Open ${name}`, keywords: `app ${name} mcp connector`, icon: 'LayoutGrid', group: 'navigate' });

it("finds an app's Open row by its name, as a search names it", () => {
  const apps = [open('Bookmarks'), open('Reading Log')];
  expect(matchCommands(apps, 'Bookmarks').map(command => command.label)).toEqual(['Open Bookmarks']);
  expect(matchCommands(apps, '  reading ').map(command => command.label)).toEqual(['Open Reading Log']);
  expect(matchCommands(apps, 'open').map(command => command.label)).toEqual(['Open Bookmarks', 'Open Reading Log']);
  expect(matchCommands(apps, 'calendar')).toEqual([]);
});

it('finds Apps by the words other AI tools use for apps, and only those', () => {
  const ids = (query: string) => appsAliasCommands(query).map(command => command.id);
  // "connect" is on its way to "connector", and someone typing it may well want to connect something.
  for (const query of ['plugins', 'Plugin', 'connectors', 'connect', 'integrations']) expect(ids(query)).toEqual(['connect-service', 'open-apps']);
  // Short or ordinary words stay with the records they name.
  for (const query of ['', 'plu', 'con', 'connection', 'slack', 'account']) expect(ids(query)).toEqual([]);
  // And the search itself still matches them by their keywords.
  expect(matchCommands(appsAliasCommands('plugins'), 'plugins').map(command => command.label)).toEqual(['Connect an app', 'Open apps']);
});

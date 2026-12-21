import type { ModelFavorite } from '@/db/types';
import { findProvider, type ModelOption, type ProviderId } from '@/lib/harness/options';

export interface PickerRow {
  harness: ProviderId;
  model: ModelOption;
  /** Kept in the menu by Settings, Models, Visible models. */
  listed: boolean;
  /** When a chat last used it, in ms. Null when that's over 30 days ago or never. */
  usedAt: number | null;
  current?: boolean;
  isDefault?: boolean;
  startsNewChat?: boolean;
  disabled?: boolean;
}

/** `quick` is Favorites, then what you've used lately. */
export type PickerView = 'quick' | 'all' | ProviderId;

export interface PickerSection {
  id: string;
  heading?: string;
  rows: PickerRow[];
  /** Models this provider can run that Settings keeps out of All. */
  more?: { harness: ProviderId; count: number };
}

export const rowKey = (row: { harness: string; model: { id: string } }) => `${row.harness}:${row.model.id}`;
const runnable = (row: PickerRow) => row.model.availability !== 'unavailable';

/** Saved order, so a favorite's place and its shortcut never move by themselves. */
export function favoriteRows(rows: readonly PickerRow[], favorites: readonly ModelFavorite[]): PickerRow[] {
  return favorites.flatMap(({ harness, modelId }) => rows.find(row => row.harness === harness && row.model.id === modelId) ?? []);
}

/** With nothing starred and nothing used yet, the quick view has nothing to offer. */
export function firstView(rows: readonly PickerRow[], favorites: readonly ModelFavorite[]): PickerView {
  return favorites.length > 0 || rows.some(row => row.usedAt !== null && !row.current) ? 'quick' : 'all';
}

/**
 * What each view lists. A model that can't run is left out everywhere, unless
 * it's the current one or a favorite, which stay and say why.
 */
export function pickerSections(
  rows: readonly PickerRow[], favorites: readonly ModelFavorite[], view: PickerView,
): PickerSection[] {
  const starred = favoriteRows(rows, favorites);
  const isStarred = new Set(starred.map(rowKey));
  const shown = rows.filter(row => runnable(row) || row.current || isStarred.has(rowKey(row)));

  if (view === 'quick') {
    const recent = shown
      .filter(row => !isStarred.has(rowKey(row)) && (row.current || row.usedAt !== null))
      .sort((a, b) => (b.usedAt ?? Infinity) - (a.usedAt ?? Infinity));
    return [
      { id: 'favorites', heading: 'Favorites', rows: starred },
      { id: 'recent', heading: 'Recent', rows: recent },
    ].filter(section => section.rows.length > 0);
  }

  const inMenu = (row: PickerRow) => row.listed || Boolean(row.current) || isStarred.has(rowKey(row));
  if (view === 'all') {
    return [...new Set(shown.map(row => row.harness))].map(harness => {
      const own = shown.filter(row => row.harness === harness);
      const listed = own.filter(inMenu);
      return {
        id: harness, heading: findProvider(harness)?.name ?? harness, rows: listed,
        ...(own.length > listed.length ? { more: { harness, count: own.length - listed.length } } : {}),
      };
    });
  }

  const own = shown.filter(row => row.harness === view);
  const name = findProvider(view)?.name ?? view;
  const rest = own.filter(row => !inMenu(row));
  // OpenCode carries other companies' models, so its long tail reads by company.
  const groups = [...new Set(rest.map(row => row.model.providerName ?? 'More models'))];
  return [
    { id: 'listed', heading: groups.length > 0 ? `Your ${name} models` : name, rows: own.filter(inMenu) },
    ...groups.map(group => ({ id: group, heading: group, rows: rest.filter(row => (row.model.providerName ?? 'More models') === group) })),
  ].filter(section => section.rows.length > 0);
}

/** Search covers every model you can run, yours first when two match equally well. */
export function searchRows(rows: readonly PickerRow[], favorites: readonly ModelFavorite[]): PickerRow[] {
  const quick = pickerSections(rows, favorites, 'quick').flatMap(section => section.rows);
  const seen = new Set(quick.map(rowKey));
  const rest = rows.filter(row => runnable(row) && !seen.has(rowKey(row)));
  return [...quick, ...rest.filter(row => row.listed), ...rest.filter(row => !row.listed)];
}

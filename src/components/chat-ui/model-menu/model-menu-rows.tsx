'use client';

import { CommandGroup } from '@/components/ui/command';
import { useCommandState } from 'cmdk';
import { ModelMenuItem, useModelMenuView } from './model-menu';
import { findProvider, type ModelOption, type ProviderId } from '@/lib/harness/options';
import type { ModelFavorite } from '@/db/types';

export interface ModelMenuRow {
  harness: ProviderId;
  model: ModelOption;
  selected?: boolean;
  isDefault?: boolean;
  startsNewChat?: boolean;
  disabled?: boolean;
  pending?: boolean;
}

/** Favorites are one collection. All is a browsable list, with no repeated rows. */
export function ModelMenuRows({ rows, favorites, onFavorite, onSelect }: {
  rows: readonly ModelMenuRow[]; favorites: readonly ModelFavorite[];
  onFavorite: (row: ModelMenuRow, favorite: boolean) => void;
  onSelect: (row: ModelMenuRow) => void;
}) {
  const view = useModelMenuView();
  const searching = useCommandState(state => state.search.trim().length > 0);
  const isFavorite = (row: ModelMenuRow) => favorites.some(item => item.harness === row.harness && item.modelId === row.model.id);
  const matching = rows.filter(row => searching || view === 'all' || view === 'favorites' || row.harness === view);
  const favoriteRows = matching.filter(isFavorite);
  const otherRows = matching.filter(row => !isFavorite(row));
  const item = (row: ModelMenuRow) => <ModelMenuItem key={`${row.harness}:${row.model.id}`} {...row}
    selected={Boolean(row.selected)} favorite={isFavorite(row)} onFavorite={() => onFavorite(row, !isFavorite(row))} onSelect={() => onSelect(row)} />;
  return <>
    {favoriteRows.length > 0 && <CommandGroup heading="Favorites">{favoriteRows.map(item)}</CommandGroup>}
    {(searching || view !== 'favorites') && [...new Set(otherRows.map(row => row.harness))].map(harness => <CommandGroup key={harness} heading={findProvider(harness)?.name ?? harness}>
      {otherRows.filter(row => row.harness === harness).map(item)}
    </CommandGroup>)}
  </>;
}

import { getDb } from '@/lib/db';
import { getUserState, updateUserState, getMemberPreferences, updateMemberPreferences } from './queries';
import type { ModelFavorite } from '@/db/types';

export function getModelFavorites(memberId?: string): ModelFavorite[] {
  return (memberId ? getMemberPreferences(memberId)?.modelFavorites : getUserState()?.modelFavorites) ?? [];
}

/** An explicit add/remove is safe to retry and preserves other windows' picks. */
export function setModelFavorite(input: ModelFavorite & { favorite: boolean }, memberId?: string): ModelFavorite[] {
  return getDb().transaction(() => {
    const previous = getModelFavorites(memberId);
    const same = (item: ModelFavorite) => item.harness === input.harness && item.modelId === input.modelId;
    const favorites = input.favorite
      ? previous.some(same) ? previous : [...previous, { harness: input.harness, modelId: input.modelId }]
      : previous.filter(item => !same(item));
    if (memberId) updateMemberPreferences(memberId, { modelFavorites: favorites });
    else updateUserState({ modelFavorites: favorites });
    return favorites;
  });
}

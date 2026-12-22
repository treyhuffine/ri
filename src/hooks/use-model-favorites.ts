'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { trpc, trpcClient } from '@/lib/trpc/client';
import type { ModelFavorite } from '@/db/types';
import { toast } from 'sonner';

export function useModelFavorites() {
  const client = useQueryClient();
  const key = trpc.harness.modelFavoritesGet.queryKey({});
  const mutationKey = trpc.harness.modelFavoritesPut.mutationKey();
  const query = useQuery({ queryKey: key, queryFn: () => trpcClient.harness.modelFavoritesGet.query({}), staleTime: Infinity, gcTime: 30 * 60_000 });
  const save = useMutation({
    mutationKey,
    // One at a time and in order, so two quick taps on a star end where the second left it.
    scope: { id: 'model-favorites' },
    mutationFn: (body: ModelFavorite & { favorite: boolean }) => trpcClient.harness.modelFavoritesPut.mutate({ body }),
    onMutate: async input => {
      await client.cancelQueries({ queryKey: key });
      const previous = client.getQueryData<{ favorites: ModelFavorite[] }>(key)?.favorites ?? [];
      const matches = (item: ModelFavorite) => item.harness === input.harness && item.modelId === input.modelId;
      client.setQueryData(key, { favorites: input.favorite
        ? previous.some(matches) ? previous : [...previous, { harness: input.harness, modelId: input.modelId }]
        : previous.filter(item => !matches(item)) });
      return { wasFavorite: previous.some(matches) };
    },
    onError: (_error, input, context) => {
      client.setQueryData<{ favorites: ModelFavorite[] }>(key, current => {
        const favorites = current?.favorites.filter(item => item.harness !== input.harness || item.modelId !== input.modelId) ?? [];
        return { favorites: context?.wasFavorite ? [...favorites, { harness: input.harness, modelId: input.modelId }] : favorites };
      });
      toast.error('Could not save your favorites. Try again.');
    },
    onSettled: () => { if (client.isMutating({ mutationKey }) === 1) void client.invalidateQueries({ queryKey: key }); },
  });
  return { favorites: query.data?.favorites ?? [], isLoading: query.isLoading, setFavorite: save.mutate };
}

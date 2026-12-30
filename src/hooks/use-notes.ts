import type { NoteFilter } from '@/db/types';
import { bodyConflict } from '@/lib/api/body-conflict';
import { notesApi } from '@/lib/api/notes';
import { documentSaves } from '@/lib/client/document-saves';
import { entityKeys } from '@/lib/query/entity-keys';
import {
	optimisticPatch,
	optimisticRemove,
	rollbackOptimistic,
	settleEntity,
} from '@/lib/query/optimistic-entity';
import { trpc, trpcClient } from '@/lib/trpc/client';
import type { RouterInputs } from '@/lib/trpc/router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { toast } from 'sonner';

export function useNotes(filter?: NoteFilter) {
  return useQuery({
    ...trpc.notes.list.queryOptions(filter),
  });
}

export function useNote(id: string | null) {
  return useQuery({
    ...trpc.notes.get.queryOptions({ id: id ?? '' }),
    enabled: !!id,
  });
}

/** The note is in front of the person now. Reading it again later, or in a tab behind, isn't a view. */
export function useNoteViewed(id: string | null, showing: boolean) {
  useEffect(() => {
    if (id && showing) trpcClient.notes.viewed.mutate({ id }).catch(() => { /* Only an ordering of Recents. */ });
  }, [id, showing]);
}

export function useCreateNote() {
  const qc = useQueryClient();
  return useMutation(trpc.notes.create.mutationOptions({
    meta: { carriesInput: true },
    // See useCreateTask: seed the detail cache, leave list placement to settle.
    onSuccess: (record) => qc.setQueryData(entityKeys.notes.detail(record.id), record),
    onSettled: () => settleEntity(qc, 'notes'),
  }));
}

export function useUpdateNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: trpc.notes.update.mutationKey(),
    meta: { carriesInput: true },
    mutationFn: ({ id, expectedBodyRevision, ...input }: RouterInputs['notes']['update']['patch'] & { id: string; expectedBodyRevision?: number }) =>
      notesApi.update(id, input, { expectedBodyRevision }),
    onMutate: async ({ id, expectedBodyRevision: _revision, ...input }) => ({
      snapshot: await optimisticPatch(qc, 'notes', id, input),
    }),
    onError: (err, _vars, ctx) => {
      rollbackOptimistic(qc, ctx?.snapshot);
      // Another window saved first. The save merges with it and goes again (live-bodies.ts).
      if (bodyConflict(err)) return;
      toast.error('Could not save changes', { id: 'save-changes-failed' });
    },
    onSettled: (_record, _err, { id }) => settleEntity(qc, 'notes', id),
  });
}

export function useDeleteNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: trpc.notes.delete.mutationKey(),
    mutationFn: async (id: string) => {
      await documentSaves.flush(`notes:${id}`);
      return notesApi.delete(id);
    },
    onMutate: async (id) => ({ snapshot: await optimisticRemove(qc, 'notes', id) }),
    onError: (_err, _id, ctx) => {
      rollbackOptimistic(qc, ctx?.snapshot);
      toast.error('Could not delete note');
    },
    onSettled: () => settleEntity(qc, 'notes'),
  });
}

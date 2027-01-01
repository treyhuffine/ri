import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';
import { runtimeRepository } from '@/lib/releases/runtime-identity';
import { router, viewerProcedure } from '@/lib/trpc/init';
import { readInterfaceBuild } from './interface-build';
import { addOwn, describeOwn, removeOwn } from './own-interface';

/** The interfaces a person can choose from, in Settings (docs/vite-interface.md). Choosing sets a cookie, so that's a form sent to `/interface`. */
export const interfacesRouter = router({
  list: viewerProcedure.query(async () => ({ trial: readInterfaceBuild(runtimeRepository()) !== null, own: await describeOwn() })),
  add: viewerProcedure.input(z.object({ folder: z.string().min(1).max(4096) }).strict()).mutation(({ input }) => {
    const added = addOwn(input.folder);
    if (typeof added === 'string') throw new TRPCError({ code: 'BAD_REQUEST', message: added });
    return { id: added.id };
  }),
  remove: viewerProcedure.input(z.object({ id: z.string().max(100) }).strict()).mutation(({ input }) => { removeOwn(input.id); }),
});

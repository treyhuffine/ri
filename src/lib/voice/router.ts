import { TRPCError } from '@trpc/server';
import { isTeamAuthority } from '@/lib/home/authority';
import { router, viewerProcedure } from '@/lib/trpc/init';
import { voiceAudioSchema, voiceCancelSchema, voiceFinishSchema, voiceListenSchema, voicePrepareSchema } from './contract';
import { cancelListening, finishListening, listen, prepareToListen, takeSound } from './listen';

/** The speech model is on the owner's computer and theirs to use. A team's voice is the browser's own. */
const personal = viewerProcedure.use(async ({ next }) => {
  if (isTeamAuthority()) throw new TRPCError({ code: 'FORBIDDEN', message: 'Team voice uses browser speech recognition.' });
  return next();
});

export const voiceRouter = router({
  prepare: personal.input(voicePrepareSchema).mutation(({ input }) => prepareToListen(input.model)),
  listen: personal.input(voiceListenSchema).subscription(async function* ({ input, ctx, signal }) {
    yield* listen(input, ctx.key!.apiKeyId, signal);
  }),
  audio: personal.input(voiceAudioSchema).mutation(({ input, ctx }) => takeSound(input, ctx.key!.apiKeyId)),
  finish: personal.input(voiceFinishSchema).mutation(({ input, ctx }) => finishListening(input, ctx.key!.apiKeyId)),
  cancel: personal.input(voiceCancelSchema).mutation(({ input, ctx }) => cancelListening(input, ctx.key!.apiKeyId)),
});

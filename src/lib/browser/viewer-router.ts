import { TRPCError } from '@trpc/server';
import { ActionError } from '@/lib/actions/types';
import { isTeamAuthority } from '@/lib/home/authority';
import { router, viewerProcedure } from '@/lib/trpc/init';
import {
  browserViewerAckSchema, browserViewerChooseSchema, browserViewerCommandSchema, browserViewerCopySchema,
  browserViewerInputSchema, browserViewerListSchema, browserViewerMuteSchema, browserViewerResizeSchema, browserViewerTabSchema, browserViewerUploadSchema, browserViewHistorySchema, browserViewRequestSchema, browserViewStreamSchema, browserViewTargetSchema,
} from './viewer-contract';
import {
  acknowledgeBrowserFrame, browserViewBrowsers, browserViewHistory, captureBrowserView, chooseBrowserOption, clearBrowserViewHistory, copyFromBrowser, lendableSite, lendToRequest, muteBrowserView, openBrowserList, openBrowserRequest,
  readBrowserSpots, resizeBrowserView, runBrowserCommand, sendBrowserInput, streamBrowserView, uploadToBrowser,
} from './viewer-service';

const CODES = { not_found: 'NOT_FOUND', conflict: 'CONFLICT', unsupported: 'PRECONDITION_FAILED', invalid_params: 'BAD_REQUEST' } as const;

function failure(error: unknown): unknown {
  if (!(error instanceof ActionError)) return error;
  const code = (CODES as Record<string, TRPCError['code']>)[error.code] ?? 'BAD_REQUEST';
  return new TRPCError({ code, message: error.message, cause: error });
}

/** A browser holds one person's sign-ins, so it lives in their own Ri and never a team's. */
const personal = viewerProcedure.use(async ({ next }) => {
  if (isTeamAuthority()) throw new TRPCError({ code: 'FORBIDDEN', message: 'Your browsers live in your own Ri.' });
  return next();
});

async function run<T>(work: () => T | Promise<T>): Promise<T> {
  try { return await work(); } catch (error) { throw failure(error); }
}

export const browserViewRouter = router({
  stream: personal.input(browserViewStreamSchema).subscription(async function* ({ input, ctx, signal }) {
    const { authorize } = ctx;
    if (!authorize) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'The browser needs a live connection.' });
    try { yield* streamBrowserView(input, ctx.key!.apiKeyId, authorize, signal); }
    catch (error) { throw failure(error); }
  }),
  ack: personal.input(browserViewerAckSchema).mutation(({ input, ctx }) => run(() => acknowledgeBrowserFrame(input.viewerId, ctx.key!.apiKeyId, input.frameId))),
  resize: personal.input(browserViewerResizeSchema).mutation(({ input, ctx }) => run(() => resizeBrowserView(input.viewerId, ctx.key!.apiKeyId, input.size))),
  mute: personal.input(browserViewerMuteSchema).mutation(({ input, ctx }) => run(() => muteBrowserView(input.viewerId, ctx.key!.apiKeyId, input.muted))),
  input: personal.input(browserViewerInputSchema).mutation(({ input, ctx }) => run(() => sendBrowserInput(input.viewerId, ctx.key!.apiKeyId, input.tabId, input.events))),
  command: personal.input(browserViewerCommandSchema).mutation(({ input, ctx }) => run(() => runBrowserCommand(input.viewerId, ctx.key!.apiKeyId, input.command))),
  capture: personal.input(browserViewerTabSchema).query(({ input, ctx }) => run(() => captureBrowserView(input.viewerId, ctx.key!.apiKeyId, input.tabId))),
  spots: personal.input(browserViewerTabSchema).query(({ input, ctx }) => run(() => readBrowserSpots(input.viewerId, ctx.key!.apiKeyId, input.tabId))),
  copy: personal.input(browserViewerCopySchema).mutation(({ input, ctx }) => run(() => copyFromBrowser(input.viewerId, ctx.key!.apiKeyId, input.tabId, input.cut ?? false))),
  list: personal.input(browserViewerListSchema).mutation(({ input, ctx }) => run(() => openBrowserList(input.viewerId, ctx.key!.apiKeyId, input.tabId, input.x, input.y))),
  choose: personal.input(browserViewerChooseSchema).mutation(({ input, ctx }) => run(() => chooseBrowserOption(input.viewerId, ctx.key!.apiKeyId, input.tabId, input.x, input.y, input.index))),
  upload: personal.input(browserViewerUploadSchema).mutation(({ input, ctx }) => run(() => uploadToBrowser(input.viewerId, ctx.key!.apiKeyId, input))),
  browsers: personal.query(() => run(browserViewBrowsers)),
  history: personal.input(browserViewHistorySchema).query(({ input }) => run(() => browserViewHistory(input, input.query, input.limit))),
  clearHistory: personal.input(browserViewTargetSchema).mutation(({ input }) => run(() => clearBrowserViewHistory(input))),
  lendable: personal.input(browserViewRequestSchema).query(({ input }) => run(async () => ({ site: await lendableSite(input.eventId) }))),
  lend: personal.input(browserViewRequestSchema).mutation(({ input }) => run(() => lendToRequest(input.eventId))),
  openRequest: personal.input(browserViewRequestSchema).mutation(({ input }) => run(() => openBrowserRequest(input.eventId))),
});

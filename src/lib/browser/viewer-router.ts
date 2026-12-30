import { TRPCError } from '@trpc/server';
import { ActionError } from '@/lib/actions/types';
import { isTeamAuthority } from '@/lib/home/authority';
import { computerName, listLocalApps } from '@/lib/local-apps/list';
import { isListening } from '@/lib/local-apps/ports';
import { router, viewerProcedure } from '@/lib/trpc/init';
import { importSignIns, stopImport } from './import/home';
import { listImportSources } from './import/sources';
import { createProfile, deleteProfile, renameProfile } from './manage-profiles';
import { peekAtChat } from './peek';
import { browserFor } from './profiles';
import {
  browserImportSchema, browserPeekSchema, browserProfileCreateSchema, browserProfileDeleteSchema, browserProfileRenameSchema, browserViewerAckSchema, browserViewerCaptureSchema, browserViewerChooseSchema, browserViewerCommandSchema, browserViewerCopySchema, browserViewerDescribeSchema, browserViewerFindSchema,
  browserViewerInputSchema, browserLocalPortSchema, browserViewerListSchema, browserViewerMuteSchema, browserViewerResizeSchema, browserViewerTabSchema, browserViewerUploadSchema, browserViewHistorySchema, browserViewRequestSchema, browserViewStreamSchema, browserViewTargetSchema,
} from './viewer-contract';
import {
  acknowledgeBrowserFrame, browserViewBrowsers, browserViewHistory, captureBrowserView, chooseBrowserOption, clearBrowserViewHistory, copyFromBrowser, describeBrowserItem, findBrowserItems, findOnBrowserPage, muteBrowserView, openBrowserList, openBrowserRequest,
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
  peek: personal.input(browserPeekSchema).subscription(async function* ({ input, ctx, signal }) {
    const { authorize } = ctx;
    if (!authorize) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'The browser needs a live connection.' });
    yield* peekAtChat(input.chat, authorize, signal);
  }),
  ack: personal.input(browserViewerAckSchema).mutation(({ input, ctx }) => run(() => acknowledgeBrowserFrame(input.viewerId, ctx.key!.apiKeyId, input.frameId, input.failed))),
  resize: personal.input(browserViewerResizeSchema).mutation(({ input, ctx }) => run(() => resizeBrowserView(input.viewerId, ctx.key!.apiKeyId, input.size))),
  mute: personal.input(browserViewerMuteSchema).mutation(({ input, ctx }) => run(() => muteBrowserView(input.viewerId, ctx.key!.apiKeyId, input.muted))),
  input: personal.input(browserViewerInputSchema).mutation(({ input, ctx }) => run(() => sendBrowserInput(input.viewerId, ctx.key!.apiKeyId, input.tabId, input.events))),
  command: personal.input(browserViewerCommandSchema).mutation(({ input, ctx }) => run(() => runBrowserCommand(input.viewerId, ctx.key!.apiKeyId, input.command))),
  capture: personal.input(browserViewerCaptureSchema).query(({ input, ctx }) => run(() => captureBrowserView(input.viewerId, ctx.key!.apiKeyId, input.tabId, input.area))),
  spots: personal.input(browserViewerTabSchema).query(({ input, ctx }) => run(() => readBrowserSpots(input.viewerId, ctx.key!.apiKeyId, input.tabId))),
  items: personal.input(browserViewerTabSchema).query(({ input, ctx }) => run(() => findBrowserItems(input.viewerId, ctx.key!.apiKeyId, input.tabId))),
  describe: personal.input(browserViewerDescribeSchema).query(({ input, ctx }) => run(() => describeBrowserItem(input.viewerId, ctx.key!.apiKeyId, input.tabId, input.index))),
  find: personal.input(browserViewerFindSchema).mutation(({ input, ctx }) => run(() => findOnBrowserPage(input.viewerId, ctx.key!.apiKeyId, input.tabId, input.words, input.step))),
  copy: personal.input(browserViewerCopySchema).mutation(({ input, ctx }) => run(() => copyFromBrowser(input.viewerId, ctx.key!.apiKeyId, input.tabId, input.cut ?? false))),
  list: personal.input(browserViewerListSchema).mutation(({ input, ctx }) => run(() => openBrowserList(input.viewerId, ctx.key!.apiKeyId, input.at))),
  choose: personal.input(browserViewerChooseSchema).mutation(({ input, ctx }) => run(() => chooseBrowserOption(input.viewerId, ctx.key!.apiKeyId, input.list, input.index))),
  upload: personal.input(browserViewerUploadSchema).mutation(({ input, ctx }) => run(() => uploadToBrowser(input.viewerId, ctx.key!.apiKeyId, input))),
  browsers: personal.query(() => run(browserViewBrowsers)),
  createProfile: personal.input(browserProfileCreateSchema).mutation(({ input }) => run(() => createProfile(input.name))),
  renameProfile: personal.input(browserProfileRenameSchema).mutation(({ input }) => run(() => renameProfile(input.id, input.name))),
  deleteProfile: personal.input(browserProfileDeleteSchema).mutation(({ input }) => run(() => deleteProfile(input.id))),
  importSources: personal.query(() => run(() => listImportSources())),
  importSignIns: personal.input(browserImportSchema).mutation(({ input: { source, site, ...target } }) => run(() => importSignIns({ profile: browserFor(target).profile, source, site }))),
  stopImport: personal.input(browserViewTargetSchema).mutation(({ input }) => run(() => stopImport(browserFor(input).profile))),
  localApps: personal.query(() => run(listLocalApps)),
  localPort: personal.input(browserLocalPortSchema).query(({ input }) => run(async () => ({ computer: computerName(), running: await isListening(input.port) }))),
  history: personal.input(browserViewHistorySchema).query(({ input }) => run(() => browserViewHistory(input, input.query, input.limit))),
  clearHistory: personal.input(browserViewTargetSchema).mutation(({ input }) => run(() => clearBrowserViewHistory(input))),
  openRequest: personal.input(browserViewRequestSchema).mutation(({ input, ctx }) => run(() => openBrowserRequest(input.eventId, ctx.key!.apiKeyId))),
});

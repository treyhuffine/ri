'use client';

import { OverlaySurface } from '@/components/system/overlay';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AppViewController } from '@ri/mcp-apps-host';
import { Loader2, PanelRightOpen, X } from 'lucide-react';
import { useDocumentTheme } from '@/lib/client/theme';
import { Button } from '@/components/system/button';
import { trpcClient } from '@/lib/trpc/client';
import type { RouterOutputs } from '@/lib/trpc/router';
import { registerConnectedContext, selectConnectedContext, setConnectedContextContent, type ContextBlock } from '@/lib/client/mcp-app-context';
import { requestAppChatMessage } from '@/lib/client/app-chat-intent';
import { appMessageParts, appUploadBudget, draftNotice, omittedNotice, routeAppMessage } from '@/lib/client/app-message';
import { appMessageRouting } from '@/lib/client/app-message-routing';
import { uploadAttachment } from '@/lib/attachments/client';
import { useOptionalDashboard } from '@/contexts/dashboard-context';
import { useConnectedCompanion } from '@/lib/client/mcp-app-panel';
import { runConnectedInvocation } from '@/lib/client/mcp-app-invocation';
import { initialDisplayMode, VIEW_CLOSED_MESSAGE } from '@/lib/mcp-apps/metadata';
import { launchConnectedFile, showConnectedCapture } from '@/lib/client/mcp-app-file';
import { viewHref } from '@/lib/client/active-view';
import { attachmentUrl } from '@/lib/attachments/view';
import { fileSizeLabel, MAX_VIEW_DOWNLOAD_BYTES, saveViewDownload, viewDownload, type ViewDownload } from '@/lib/mcp-apps/view-download';
import { ConnectedViewForms } from './form/view-forms';
import { isHubAuthorization, useHubConnect } from '@/components/apps/hub-connect';
import { useNoticeTimeout } from './notice-timeout';
import { DictationCard, type PendingDictation } from './dictation';
import { useCoveredBottom } from '@/hooks/use-covered-bottom';
import { OperationPreview } from './operation-preview';

type OpenView = RouterOutputs['connectedApps']['open'];
/**
 * Results this tab already placed by their display mode, so scrolling back or reloading never moves one
 * again. Kept for the tab's session, the most recent few hundred.
 */
const PLACED_KEY = 'ri.connected-apps.placed';
const MAX_PLACED = 300;
function placedBefore(captureId: string): boolean {
  let ids: string[] = [];
  try { ids = JSON.parse(sessionStorage.getItem(PLACED_KEY) ?? '[]'); } catch { /* Storage may be unavailable or hold something else. */ }
  if (!Array.isArray(ids)) ids = [];
  if (ids.includes(captureId)) return true;
  try { sessionStorage.setItem(PLACED_KEY, JSON.stringify([...ids, captureId].slice(-MAX_PLACED))); } catch { /* Then only this mount remembers. */ }
  return false;
}
/** Only a result this recent opens itself beside the chat. */
const FRESH_RESULT_MS = 2 * 60_000;
/** An approval card's buttons wait this long after it appears, so a click meant for the app never lands on them. */
const APPROVAL_ARM_MS = 500;
/** `title` is the tool's own title, when Ri knows it. */
type Pending = {ids: string[]; preview?: unknown; title?: string; finish: (approve: boolean) => void};
/** A file the view asked Ri to save, waiting for the person's word. */
type PendingSave = {file: ViewDownload; finish: (save: boolean) => void};
/**
 * `onClose` puts a Close control in the result's own header row, for a page that shows the result beside
 * other content. `titled` says the surrounding pane already names this view (a thread tab), so it shows no
 * title row of its own. `appName` is the name the surrounding page already shows: a full-screen view titled the
 * same skips its own title row rather than repeat it.
 */
export function ConnectedView({captureId, chatId, expanded = false, onClose, appName, deepLink, titled = false}: {captureId: string; chatId?: string; expanded?: boolean; onClose?: () => void; appName?: string; deepLink?: string; titled?: boolean}) {
  const companion = useConnectedCompanion();
  const moved = !expanded && companion?.captureId === captureId;
  const [inlineMount, setInlineMount] = useState<HTMLDivElement | null>(null);
  const [container] = useState(() => {
    if (typeof document === 'undefined') return null;
    const element = document.createElement('div');
    element.className = 'flex h-full min-h-0 flex-col';
    return element;
  });
  const register = companion?.register;
  useEffect(() => { if (!expanded && register) return register(captureId); }, [captureId, expanded, register]);
  const destination = moved ? companion?.mount : inlineMount;
  useEffect(() => {
    if (!container || !destination) return;
    // moveBefore preserves a live iframe's document and JS state. Reparenting
    // with appendChild is the compatibility fallback on older browsers.
    if (container.isConnected && 'moveBefore' in destination) (destination as HTMLDivElement & {moveBefore(node: Node, before: Node | null): void}).moveBefore(container, null);
    else destination.appendChild(container);
  }, [container, destination]);
  useEffect(() => () => {container?.remove();}, [container]);
  // The Home keeps 32 views in memory. A card opens its view once it nears the screen and polls only while
  // there, so a long chat of results never holds more open than are seen, and one whose view the Home let
  // go opens it again quietly from the stored result.
  const [visible, setVisible] = useState(() => expanded || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (!container || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting), {rootMargin: '400px'});
    observer.observe(container);
    return () => observer.disconnect();
  }, [container]);
  const active = visible || expanded;
  const [seen, setSeen] = useState(active);
  if (active && !seen) setSeen(true);
  const query = useQuery({queryKey: ['connected-app-view', captureId, chatId], queryFn: () => trpcClient.connectedApps.open.mutate({captureId, chatId}),
    retry: false, staleTime: Infinity, enabled: seen});
  const access = useQuery({queryKey: ['connected-app-status', query.data?.id], queryFn: () => trpcClient.connectedApps.status.query({viewId: query.data!.id}),
    enabled: !!query.data && active, retry: false, refetchInterval: 15_000});
  const gone = access.error?.message === VIEW_CLOSED_MESSAGE;
  const reopen = query.refetch;
  useEffect(() => { if (gone && active) void reopen(); }, [gone, active, reopen]);
  const failure = query.error ?? (gone ? null : access.error);
  const repeatsName = expanded && !onClose && (titled || (!!appName && query.data?.title?.toLocaleLowerCase() === appName.toLocaleLowerCase()));
  // OpenAI's display modes: what the resource declares bounds where it may show.
  const modes = query.data?.resource?.displayModes;
  const canInline = !modes || modes.available.includes('inline');
  const canExpand = !modes || modes.available.includes('fullscreen');
  const placeBeside = companion?.place;
  useEffect(() => {
    const data = query.data;
    if (!data?.resource || expanded || !placeBeside || !chatId || data.kind !== 'result' || placedBefore(captureId)) return;
    // A model's result opens full screen (beside the chat) when its resource prefers it, or allows nothing else,
    // unless the person has something open there (`mayPlaceResult`). Then it offers Open beside chat instead.
    // Its age is the Home's own measure when it gives one, so this browser's clock does not matter.
    const first = initialDisplayMode(data.resource.displayModes, data.resource.displayModes.declared);
    const reported = (data as {ageMs?: unknown}).ageMs;
    const age = typeof reported === 'number' ? reported : Date.now() - data.created;
    if ((first === 'fullscreen' || !canInline) && age < FRESH_RESULT_MS) placeBeside(captureId);
  }, [query.data, expanded, placeBeside, chatId, captureId, canInline]);
  return <section aria-label="Interactive app result" className={`${expanded ? 'h-full' : 'my-3 overflow-hidden rounded-xl border border-border'} flex flex-col bg-background`}>
    <div className={`${repeatsName ? 'hidden' : 'flex'} items-center gap-2 border-b border-border/60 px-3 py-2`}>
      <span className="min-w-0 flex-1 truncate text-xs font-medium">{query.data?.title ?? 'Interactive result'}</span>
      {chatId && companion && !expanded && !moved && canExpand && <Button
        onClick={() => companion.open(captureId)}
        variant="ghost"
        size="xs"
      ><PanelRightOpen size={13}/>Open beside chat</Button>}
      {onClose && <Button
        onClick={onClose}
        variant="ghost"
        size="xs"
      ><X size={13}/>Close</Button>}
    </div>
    {moved && <p className="px-3 py-4 text-xs text-muted-foreground">Open beside this chat.{canInline && <> <Button
      onClick={() => companion?.open(null)}
      variant="link"
      size="sm"
    >Show inline</Button></>}</p>}
    {!moved && !expanded && !canInline && <p className="px-3 py-4 text-xs text-muted-foreground">This app shows beside the chat.</p>}
    {/* A full-screen-only view still mounts here, hidden, so opening it beside the chat keeps its state. */}
    <div ref={setInlineMount} className={moved || (!expanded && !canInline) ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}/>
    {container && createPortal(failure ? <div role="alert" className="space-y-2 p-4 text-sm text-muted-foreground"><p>{failure.message}</p><Button
      onClick={() => {void query.refetch(); void access.refetch();}}
      variant="secondary"
      size="xs"
    >Try again</Button></div>
      : query.data?.resource ? <MountedView key={query.data.id} view={query.data} expanded={expanded || !!moved} deepLink={deepLink} onExpand={mode => companion?.open(mode === 'inline' ? null : captureId)} />
      : query.data ? <div className="space-y-3 p-4 text-sm"><p className="text-muted-foreground">{query.data.unsupported ?? 'This result has no available interface.'}</p>{query.data.result.content.flatMap((item, index) => item.type === 'text' ? [<p key={index} className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</p>] : [])}{query.data.result.structuredContent != null && <details><summary className="cursor-pointer text-xs text-muted-foreground">Result data</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(query.data.result.structuredContent, null, 2).slice(0, 64_000)}</pre></details>}<Button
        onClick={() => void query.refetch()}
        variant="secondary"
        size="xs"
      >Try again</Button></div>
      : <p role="status" className="flex items-center gap-2 p-4 text-xs text-muted-foreground"><Loader2 size={14} className="animate-spin"/>Opening app…</p>, container)}
  </section>;
}
/**
 * An app operation waiting on the person. It lies over the view rather than pushing it down, so the app
 * cannot move its own content out from under the pointer and put Allow once there, and its buttons wait
 * a moment after it appears, so a click already on its way to the app does not land on them.
 */
function ApprovalCard({app, pending}: {app: string; pending: Pending}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setArmed(true), APPROVAL_ARM_MS); return () => clearTimeout(timer); }, []);
  return <OverlaySurface kind="popover" padding="md" tone="warning" role="alertdialog" aria-label="App operation approval" className="absolute inset-x-0 top-0 z-20 space-y-2">
    <p className="font-medium">{pending.title ? <>Allow {app} to run “{pending.title}”?</> : <>Allow {app} to do this?</>}</p>
    <OperationPreview preview={pending.preview} className="max-h-32" />
    <div className="flex gap-2"><Button
      disabled={!armed}
      onClick={() => pending.finish(true)}
      variant="primary"
      size="sm"
    >Allow once</Button><Button
      disabled={!armed}
      onClick={() => pending.finish(false)}
      variant="secondary"
      size="sm"
    >Decline</Button></div>
  </OverlaySurface>;
}
/** The person decides whether a file the app handed Ri is saved (`ui/download-file`). */
function SaveCard({app, pending}: {app: string; pending: PendingSave}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setArmed(true), APPROVAL_ARM_MS); return () => clearTimeout(timer); }, []);
  return <OverlaySurface kind="popover" padding="md" role="alertdialog" aria-label="Save a file from this app" className="absolute inset-x-0 top-0 z-20 space-y-2">
    <p><span className="font-medium">{app}</span> wants to save <span className="break-all font-medium">{pending.file.name}</span> ({fileSizeLabel(pending.file.bytes.byteLength)}).</p>
    <div className="flex gap-2"><Button
      disabled={!armed}
      onClick={() => pending.finish(true)}
      variant="primary"
      size="md"
    >Save</Button><Button
      disabled={!armed}
      onClick={() => pending.finish(false)}
      variant="secondary"
      size="xs"
    >Don’t save</Button></div>
  </OverlaySurface>;
}
function MountedView({view, expanded, deepLink, onExpand}: {view: OpenView; expanded: boolean; deepLink?: string; onExpand: (mode: 'inline' | 'fullscreen' | 'pip') => void}) {
  const queryClient = useQueryClient();
  const mount = useRef<HTMLDivElement>(null);
  const controller = useRef<AppViewController | null>(null);
  const theme = useDocumentTheme();
  const [error, setError] = useState<string | null>(null);
  const [height, setHeight] = useState(420);
  const [pending, setPending] = useState<Pending | null>(null);
  const [saving, setSaving] = useState<PendingSave | null>(null);
  const [dictation, setDictation] = useState<PendingDictation | null>(null);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const dismissNotice = useCallback(() => setNotice(null), []);
  const noticeRef = useNoticeTimeout<HTMLParagraphElement>(notice, dismissNotice);
  const onExpandRef = useRef(onExpand);
  useEffect(() => { onExpandRef.current = onExpand; }, [onExpand]);
  // Where a file the app asks to open (`openai/files/open`) shows: beside this chat, or full screen.
  const companion = useConnectedCompanion();
  const dashboard = useOptionalDashboard();
  const places = useRef({companion, dashboard});
  useEffect(() => { places.current = {companion, dashboard}; }, [companion, dashboard]);
  const dashboardRef = useRef(dashboard);
  useEffect(() => { dashboardRef.current = dashboard; }, [dashboard]);
  // An app Ri installed asking to use the person's accounts through Ri: Ri asks in its own dialog
  // instead of opening its approval page, which only loads on the computer Ri runs on. Ri tells
  // the app where its hub is first, so the app's own Connect button has somewhere to go.
  const hubConnect = useHubConnect();
  const reviewHub = useRef(hubConnect.review);
  useEffect(() => { reviewHub.current = hubConnect.review; }, [hubConnect.review]);
  useEffect(() => { void trpcClient.personalApps.hubOffer.mutate({serverId: view.serverId}).catch(() => {}); }, [view.serverId]);
  useEffect(() => {
    const resource = view.resource;
    const frame = mount.current;
    if (!frame || !resource) return;
    let disposed = false, revision = view.revision;
    // `resources/subscribe` on the opened file: a long poll per URI delivers `notifications/resources/updated`.
    const watching = new Map<string, AbortController>();
    // Where this view's model context goes: its chat, or for a global screen whichever chat its
    // person sends in next. A settings or preview window attaches nothing.
    const scope = view.chatId ?? (view.kind === 'global' ? null : undefined);
    const blocks = (context: unknown): ContextBlock[] | null => {
      const value = context as {content?: unknown; structuredContent?: unknown} | null | undefined;
      const content = Array.isArray(value?.content) ? value.content as ContextBlock[] : [];
      return content.length || value?.structuredContent !== undefined ? content : null;
    };
    let attached = blocks(view.modelContext) !== null;
    // The view's upload allowance for the files its drafts carry, kept across remounts.
    const uploads = appUploadBudget(view.id);
    let waiting: Pending | null = null;
    const ask = (request: Omit<Pending, 'finish'>, signal: AbortSignal) => new Promise<boolean>((resolve, reject) => {
      if (waiting) { reject(new Error('Answer the current app approval first')); return; }
      const abort = () => { waiting = null; setPending(null); reject(new Error('The app request was cancelled')); };
      if (signal.aborted) { abort(); return; }
      waiting = {...request, finish: approved => { signal.removeEventListener('abort', abort); waiting = null; setPending(null); resolve(approved); }};
      signal.addEventListener('abort', abort, {once: true}); setPending(waiting);
    });
    // One file at a time waits for the person: Save downloads it from Ri's own page, under their click.
    let offered: PendingSave | null = null;
    const offerSave = (file: ViewDownload, signal: AbortSignal) => new Promise<boolean>((resolve, reject) => {
      if (offered) { reject(new Error('Answer the file this app is already saving first')); return; }
      const abort = () => { offered = null; setSaving(null); reject(new Error('The app cancelled saving the file')); };
      if (signal.aborted) { abort(); return; }
      offered = {file, finish: save => { signal.removeEventListener('abort', abort); offered = null; setSaving(null); resolve(save); }};
      signal.addEventListener('abort', abort, {once: true}); setSaving(offered);
    });
    // The page has one microphone, so a view asks for one dictation at a time.
    let speaking: PendingDictation | null = null;
    const listen = (tapped: boolean, signal: AbortSignal) => new Promise<string | null>((resolve, reject) => {
      if (speaking) { reject(new Error('Finish what is being said first')); return; }
      const over = () => { signal.removeEventListener('abort', abort); speaking = null; setDictation(null); };
      const abort = () => { over(); reject(new Error('The app stopped listening')); };
      if (signal.aborted) { reject(new Error('The app stopped listening')); return; }
      speaking = {id: crypto.randomUUID(), tapped, finish: (text, notice) => { over(); resolve(text); if (notice && !disposed) setNotice(notice); }};
      signal.addEventListener('abort', abort, {once: true}); setDictation(speaking);
    });
    const host = new AppViewController(frame, {
      call: async (name, input, signal, meta) => {
        const invocationId = meta?.invocationId ?? crypto.randomUUID();
        const args = (input ?? {}) as Record<string, unknown>;
        return runConnectedInvocation({signal,
          invoke: () => trpcClient.connectedApps.invoke.mutate({viewId: view.id, name, args, invocationId}),
          approve: (ids, approve) => trpcClient.connectedApps.approval.mutate({viewId: view.id, ids, approve}),
          cancel: () => trpcClient.connectedApps.cancel.mutate({viewId: view.id, invocationId}),
          ask,
        });
      },
      context: async context => {
        if (scope !== undefined) selectConnectedContext(scope, view.id);
        const accepted = await trpcClient.connectedApps.context.mutate({viewId: view.id, context});
        revision = accepted.revision;
        attached = blocks(context) !== null;
        if (scope !== undefined) setConnectedContextContent(scope, view.id, blocks(context));
        let widgetState: unknown;
        if (view.legacy) {
          const text = (context as {content?: {type: string; text?: string}[]}).content?.find(item => item.type === 'text')?.text;
          if (text) {try {widgetState = JSON.parse(text);} catch { /* Ordinary model context has no widget state. */ }}
        }
        queryClient.setQueryData<OpenView>(['connected-app-view', view.captureId, view.chatId], previous => previous ? {...previous, revision, widgetState} : previous);
        return accepted.updateId ? {updateId: accepted.updateId} : undefined;
      },
      // OpenAI's model context extension: titled, thumbnailed and image context, each change named by an updateId.
      modelContext: true,
      contextLimit: 768 * 1024,
      // `resources/read` goes to this app's own server on its account, or to the file it opened.
      readResource: (params, signal) => trpcClient.connectedApps.readResource.mutate({viewId: view.id, uri: params.uri, ...(params._meta ? {meta: params._meta} : {})}, {signal}),
      // OpenAI's file entrypoint: watch and save the file this view opened, through Ri.
      subscribeResource: async uri => {
        if (watching.has(uri)) return;
        let known = (await trpcClient.connectedApps.files.subscribe.mutate({viewId: view.id, uri})).revision;
        const stop = new AbortController();
        watching.set(uri, stop);
        void (async () => {
          while (!stop.signal.aborted && !disposed) {
            try {
              const next = await trpcClient.connectedApps.files.changes.query({viewId: view.id, uri, revision: known}, {signal: stop.signal});
              if (!next.watching) break;
              if (next.revision > known) { known = next.revision; await host.resourceUpdated(uri); }
            } catch {
              if (stop.signal.aborted || disposed) break;
              await new Promise(resolve => setTimeout(resolve, 2000));
            }
          }
          if (watching.get(uri) === stop) watching.delete(uri);
        })();
      },
      unsubscribeResource: async uri => {
        watching.get(uri)?.abort();
        watching.delete(uri);
        await trpcClient.connectedApps.files.unsubscribe.mutate({viewId: view.id, uri});
      },
      writeResource: (params, signal) => trpcClient.connectedApps.files.write.mutate({viewId: view.id, ...params}, {signal}),
      openFile: async (path, signal) => {
        const target = await trpcClient.connectedApps.files.open.mutate({viewId: view.id, path}, {signal});
        const {companion: pane, dashboard: board} = places.current;
        if (target.kind === 'app') {
          const captureId = await launchConnectedFile({serverId: target.serverId, tool: target.tool, handle: target.handle, chatId: target.chatId, signal,
            ask: (request, wait) => ask({ids: request.ids, preview: request.preview}, wait)});
          showConnectedCapture({captureId, serverId: target.serverId, chatId: target.chatId}, {companion: pane, setActiveView: board?.setActiveView});
        } else if (target.kind === 'attachment') window.open(attachmentUrl(target.fileName), '_blank', 'noopener,noreferrer');
        else if (board) board.setActiveView({kind: 'agent', id: target.workspaceId, tab: 'files'});
        else window.location.assign(viewHref({kind: 'agent', id: target.workspaceId, tab: 'files'}));
      },
      navigate: () => { throw new Error('This app does not provide internal navigation'); },
      externalLink: url => {
        const open = () => { window.open(url, '_blank', 'noopener,noreferrer'); };
        if (isHubAuthorization(url)) void reviewHub.current(url, view.serverId, open);
        else open();
      },
      error: error => { if (!disposed) setError(error.message); },
      ready: () => { if (!disposed) setReady(true); },
      resize: value => { if (!disposed) setHeight(value); },
      // OpenAI's `ui/message` extension: rich content, put in the draft of this chat or a new one for the person
      // to send (docs/connected-mcp-apps.md, "Messages"). Ri never sends it for the app.
      sendMessage: async (message, signal) => {
        const {parts, omitted} = await appMessageParts(message.content, (file, name) => uploadAttachment(file, name), {budget: uploads});
        if (signal.aborted) throw new Error('The app message was cancelled');
        const routed = await routeAppMessage(view.chatId, message.target, appMessageRouting(queryClient, dashboardRef.current));
        requestAppChatMessage(routed.chatId, {parts});
        if (disposed) return;
        setNotice([draftNotice(view.app, routed.kept ? 'kept' : 'drafted', {mainChat: !view.chatId}), omitted ? omittedNotice(view.app, omitted) : null].filter(Boolean).join(' '));
      },
      // MCP Apps `ui/download-file`: one embedded file, saved only when the person says so (docs/connected-mcp-apps.md, "Downloads and links").
      downloadFile: async (contents, signal) => {
        const file = viewDownload(contents);
        if (!(await offerSave(file, signal))) return false;
        saveViewDownload(file);
        return true;
      },
      // `ri/dictate`: Ri listens and turns it into words. The app gets the words, never the microphone (docs/connected-mcp-apps.md, "Voice and photos").
      dictate: ({tapped}, signal) => listen(tapped, signal),
      ...(view.chatId ? {displayMode: (mode: 'inline' | 'fullscreen' | 'pip') => onExpandRef.current(mode)} : {}),
    });
    controller.current = host;
    // Removing the app's group in the composer drops its context here and tells the app (`openai/modelContext: null`).
    const clear = async () => {
      const cleared = await trpcClient.connectedApps.clearContext.mutate({viewId: view.id});
      revision = cleared.revision;
      attached = false;
      if (scope !== undefined) setConnectedContextContent(scope, view.id, null);
      host.hostContextChanged({'openai/modelContext': null});
    };
    const unregister = scope !== undefined ? registerConnectedContext(scope, view.id, async () => {
      await host.flushContext();
      return revision && attached ? {viewId: view.id, revision} : undefined;
    }, {app: view.app, clear, content: blocks(view.modelContext)}) : undefined;
    if (scope !== undefined && expanded && revision && attached) selectConnectedContext(scope, view.id);
    void host.open(resource, {id: view.id, packageDigest: resource.digest, path: '/', query: {}, initialData: null,
      theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light', mcp: {input: view.input, result: view.result, widgetState: view.widgetState}, displayMode: expanded ? 'fullscreen' : 'inline',
      displayModes: resource.displayModes.available, platform: 'web', fileResource: view.kind === 'file',
      files: {download: {mimeTypes: ['*/*'], maxBytes: MAX_VIEW_DOWNLOAD_BYTES}},
      hostContext: {
        // OpenAI's host state: where a global screen opens, and the context this view attached before a remount.
        ...(deepLink ?? view.deepLink ? {'openai/deepLink': {url: deepLink ?? view.deepLink}} : {}),
        'openai/modelContext': view.modelContext,
      }}).catch(e => setError(e.message));
    const timer = setTimeout(() => { if (!disposed) setReady(current => { if (!current) setError('The app did not connect to Ri’s UI bridge. Its tools and text results are still available.'); return current; }); }, 20_000);
    return () => {
      // A full-screen app's selection outlives its screen: the person leaves it for the chat to ask about it.
      const keep = scope === null && revision && attached
        ? {reference: {viewId: view.id, revision}, clear: async () => { await trpcClient.connectedApps.clearContext.mutate({viewId: view.id}); }}
        : undefined;
      disposed = true; clearTimeout(timer); unregister?.(keep); waiting?.finish(false); offered?.finish(false); speaking?.finish(null); controller.current = null;
      for (const [uri, stop] of watching) { stop.abort(); void trpcClient.connectedApps.files.unsubscribe.mutate({viewId: view.id, uri}).catch(() => {}); }
      void host.dispose();
    };
    // The capture is immutable. Refetch checks access without rebuilding the iframe.
  }, [view.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => controller.current?.theme(theme), [theme]);
  // A deep link to this open screen moves it in place (OpenAI's deep links), and is kept for a remount.
  const sentLink = useRef(deepLink ?? view.deepLink);
  useEffect(() => {
    if (!deepLink || view.kind !== 'global' || sentLink.current === deepLink) return;
    sentLink.current = deepLink;
    controller.current?.hostContextChanged({'openai/deepLink': {url: deepLink}});
    void trpcClient.connectedApps.navigate.mutate({viewId: view.id, deepLink}).catch(error => setError(error instanceof Error ? error.message : 'The link could not open'));
  }, [deepLink, view.id, view.kind]);
  useEffect(() => controller.current?.displayMode(expanded ? 'fullscreen' : 'inline'), [expanded]);
  // A phone's keyboard covers the bottom of a full-screen app, and its frame can't tell. It's told as MCP Apps'
  // `safeAreaInsets`, so an app keeps its own bottom row above the keyboard.
  const covered = useCoveredBottom(mount);
  const inset = expanded ? covered : 0;
  const sentInset = useRef(0);
  useEffect(() => {
    if (!ready || sentInset.current === inset) return;
    sentInset.current = inset;
    controller.current?.hostContextChanged({safeAreaInsets: {top: 0, right: 0, bottom: inset, left: 0}});
  }, [inset, ready]);
  return <div className="relative flex min-h-0 flex-1 flex-col">
    {pending && <ApprovalCard key={pending.ids.join(',')} app={view.app} pending={pending} />}
    {saving && !pending && <SaveCard app={view.app} pending={saving} />}
    {error && <p role="alert" className="border-b border-border p-3 text-xs text-destructive">{error}</p>}
    {notice && <p ref={noticeRef} role="status" className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-[11px] text-muted-foreground"><span className="min-w-0 flex-1">{notice}</span><Button
      type="button"
      onClick={dismissNotice}
      variant="ghost"
      size="sm"
      className="shrink-0"
    >Dismiss</Button></p>}
    {!ready && !error && <p role="status" className="absolute left-3 top-3 text-xs text-muted-foreground">Loading interface…</p>}
    <ConnectedViewForms viewId={view.id} />
    {hubConnect.dialog}
    {/* Inline, the frame is exactly the height the view reports (the host clamps it to 160 to 900 px), capped
        at 80% of the window, and the view scrolls inside only past that. It must not flex: a 0% flex basis in an
        auto-height column resolves to this empty div's content, which collapsed every view to its minimum. */}
    {dictation && <DictationCard key={dictation.id} app={view.app} pending={dictation} covered={covered} />}
    <div ref={mount} style={expanded ? undefined : {height, maxHeight: 'min(900px, 80vh)'}} className={expanded ? 'min-h-[240px] flex-1' : 'shrink-0'}/>
  </div>;
}

'use client';

import { useEffect } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ExternalLink, Loader2 } from 'lucide-react';
import { Button } from '@/components/system/button';
import { apiErrorText } from '@/lib/api/client';
import { workResultsApi } from '@/lib/api/results';
import { pickReachability, resolvePreviewSrc } from '@/lib/preview/resolve-iframe-src';
import { previewPageUrl } from '@/components/chat-ui/handoffs/presentation';

/**
 * The live app a handoff links to, filling the space it's given. Showing it
 * starts the app (and possibly a tunnel), so only a click opens one. Status
 * reads keep the app warm while it's open, and the idle stop can take it once
 * it's closed (docs/handoffs.md, "Opening a preview after the chat finishes").
 */
export function AppPreviewView({ resultId, targetId, path, name }: { resultId: string; targetId: string; path?: string; name: string }) {
  const open = useMutation({
    mutationFn: () => workResultsApi.openPreview(resultId, targetId, pickReachability() === 'remote'),
    retry: false,
  });
  const { mutate: start } = open;
  // The view is only on the page because someone opened it. Starting an app
  // that is already running returns it as it is.
  useEffect(() => start(), [start]);
  const state = useQuery({
    queryKey: ['results', resultId, 'preview', targetId, open.submittedAt],
    queryFn: () => workResultsApi.preview(resultId, targetId),
    enabled: open.isSuccess,
    refetchInterval: 4_000,
    staleTime: 4_000,
    initialData: open.data,
    gcTime: 0,
    retry: false,
  });
  // Status polls keep the server warm but never open a tunnel. Retain its
  // address only for the same running server (or an independent manual URL).
  const started = open.data;
  const current = open.isSuccess ? state.data ?? started : null;
  const setupFinished = started?.setupStatus === 'running' && current && current.setupStatus !== 'running';
  useEffect(() => {
    if (setupFinished) start();
  }, [setupFinished, start]);

  const sameServer = started && current && started.activeRemoteProviderId === current.activeRemoteProviderId
    && (started.port == null || (current.serverStatus === 'running' && current.port === started.port));
  const preview = resolvePreviewSrc(current && sameServer ? { ...current, remoteUrl: started.remoteUrl } : current ?? null);
  const url = previewPageUrl(preview.url, path);
  const error = open.error ?? state.error;
  const busy = open.isIdle || open.isPending || current?.serverStatus === 'starting' || current?.setupStatus === 'running';
  const messages = (
    <>
      {error && <p role="alert" className="text-destructive">{apiErrorText(error)}</p>}
      {current?.message && <p>{current.message}</p>}
      {started?.remoteError && <p>{started.remoteError.message} {started.remoteError.hint}</p>}
    </>
  );
  if (!url) return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-sm text-muted-foreground wrap-anywhere">
      {busy && <span role="status" className="inline-flex items-center gap-2"><Loader2 size={14} className="animate-spin" />{current?.setupStatus === 'running' ? 'Finishing setup…' : 'Starting preview…'}</span>}
      {messages}
      {!busy && <Button onClick={() => start()} variant="secondary" size="xs">{error || started?.remoteError ? 'Try again' : 'Restart preview'}</Button>}
    </div>
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1 text-xs text-muted-foreground">
        {messages}
        <Button asChild variant="ghost" size="xs" className="ml-auto"><a href={url} target="_blank" rel="noopener noreferrer"><ExternalLink />Open in new tab</a></Button>
      </div>
      <iframe sandbox="allow-scripts allow-forms allow-popups allow-downloads" src={url} title={name} className="min-h-0 w-full flex-1 border-0 bg-white" />
    </div>
  );
}

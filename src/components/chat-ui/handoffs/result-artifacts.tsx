'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ExternalLink, Globe, Loader2, MessageSquare } from 'lucide-react';
import { MessageFileChip } from '@/components/chat-ui/artifacts/message-file-chip';
import { Button } from '@/components/system/button';
import { workResultsApi, type WorkResultFeedbackContext } from '@/lib/api/results';
import { apiErrorText } from '@/lib/api/client';
import { pickReachability, resolvePreviewSrc } from '@/lib/preview/resolve-iframe-src';
import type { WorkResultRecord } from '@/db/types';
import { previewPageUrl, resultLinkUrl } from './presentation';

export function ResultArtifacts({ result, onFeedback }: { result: WorkResultRecord; onFeedback?: (context: WorkResultFeedbackContext) => void }) {
  const attachments = result.attachments ?? [];
  if (!attachments.length && !result.links.length) return null;
  return (
    <div className="space-y-3">
      {attachments.length > 0 && (
        <div className="flex flex-wrap items-start gap-2" aria-label="Saved files">
          {attachments.map((attachment) => (
            <div key={attachment.fileName} className="min-w-0 max-w-full">
              <MessageFileChip variant="block" attachment={attachment} />
              {onFeedback && (
                <Button
                  onClick={() => onFeedback({ attachmentFileName: attachment.fileName })}
                  variant="ghost"
                  size="xs"
                  className="block"
                >
                  Discuss this file
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {result.links.map((link, index) => link.kind === 'preview' ? (
          <ResultPreview key={`${link.previewTargetId}-${index}`} resultId={result.id} targetId={link.previewTargetId} path={link.path} label={link.label} onFeedback={onFeedback} />
        ) : (
          resultLinkUrl(link.url) ? (
            <Button asChild variant="secondary" size="xs" className="inline-flex items-center gap-1.5"><a key={`${link.url}-${index}`}
              href={resultLinkUrl(link.url)!}
              target="_blank"
              rel="noopener noreferrer">
              <ExternalLink size={12} />{link.label}
            </a></Button>
          ) : <span key={index} className="text-xs text-muted-foreground">{link.label}: unavailable link</span>
        ))}
      </div>
    </div>
  );
}

export function ResultPreview({ resultId, targetId, path, label, onFeedback }: {
  resultId: string; targetId: string; path?: string; label: string;
  onFeedback?: (context: WorkResultFeedbackContext) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  // Starting a server (and possibly a tunnel) requires a deliberate click.
  const open = useMutation({
    mutationFn: () => workResultsApi.openPreview(resultId, targetId, pickReachability() === 'remote'),
    retry: false,
  });
  const state = useQuery({
    queryKey: ['results', resultId, 'preview', targetId, open.submittedAt],
    queryFn: () => workResultsApi.preview(resultId, targetId),
    enabled: expanded && open.isSuccess,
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
  const { mutate: start } = open;
  const setupFinished = started?.setupStatus === 'running' && current && current.setupStatus !== 'running';
  useEffect(() => {
    if (expanded && setupFinished) start();
  }, [expanded, setupFinished, start]);

  const sameServer = started && current && started.activeRemoteProviderId === current.activeRemoteProviderId
    && (started.port == null || (current.serverStatus === 'running' && current.port === started.port));
  const preview = resolvePreviewSrc(current && sameServer ? { ...current, remoteUrl: started.remoteUrl } : current ?? null);
  const url = previewPageUrl(preview.url, path);
  const busy = open.isPending || current?.serverStatus === 'starting' || current?.setupStatus === 'running';
  return (
    <div className={expanded ? 'w-full min-w-0 space-y-2 text-xs' : undefined}>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={() => {
            if (!expanded && !open.isPending) start();
            setExpanded(!expanded);
          }}
          aria-expanded={expanded}
          size="sm"
        >
          {busy && expanded ? <Loader2 className="animate-spin" /> : <Globe />}
          {expanded ? 'Close preview' : label}
        </Button>
        {expanded && url && (
          <Button asChild variant="ghost" size="xs">
            <a href={url} target="_blank" rel="noopener noreferrer"><ExternalLink />Open in new tab</a>
          </Button>
        )}
        {onFeedback && <Button
          onClick={() => onFeedback({ previewTargetId: targetId })}
          variant="ghost"
          size="xs"
          className="ml-auto"
        ><MessageSquare />Discuss preview</Button>}
      </div>
      {expanded && (
        <div className="space-y-2">
          {busy && <span role="status">{current?.setupStatus === 'running' ? 'Finishing setup…' : 'Starting preview…'}</span>}
          {(open.error || state.error) && <p role="alert" className="text-destructive">{apiErrorText(open.error ?? state.error)}</p>}
          {current?.message && <p className="text-muted-foreground">{current.message}</p>}
          {started?.remoteError && <p className="text-muted-foreground">{started.remoteError.message} {started.remoteError.hint}</p>}
          {url ? (
            <iframe sandbox="allow-scripts allow-forms allow-popups allow-downloads" src={url} title={label} className="h-80 w-full rounded border bg-white" />
          ) : !busy && (
            <Button onClick={() => start()} variant="secondary" size="xs">
              {open.error || started?.remoteError || state.error ? 'Try again' : 'Restart preview'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

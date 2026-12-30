'use client';

import type { MouseEvent } from 'react';
import { AppWindow, ExternalLink, MessageSquare } from 'lucide-react';
import { previewHost } from '@/components/chat-ui/artifacts/artifact-preview-store';
import { MessageFileChip } from '@/components/chat-ui/artifacts/message-file-chip';
import { Button } from '@/components/system/button';
import type { WorkResultFeedbackContext } from '@/lib/api/results';
import type { WorkResultLink, WorkResultRecord } from '@/db/types';
import { requestAppPreview } from '@/components/executions/workbench/view-request';
import { HomeLink } from '@/components/home/home-link';
import { useOptionalWorkNavigation } from '@/contexts/work-context';
import { closeResultsModal } from '@/lib/client/results-modal';
import { resultLinkUrl } from './presentation';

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
          <ResultPreview key={`${link.previewTargetId}-${index}`} result={result} link={link} onFeedback={onFeedback} />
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

/**
 * Opens the app a handoff is about where a chat's app always is: its Preview
 * tab, at the page the handoff saved. This click is what starts it. From
 * outside the chat (Results, a handoff's own address) it goes to the chat
 * first, and stays a real link there.
 */
export function ResultPreview({ result, link, onFeedback }: {
  result: WorkResultRecord;
  link: Extract<WorkResultLink, { kind: 'preview' }>;
  onFeedback?: (context: WorkResultFeedbackContext) => void;
}) {
  const navigation = useOptionalWorkNavigation();
  const { sourceChatSessionId: chatId, sourceExecutionId: executionId } = result;
  if (!chatId || !executionId) return <span className="text-xs text-muted-foreground">{link.label}: its chat was removed</span>;
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (previewHost(event.currentTarget) === `execution:${executionId}`) {
      event.preventDefault();
      requestAppPreview(executionId, link.path);
      return;
    }
    requestAppPreview(chatId, link.path);
    if (!navigation) return;
    event.preventDefault();
    closeResultsModal();
    navigation.openExecution(chatId);
  };
  return (
    <div className="flex max-w-full flex-wrap items-center gap-2">
      <Button asChild size="sm"><HomeLink href={`/?session=${encodeURIComponent(chatId)}`} onClick={open}>
        <AppWindow /><span className="min-w-0 wrap-anywhere">{link.label}</span>
      </HomeLink></Button>
      {onFeedback && <Button
        onClick={() => onFeedback({ previewTargetId: link.previewTargetId })}
        variant="ghost"
        size="xs"
        className="ml-auto"
      ><MessageSquare />Discuss preview</Button>}
    </div>
  );
}

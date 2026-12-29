'use client';

import { useMemo } from 'react';
import { ExternalLink, Globe, MessageSquare } from 'lucide-react';
import { ArtifactButton } from '@/components/chat-ui/artifacts/artifact-button';
import type { ArtifactPreview } from '@/components/chat-ui/artifacts/artifact-preview-provider';
import { MessageFileChip } from '@/components/chat-ui/artifacts/message-file-chip';
import { Button } from '@/components/system/button';
import type { WorkResultFeedbackContext } from '@/lib/api/results';
import type { WorkResultRecord } from '@/db/types';
import { appPreviewName, resultLinkUrl } from './presentation';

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

/** Opens the live app a handoff links to in the shared viewer. The app starts there, once this is pressed. */
export function ResultPreview({ resultId, targetId, path, label, onFeedback }: {
  resultId: string; targetId: string; path?: string; label: string;
  onFeedback?: (context: WorkResultFeedbackContext) => void;
}) {
  const preview = useMemo<ArtifactPreview>(() => ({ kind: 'app', resultId, targetId, path, name: appPreviewName(label) }), [resultId, targetId, path, label]);
  return (
    <div className="flex max-w-full flex-wrap items-center gap-2">
      <ArtifactButton preview={preview} icon={<Globe />}>{label}</ArtifactButton>
      {onFeedback && <Button
        onClick={() => onFeedback({ previewTargetId: targetId })}
        variant="ghost"
        size="xs"
        className="ml-auto"
      ><MessageSquare />Discuss preview</Button>}
    </div>
  );
}

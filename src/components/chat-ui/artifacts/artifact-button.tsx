'use client';

import { useCallback, useState, type ReactNode } from 'react';
import { Button } from '@/components/system/button';
import { OpensIcon } from './artifact-card';
import { useArtifactCardMode, useArtifactPreview, useArtifactPreviewCard, type ArtifactPreview } from './artifact-preview-provider';

/**
 * A button that opens `preview` where the chat's cards open theirs: beside
 * the chat, or large. Its last icon says which, and it stays pressed while
 * its file is in sight. Previous and Next stop at it, as at a card.
 */
export function ArtifactButton({ preview, icon, children }: { preview: ArtifactPreview; icon: ReactNode; children: ReactNode }) {
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const open = useArtifactPreview();
  const mode = useArtifactCardMode(button);
  const cardRef = useArtifactPreviewCard(preview);
  const ref = useCallback((node: HTMLButtonElement | null) => {
    setButton(node);
    return cardRef(node);
  }, [cardRef]);
  const shown = mode === 'shown';
  return (
    <Button ref={ref} type="button" size="sm" pressed={shown} aria-current={shown || undefined}
      data-artifact-card=""
      onClick={event => open(preview, event.currentTarget)}>
      {icon}<span className="min-w-0 wrap-anywhere">{children}</span><OpensIcon mode={mode} className="text-muted-foreground" />
    </Button>
  );
}

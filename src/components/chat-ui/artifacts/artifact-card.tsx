'use client';
import { Card } from '@/components/system/card';
import { MenuAction } from '@/components/system/menu-action';

import { useCallback, useState, type ComponentProps, type ReactNode } from 'react';
import { Expand, PanelLeft, PanelRight } from 'lucide-react';
import { Tip } from '@/components/ui/tip';
import { usePreviewVisibility } from '@/hooks/use-preview-visibility';
import { cn } from '@/lib/utils';
import { useArtifactCardMode, useArtifactPreview, useArtifactPreviewCard, type ArtifactPreview } from './artifact-preview-provider';
import type { CardMode } from './artifact-preview-store';

/** How a card sits in the chat. `tile` is the thumbnail alone, for the row
 * along the bottom of a person's message (`MessageFileStrip`), where the words
 * already name each file. The row draws its marks around it, against the
 * message, since any mark on the picture itself vanishes on some pictures. */
export type ArtifactCardLayout = { tile?: boolean };

/** Where a card opens its file: the panel on that side of the chat, or large. */
export function OpensIcon({ mode, size = 12, className }: { mode: CardMode; size?: number; className?: string }) {
  const Icon = mode === 'large' ? Expand : mode === 'left' ? PanelLeft : PanelRight;
  return <Icon size={size} aria-hidden className={className} />;
}

/** A chat artifact's card. Clicking opens `preview` beside the chat, as a
 * tab in the panel next to it, or in the large dialog, whichever the person
 * last chose (`preview-place.ts`). Either way Previous and Next move through
 * the other cards in the same chat. The corner icon says which, and the
 * card whose file is beside the chat is marked. `children` is the
 * thumbnail, mounted only near the viewport. */
export function ArtifactCard({ name, icon, details, preview, tile, children, ...props }: Omit<ComponentProps<'button'>, 'onClick' | 'ref'> & ArtifactCardLayout & { name: string; icon: ReactNode; details?: ReactNode; preview: ArtifactPreview }) {
  const [overTitle, setOverTitle] = useState(false);
  const [card, setCard] = useState<HTMLButtonElement | null>(null);
  const open = useArtifactPreview();
  const mode = useArtifactCardMode(card);
  const { ref: visibilityRef, visible } = usePreviewVisibility();
  const cardRef = useArtifactPreviewCard(preview);
  const ref = useCallback((node: HTMLButtonElement | null) => {
    setCard(node);
    const observed = visibilityRef(node);
    const registered = cardRef(node);
    return () => { observed?.(); registered?.(); };
  }, [visibilityRef, cardRef]);
  const shown = mode === 'shown';
  if (tile) return (
    <Tip label={details ?? name} side="bottom">
      <Card as="button" padding="none" surface="pane" ref={ref} type="button" {...props}
        data-artifact-card="" aria-current={shown || undefined}
        onClick={event => open(preview, event.currentTarget)}
        className="relative inline-flex w-32 shrink-0 overflow-hidden">
        <span className="relative block aspect-[3/2] w-full overflow-hidden bg-muted/40">{visible && children}</span>
      </Card>
    </Tip>
  );
  return (
    // Opaque, so a card reads the same in a person's message bubble, whose
    // colors invert, as in the transcript.
    <Card as="span" padding="none" surface="pane" selected={shown}
      className="relative my-1 mx-0.5 inline-flex w-60 max-w-full flex-col overflow-hidden align-middle transition-colors">
      <span className="relative block aspect-[3/2] w-full overflow-hidden bg-muted/40">{visible && children}</span>
      <Tip
        label={overTitle ? details ?? name : undefined}
        side="bottom"
        onlyWhenTextHidden={details == null}
        onFocus={() => setOverTitle(true)}
        onBlur={() => setOverTitle(false)}
        onPointerLeave={() => setOverTitle(false)}
        onPointerMove={event => {
          // The button's stretched click target covers the image, but hover
          // details belong to its visible filename footer only.
          const bounds = event.currentTarget.getBoundingClientRect();
          setOverTitle(event.clientY >= bounds.top && event.clientY <= bounds.bottom && event.clientX >= bounds.left && event.clientX <= bounds.right);
        }}
      >
        <MenuAction
          density="compact"
          selected={shown}
          ref={ref}
          type="button"
          {...props}
          data-artifact-card=""
          aria-current={shown || undefined}
          onClick={event => open(preview, event.currentTarget)}
          className="flex w-full items-center gap-1.5 text-left after:absolute after:inset-0 after:content-['']"
        >
          {icon}<span className="min-w-0 flex-1 truncate">{name}</span><OpensIcon mode={mode} className={cn('shrink-0', shown ? 'text-primary' : 'text-muted-foreground')} />
        </MenuAction>
      </Tip>
    </Card>
  );
}

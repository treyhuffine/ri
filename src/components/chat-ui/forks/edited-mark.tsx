'use client';

import { useState } from 'react';
import { ArrowUpRight, Pencil } from 'lucide-react';
import { HomeLink } from '@/components/home/home-link';
import { Button } from '@/components/system/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/system/dialog';
import { InlineAction } from '@/components/system/inline-action';
import { Tip } from '@/components/ui/tip';
import { ChatPreviewMessages } from '@/components/workspaces/chat-preview-messages';
import { useOptionalWorkNavigation } from '@/contexts/work-context';
import { executionView, viewHref } from '@/lib/client/active-view';

/**
 * Under a message the person changed. It opens what the chat said before,
 * which is in a closed chat of its own (docs/forking-chats.md, "Changing a
 * message"). Reading it there leaves that chat closed. Opening it in a tab is
 * how to go on from it instead.
 */
export function EditedMark({ versionId }: { versionId: string }) {
  const [open, setOpen] = useState(false);
  const navigation = useOptionalWorkNavigation();
  return (
    <>
      <Tip label="See it before your change">
        <InlineAction type="button" purpose="caption" onClick={() => setOpen(true)} className="mt-0.5 flex items-center gap-1 self-end">
          <Pencil size={10} aria-hidden />Edited
        </InlineAction>
      </Tip>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent aria-describedby={undefined} size="lg">
          <DialogHeader><DialogTitle>Earlier version</DialogTitle></DialogHeader>
          <div className="-mx-2 flex h-[min(420px,60dvh)] min-h-0 flex-col">
            <ChatPreviewMessages sessionId={versionId} size="pane" />
          </div>
          <DialogFooter>
            <Button asChild variant="secondary">
              <HomeLink href={viewHref(executionView(versionId, undefined, true))} prefetch={false} onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                setOpen(false);
                if (!navigation?.openLinkedChat) return;
                event.preventDefault();
                navigation.openLinkedChat(versionId);
              }}>Open in a tab <ArrowUpRight size={13} /></HomeLink>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

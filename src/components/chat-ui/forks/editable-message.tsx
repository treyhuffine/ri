'use client';

import { useCallback, useContext, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Loader2, Pencil } from 'lucide-react';
import { ChatInputEditor, type ChatInputEditorHandle } from '@/components/chat/editor/chat-input-editor';
import { hasDraft, isDraftOf, removeDraft, saveDraft } from '@/components/chat/editor/draft-storage';
import { TurnChangesProvider } from '@/components/chat-ui/turn-changes/context';
import { useHomeDocumentScope } from '@/components/home/home-context';
import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { useMentionSources } from '@/hooks/use-mention-sources';
import { useTouchFirst } from '@/hooks/use-touch-first';
import { useTurnChanges } from '@/hooks/use-turn-changes';
import type { ChatEventDTO } from '@/lib/api/dto/chat-event';
import { listNonFileMarkers } from '@/lib/entity-refs/parse-markers';
import { trpcClient } from '@/lib/trpc/client';
import { messageDraft, type ReferenceTitle } from './edited-draft';
import { FilesOffer, FORK_TURNS } from './files-offer';
import { ForkContext, type ForkControls } from './fork-actions';

type Message = Pick<ChatEventDTO, 'id' | 'sessionId' | 'content' | 'attachments'>;

/** Kept like any draft, so changed words outlive a look at another chat, and the message is still open on the way back. */
const editKey = (eventId: string) => `edit:${eventId}`;

/**
 * One of the person's messages, which they can change where it is and send
 * again. `children` draws it, with the button that opens it when it can be.
 */
export function EditableMessage({ event, canEdit, children }: { event: Message; canEdit: boolean; children: (edit: ReactNode) => ReactNode }) {
  const controls = useContext(ForkContext);
  const scope = useHomeDocumentScope();
  const [editing, setEditing] = useState(() => !!controls && hasDraft(editKey(event.id), scope));
  if (controls && editing) return <MessageEditor event={event} controls={controls} onClose={() => setEditing(false)} />;
  return children(controls && canEdit && <EditButton event={event} disabled={controls.pending} onOpen={() => setEditing(true)} />);
}

function EditButton({ event, disabled, onOpen }: { event: Message; disabled: boolean; onOpen: () => void }) {
  const scope = useHomeDocumentScope();
  const touch = useTouchFirst();
  const open = async () => {
    const content = event.content ?? '';
    const titles = await referenceTitles(content);
    // Already being changed in another window: this opens the same words.
    if (!hasDraft(editKey(event.id), scope)) saveDraft(editKey(event.id), messageDraft(content, event.attachments ?? [], titles), scope);
    onOpen();
  };
  return (
    <IconButton type="button" label="Edit" tooltip="Edit and send again" variant="ghost" size={touch ? 'touch' : 'xs'} reveal disabled={disabled} onClick={() => void open()}>
      <Pencil size={11} />
    </IconButton>
  );
}

/** Nothing happens to the chat or its files in here until the person says so. */
function MessageEditor({ event, controls, onClose }: { event: Message; controls: ForkControls; onClose: () => void }) {
  const scope = useHomeDocumentScope();
  const touch = useTouchFirst();
  const editor = useRef<ChatInputEditorHandle>(null);
  const mentions = useMentionSources(controls.chatId);
  const { data: changes } = useTurnChanges(event.sessionId, true, FORK_TURNS);
  const [hasContent, setHasContent] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);

  const close = useCallback(() => {
    // The editor writes its draft once more as it goes, so it goes with nothing new to write.
    editor.current?.clear();
    removeDraft(editKey(event.id), scope);
    onClose();
  }, [event.id, scope, onClose]);
  // Sent or cancelled in another window, so it's over here too. Emptied there to be written again, it still has its draft.
  useEffect(() => {
    const follow = (stored: StorageEvent) => { if (isDraftOf(stored.key, editKey(event.id), scope) && !hasDraft(editKey(event.id), scope)) close(); };
    window.addEventListener('storage', follow);
    return () => window.removeEventListener('storage', follow);
  }, [event.id, scope, close]);
  const send = async () => {
    const box = editor.current;
    if (!box || sending || box.isEmpty() || box.hasPendingUploads()) return;
    setSending(true);
    const show = await controls.resend(event.id, { ...box.getMarkerOutput(), draft: box.snapshot() });
    setSending(false);
    if (!show) return;
    close();
    show();
  };
  // An open `@` or `/` menu takes Escape for itself before it gets here (`escape-guard.ts`).
  const onKeyDownCapture = (key: KeyboardEvent) => {
    if (key.key !== 'Escape' || key.nativeEvent.isComposing || sending) return;
    key.preventDefault();
    key.stopPropagation();
    close();
  };

  return (
    <div data-slot="message-editor" className="flex w-full min-w-0 flex-col gap-1.5">
      <div onKeyDownCapture={onKeyDownCapture} className="flex min-w-0 flex-col rounded-xl border border-border bg-card focus-within:border-primary/50">
        <ChatInputEditor
          ref={editor}
          ariaLabel="Edit your message"
          placeholder="Write your message"
          draftKey={editKey(event.id)}
          keepEmptyDraft
          disabled={sending}
          onContentChange={setHasContent}
          onPendingUploadsChange={setUploading}
          onSubmit={() => void send()}
          {...mentions}
        />
        <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1.5 px-2 pb-2">
          <span className="mr-auto px-1 text-[11px] text-muted-foreground">This chat stays as it is.</span>
          <div className="flex items-center gap-2">
            <Button type="button" size={touch ? 'touch' : 'xs'} variant="ghost" disabled={sending} onClick={close}>Cancel</Button>
            <Button type="button" size={touch ? 'touch' : 'xs'} variant="primary" disabled={!hasContent || uploading || sending} onClick={() => void send()}>
              {sending && <Loader2 size={12} className="animate-spin" />}Send in new tab
            </Button>
          </div>
        </div>
      </div>
      <TurnChangesProvider sessionId={event.sessionId} list={changes}>
        <FilesOffer
          beforeEventId={event.id}
          list={changes}
          words={{ changed: 'Files changed after this message.', restore: 'Restore files first', restored: 'The files are back to how they were before this message.' }}
          className="justify-end"
        />
      </TurnChangesProvider>
    </div>
  );
}

/** What a message's tasks and notes are called, for their chips. Without an answer they still say what kind they are. */
async function referenceTitles(content: string): Promise<Map<string, ReferenceTitle>> {
  const refs = listNonFileMarkers(content).flatMap((marker) => (marker.kind === 'task' || marker.kind === 'note' ? [`${marker.kind}:${marker.id}`] : []));
  if (refs.length === 0) return new Map();
  const { titles } = await trpcClient.entities.titlesGet.query({ query: { refs: refs.join(',') } }).catch(() => ({ titles: [] }));
  return new Map(titles.map((each) => [`${each.type}:${each.id}`, each]));
}

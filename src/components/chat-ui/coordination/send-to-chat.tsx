'use client';
import { MenuAction } from '@/components/system/menu-action';


import { Field } from '@/components/system/field';
import { NativeSelect } from '@/components/system/native-select';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { TextArea } from '@/components/system/text-area';
import { cn } from '@/lib/utils';
import { chatTitle, placeholderTitleClass, type TitledChat } from '@/lib/sessions/chat-title';

import { IconButton } from '@/components/system/icon-button';
import { Button, type ButtonSize } from '@/components/system/button';
import { useChatCapabilities } from '@/components/chat-ui/chat-capabilities';
import { useDeferredValue, useRef, useState } from 'react';
import { APP_NAME } from '@/constants/app';
import { Forward, Search } from 'lucide-react';
import { uuidv7 } from 'uuidv7';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Dialog, DialogTrigger, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/system/dialog';

import { useWorkspaces } from '@/hooks/use-workspaces';
import { useDefaultSelection } from '@/hooks/use-default-selection';
import { useHarnessModels } from '@/hooks/use-harness-models';
import { ModelControl, type LaunchHarnessSelection } from '@/components/workspaces/launcher/model-controls';
import { apiErrorText } from '@/lib/api/client';
import { trpcClient } from '@/lib/trpc/client';
import { HOTKEYS, matchesHotkey } from '@/constants/commands';
import { lastingEffort } from '@/lib/harness/options';
import { DEFAULT_HARNESS } from '@/lib/harness/registry';
import { toast } from 'sonner';

type SendToChatButtonProps = { eventId: string; sessionId: string; size?: ButtonSize };
/** `reveal` hides it until its message is hovered, like the buttons beside it. */
export function SendToChatButton({ eventId, sessionId, size = 'xs', reveal = false }: SendToChatButtonProps & { reveal?: boolean }) {
  const enabled = useChatCapabilities().coordination !== false;
  return enabled ? <AvailableSendToChatButton {...{ eventId, sessionId, size, reveal }} /> : null;
}
function AvailableSendToChatButton({ eventId, sessionId, size, reveal }: SendToChatButtonProps & { reveal: boolean }) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  return <Dialog open={open} onOpenChange={next => { if (!sending) setOpen(next); }}>
    <DialogTrigger asChild><IconButton
      type="button"
      label="Send to chat"
      tooltip="Share this message with another chat"
      variant="ghost"
      size={size}
      reveal={reveal}
      className="inline-flex items-center justify-center"
    ><Forward size={12} /></IconButton></DialogTrigger>
    {open && <SendToChatDialog eventId={eventId} sessionId={sessionId} size={size} onClose={() => setOpen(false)} onSendingChange={setSending} />}
  </Dialog>;
}
/** Where a send goes: a chat that's open to messages, or a new one in an agent. */
export type ChatDestination = { target: ChatTarget } | { launch: ChatLaunch };
export type ChatTarget = Awaited<ReturnType<typeof trpcClient.coordination.targets.query>>[number];
type ChatLaunch = NonNullable<Parameters<typeof trpcClient.coordination.forward.mutate>[0]['launch']>;

function SendToChatDialog({ eventId, sessionId, size, onClose, onSendingChange }: SendToChatButtonProps & { onClose: () => void; onSendingChange: (sending: boolean) => void }) {
  const [sendId] = useState(uuidv7);
  return <SendToChatWindow
    description="Share the full message and its attachments. Add directions if useful. No automatic answer is sent back."
    wordsLabel="Your directions, optional"
    placeholder="For example, review this feedback against your current changes."
    excludeSessionId={sessionId}
    size={size}
    onClose={onClose}
    onSendingChange={onSendingChange}
    send={async (to, directions) => {
      await trpcClient.coordination.forward.mutate({ sendId, sourceEventId: eventId, directions, ...('launch' in to ? { launch: to.launch } : { target: to.target.id }) });
      toast.success('Message saved for delivery.');
      return true;
    }}
  />;
}

/**
 * Pick a chat or start one, add words, and send, without leaving what's on
 * screen. A chat message and a note or task (`send-record-to-chat.tsx`) both
 * go through it, and each says what sending means. `send` returns false, having
 * said why, or throws, and the window stays open with everything as it was.
 * `onScreenId` is a chat open behind the window, listed first.
 */
export function SendToChatWindow({ description, wordsLabel, placeholder, excludeSessionId, onScreenId, size, returnFocus, onClose, onSendingChange, send: deliver }: {
  description: string;
  wordsLabel: string;
  placeholder: string;
  excludeSessionId?: string;
  onScreenId?: string | null;
  size?: ButtonSize;
  /** Where focus goes when it closes, for one no button of its own opened. */
  returnFocus?: HTMLElement | null;
  onClose: () => void;
  onSendingChange: (sending: boolean) => void;
  send: (to: ChatDestination, words: string) => Promise<boolean>;
}) {
  const modelRow = useRef<HTMLDivElement>(null);
  const defaults = useDefaultSelection();
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [workspaceId, setWorkspaceId] = useState('');
  const [target, setTarget] = useState<ChatTarget | null>(null);
  const [newChat, setNewChat] = useState(false);
  const [words, setWords] = useState('');
  const [selection, setSelection] = useState<LaunchHarnessSelection | null>(null);
  const harness = selection?.harness ?? defaults?.harness ?? DEFAULT_HARNESS;
  const model = selection ? selection.model ?? '' : defaults?.model ?? '';
  const effort = selection ? selection.effort : defaults?.effort ?? null;
  const variant = selection ? selection.variant : defaults?.variant ?? null;
  const serviceTier = selection ? selection.serviceTier : defaults?.serviceTier;
  const ultracode = selection ? selection.ultracode : defaults?.ultracode;
  const { models } = useHarnessModels(harness);
  const selectedModel = models.find(option => option.id === model) ?? null;
  const { data: agents = [] } = useWorkspaces({ status: 'active' });
  const { data: found = [], isLoading } = useQuery({ queryKey: ['coordination-targets', deferredSearch, workspaceId, excludeSessionId ?? ''], queryFn: () => trpcClient.coordination.targets.query({ search: deferredSearch, ...(workspaceId ? { workspaceId } : {}), ...(excludeSessionId ? { excludeSessionId } : {}) }) });
  const send = useMutation({ mutationFn: (to: ChatDestination) => deliver(to, words),
    meta: { carriesInput: true }, onMutate: () => onSendingChange(true), onSettled: () => onSendingChange(false), onSuccess: (went) => { if (went) onClose(); }, onError: error => toast.error(apiErrorText(error)) });
  const destination: ChatDestination | null = newChat
    ? workspaceId ? { launch: { workspaceId, ...(selection ? { provider: harness, ...(model ? { model } : {}), modelVariant: variant, effort: lastingEffort(effort), serviceTier, ultracode } : {}) } } : null
    : target ? { target } : null;
  const onScreen = found.find(chat => chat.id === onScreenId);
  const chats = onScreen ? [onScreen, ...found.filter(chat => chat !== onScreen)] : found;
  const submit = () => { if (destination && !send.isPending) send.mutate(destination); };
  // Center with auto margins, keeping transforms off the containing block
  // so in-tree model popovers can escape the dialog scroll container.
  return <DialogContent
    // What's behind has its own ⌘Enter, and would open its full page over these words.
    onKeyDown={(event) => {
      if (!matchesHotkey(event.nativeEvent, HOTKEYS.sendMessageAnywhere)) return;
      event.preventDefault();
      event.stopPropagation();
      submit();
    }}
    // On a phone the keyboard would cover the chats to pick from.
    onOpenAutoFocus={size === 'touch' ? (event) => { event.preventDefault(); if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus(); } : undefined}
    onCloseAutoFocus={returnFocus ? (event) => { event.preventDefault(); returnFocus.focus({ preventScroll: true }); } : undefined} className="min-w-0 max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-x-hidden overflow-y-auto sm:max-w-lg" style={{ inset: '0', margin: 'auto', height: 'fit-content', translate: 'none', transform: 'none', animation: 'none' }}><DialogHeader><DialogTitle>Send to chat</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
    <div className="min-w-0 space-y-3">
      <Field
        autoFocus={size !== 'touch'}
        aria-label="Search chats"
        placeholder="Search chats"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        className={'min-w-0 flex-1'}
        leading={<Search />}
      />
      <NativeSelect
        aria-label="Filter by agent"
        controlClassName={cn('min-w-0 max-w-[min(16rem,75%)]', 'w-auto')}
        value={workspaceId}
        onChange={(event) => {
          setWorkspaceId(event.target.value);
          setTarget(null);
        }}
        label="Agent"
        orientation="horizontal"
        className="w-auto"
      >
        <option value="">All agents</option>
        {agents.map((agent) => (
          <option key={agent.id} value={agent.id}>
            {agent.name}
          </option>
        ))}
      </NativeSelect>
      <RadioGroup orientation="horizontal" aria-label="Chat target" value={newChat ? 'new' : 'existing'} onValueChange={value => setNewChat(value === 'new')} className="flex gap-3">
        <label className="flex items-center gap-2 text-xs"><RadioGroupItem value="existing" />Existing chat</label>
        <label className="flex items-center gap-2 text-xs"><RadioGroupItem value="new" />New chat</label>
      </RadioGroup>
      {newChat ? <div className="space-y-2 rounded-lg border p-3"><p className="text-xs text-muted-foreground">{workspaceId ? 'Start a new chat in the selected agent.' : 'Choose an agent above for the new chat.'}</p><div ref={modelRow} className="flex flex-wrap gap-2"><ModelControl rowRef={modelRow} size={size === 'touch' ? 'touch' : 'compact'} selection={{ harness, model }} label={selectedModel?.label ?? (model || 'Default model')} variant={variant} effort={effort} serviceTier={serviceTier} ultracode={ultracode} onChange={setSelection} onEffortChange={next => setSelection({ harness, model, variant, effort: next, serviceTier, ultracode })} /></div></div>
        : <div className="min-w-0 max-h-56 overflow-x-hidden overflow-y-auto rounded-lg border" aria-label="Chats by recent activity">{isLoading ? <p className="p-3 text-xs text-muted-foreground">Loading chats…</p> : chats.length === 0 ? <p className="p-3 text-xs text-muted-foreground">No matching chats.</p> : chats.map(chat => <MenuAction key={chat.id} type="button" aria-pressed={target?.id === chat.id} onClick={() => setTarget(chat)} className="block w-full text-left"><TargetTitle chat={chat} /><span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{chat.agentName ?? APP_NAME} · {chat === onScreen ? 'Open now' : new Date(chat.lastActivityAt ?? chat.updatedAt).toLocaleString()}</span></MenuAction>)}</div>}
      <TextArea
        value={words}
        onChange={(event) => setWords(event.target.value)}
        rows={3}
        controlClassName="w-full"
        placeholder={placeholder}
        label={wordsLabel}
      />
      <div className="flex justify-end gap-2"><Button
        type="button"
        disabled={send.isPending}
        onClick={onClose}
        variant="ghost"
        size={size === 'touch' ? 'touch' : 'md'}
      >Cancel</Button><Button
        type="button"
        disabled={send.isPending || !destination}
        onClick={submit}
        variant="primary"
        size={size === 'touch' ? 'touch' : 'md'}
      >{send.isPending ? 'Sending…' : 'Send to chat'}</Button></div>
    </div>
  </DialogContent>;
}

/** A chat to send to, by its title, or its first message until it has one. */
function TargetTitle({ chat }: { chat: TargetNames }) {
  const { text, kind } = targetTitle(chat);
  return <span className={cn('block truncate text-sm font-medium', placeholderTitleClass(kind))}>{text}</span>;
}

type TargetNames = TitledChat & { type: string; workspaceId: string | null };
export function targetTitle(chat: TargetNames) {
  const main = chat.type === 'coordinator' && !chat.label;
  return main
    ? { text: chat.workspaceId ? 'Agent main chat' : 'Main chat', kind: 'title' as const }
    : chatTitle(chat, { untitled: 'Untitled chat' });
}

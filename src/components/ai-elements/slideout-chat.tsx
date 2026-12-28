'use client'

import { OverlaySurface } from '@/components/system/overlay';
import { IconButton } from '@/components/system/icon-button';
import { Button } from '@/components/system/button';
import { apiErrorStatus } from '@/lib/api/client';

import { entityKeys } from '@/lib/query/entity-keys';
import { trpcClient } from '@/lib/trpc/client';
import { rpcQuery } from '@/lib/trpc/request-options';

import { HarnessChatSession } from '@/components/chat/harness-chat';
import type { NoteRecord, TaskRecord } from '@/db/types';
import { useRuntimeStatus } from '@/hooks/use-execution';
import { replacementChat, useStartWithDraft, type ReplacementChat } from '@/hooks/use-replacement-chat';
import { apiErrorText } from '@/lib/api/client';
import { hasRuntimeActivity } from '@/lib/executor/runtime-status';
import { cn } from '@/lib/utils';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, MessageSquare, MessageSquarePlus, RefreshCw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';


const CHAT_PANEL_MIN_WIDTH = 420

type DocumentType = 'task' | 'note'
type DocumentData = TaskRecord | NoteRecord

// ─── Hook ─────────────────────────────────────────────────────

/**
 * The in-document (note/task) chat, backed by a focused `type='content'`
 * harness session (the user's Claude/Codex subscription) rather than a
 * direct API-key model. GET has ensure semantics — the server creates the
 * session if none exists — so once loaded `sessionId` is stable across
 * reopens (persistent thread). `newChat` archives it and starts fresh.
 *
 * `status` is kept for the slideouts' `aiBusy` check: it tracks the session's
 * live run state (the harness turn) so they can guard doc edits while the
 * agent is mid-change. When a turn finishes we refetch the entity so the
 * AI's edits land in the editor immediately.
 */
export function useDocumentChat(documentType: DocumentType, document: DocumentData | null, enabled = true) {
  const qc = useQueryClient()
  const entityId = document?.id ?? null
  const queryKey = ['document-chat', documentType, entityId] as const

  const query = useQuery({
    queryKey,
    queryFn: () =>
      trpcClient.documentChat.list.query({query: rpcQuery({"entityType": documentType, "entityId": entityId})}),
    enabled: enabled && !!entityId,
    staleTime: 30_000,
  })

  const sessionId = query.data?.session.id ?? null
  const runtime = useRuntimeStatus(sessionId)
  const isActive = hasRuntimeActivity(runtime.data)

  // Root and detached child work can both edit this entity. Keep the editor
  // guarded until both axes are idle, then refetch once so late child edits
  // are visible.
  const prevActive = useRef(isActive)
  useEffect(() => {
    if (prevActive.current && !isActive) {
      qc.invalidateQueries({ queryKey: entityKeys.tasks.all })
      qc.invalidateQueries({ queryKey: entityKeys.notes.all })
      if (entityId) {
        qc.invalidateQueries({ queryKey: [documentType, entityId] })
        qc.invalidateQueries({ queryKey: ['deck'] })
        // The agent may have changed the document: the change banner and the
        // agent-first brief both key off these.
        qc.invalidateQueries({ queryKey: ['entity-versions', documentType, entityId] })
        qc.invalidateQueries({ queryKey: ['entity-brief', documentType, entityId] })
      }
    }
    prevActive.current = isActive
  }, [isActive, qc, documentType, entityId])

  const withDraft = useStartWithDraft()
  const newChat = useMutation({
    // Optional provider/model = the composer's "switch provider" → fresh chat
    // on the chosen provider. No args (void) = a plain new chat on the default.
    mutationFn: (opts: ReplacementChat | void) => {
      const { draft, ...choice } = opts ?? {}
      return withDraft(trpcClient.documentChat.create.mutate({ body: { entityType: documentType, entityId: entityId ?? '', ...choice } }), draft)
    },
    onError: (error) => toast.error('Could not start a new chat', { description: apiErrorText(error) }),
    onSuccess: (data) => qc.setQueryData(queryKey, data),
  })

  return {
    sessionId,
    // Cast (not narrow) so the property keeps the full union — the slideouts'
    // `aiBusy` check still compares against 'submitted'. The harness model
    // collapses submitted+streaming into a single "running" state, so only
    // 'streaming'/'ready' are ever produced.
    status: (isActive ? 'streaming' : 'ready') as DocumentChatStatus,
    isLoading: query.isLoading,
    error: query.error as unknown,
    refetch: query.refetch,
    newChat,
  }
}

type DocumentChatStatus = 'streaming' | 'submitted' | 'ready'

export type DocumentChatHandle = ReturnType<typeof useDocumentChat>

// ─── SlideoutChat ─────────────────────────────────────────────

interface SlideoutChatProps {
  /** Current slideout width — used to decide panel vs bubble */
  slideoutWidth: number
  /** Width threshold below which the chat collapses to a bubble */
  collapseThreshold?: number
  /** Label like "this task" or "this note" */
  contextLabel: string
  /** The chat instance from useDocumentChat */
  chat: DocumentChatHandle
  /** Whether the document is still loading */
  disabled: boolean
}

export function SlideoutChat({
  slideoutWidth,
  collapseThreshold = 740,
  contextLabel,
  chat,
  disabled,
}: SlideoutChatProps) {
  // Force bubble on mobile (<md = 768px). On md+, use the resize-driven threshold.
  const [isMobile, setIsMobile] = useState(false)
  useEffect(() => {
    const mql = window.matchMedia('(max-width: 767px)')
    const update = () => setIsMobile(mql.matches)
    update()
    mql.addEventListener('change', update)
    return () => mql.removeEventListener('change', update)
  }, [])

  const showPanel = !isMobile && slideoutWidth >= collapseThreshold

  if (showPanel) {
    return <ChatPanel contextLabel={contextLabel} chat={chat} disabled={disabled} />
  }
  return <ChatBubble contextLabel={contextLabel} chat={chat} disabled={disabled} touch={isMobile} />
}

// ─── Bubble mode ─────────────────────────────────────────────

function ChatBubble({
  contextLabel,
  chat,
  disabled,
  touch,
}: {
  contextLabel: string
  chat: DocumentChatHandle
  disabled: boolean
  touch: boolean
}) {
  const [bubbleOpen, setBubbleOpen] = useState(false)
  const active = chat.status === 'streaming'

  return (
    <>
      {bubbleOpen && (
        <OverlaySurface height="chat" kind="popover" padding="none" className="absolute bottom-16 right-4 z-50 w-80  flex flex-col overflow-hidden animate-in slide-in-from-bottom-2 fade-in duration-150">
          <ChatPanel
            contextLabel={contextLabel}
            chat={chat}
            disabled={disabled}
            compact
            onClose={() => setBubbleOpen(false)}
          />
        </OverlaySurface>
      )}

      <IconButton
        onClick={() => setBubbleOpen((o) => !o)}
        label="Toggle AI chat"
        variant="secondary"
          tone={active ? "working" : "neutral"}
          floating
        size={touch ? 'touch' : 'md'}
        className="absolute bottom-4 right-4 z-40 flex items-center justify-center"
      >
        {bubbleOpen ? <X size={18} /> : <MessageSquare size={18} />}
      </IconButton>
    </>
  )
}

// ─── Chat panel (shared between inline and bubble) ──────────

function ChatPanel({
  contextLabel,
  compact,
  chat,
  disabled,
  onClose,
}: {
  contextLabel: string
  compact?: boolean
  chat: DocumentChatHandle
  disabled: boolean
  onClose?: () => void
}) {
  return (
    <div
      className={cn(
        'flex flex-col bg-background overflow-hidden',
        compact ? 'flex-1' : 'border-l border-border',
      )}
      style={compact ? undefined : { width: CHAT_PANEL_MIN_WIDTH, minWidth: CHAT_PANEL_MIN_WIDTH }}
    >
      {/* Header — title, new-chat, and (bubble) close. */}
      <div className="flex items-center gap-2 px-3 h-11 flex-shrink-0 border-b border-border/60">
        <MessageSquare size={12} className="text-primary" />
        <span className="text-xs font-medium text-foreground">AI Assistant</span>
        <div className="ml-auto flex items-center gap-0.5">

            <IconButton
              onClick={() => chat.newChat.mutate()}
              disabled={disabled || !chat.sessionId || chat.newChat.isPending}
              label="New chat"
              tooltip="New chat"
              variant="ghost"
              size="sm"
            >
              <MessageSquarePlus size={14} />
            </IconButton>

          {onClose && (
            <IconButton
              onClick={onClose}
              label="Close chat"
              variant="ghost"
              size="sm"
            >
              <X size={14} />
            </IconButton>
          )}
        </div>
      </div>

      <ChatBody contextLabel={contextLabel} chat={chat} disabled={disabled} />
    </div>
  )
}

function ChatBody({
  contextLabel,
  chat,
  disabled,
}: {
  contextLabel: string
  chat: DocumentChatHandle
  disabled: boolean
}) {
  if (disabled || chat.isLoading || chat.newChat.isPending) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <Loader2 size={16} className="animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (chat.error || !chat.sessionId) {
    return (
      <div className="flex-1 flex items-center justify-center text-center px-6">
        <div>
          <p className="text-[12px] font-semibold text-foreground">Couldn&apos;t start the chat.</p>
          <p className="text-[11px] text-muted-foreground/80 mt-1">
            {apiErrorStatus(chat.error) !== undefined ? apiErrorText(chat.error) : 'The agent may not be set up yet.'}
          </p>
          <Button
            onClick={() => chat.refetch()}
            variant="ghost"
            size="sm"
            className="mt-3 inline-flex items-center gap-1"
          >
            <RefreshCw size={11} /> Retry
          </Button>
        </div>
      </div>
    )
  }

  // Reuse the same harness chat surface the coordinator + execution chats
  // use — transcript (with inline diff chips for the agent's edits), pending
  // input, and composer — keyed to this entity's content session.
  return (
    <div className="flex flex-1 min-h-0 flex-col" aria-label={`Chat about ${contextLabel}`}>
      <HarnessChatSession
        sessionId={chat.sessionId}
        // Opening a task/note should land the caret in the document title/body,
        // not the AI composer. Don't autofocus the composer in this surface.
        autoFocusComposer={false}
        onSwitchProvider={(next, draft) => chat.newChat.mutate(replacementChat(next, draft))}
        switchingProvider={chat.newChat.isPending}
      />
    </div>
  )
}

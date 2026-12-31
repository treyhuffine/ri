'use client';

import { Card } from '@/components/system/card';
import { Callout } from '@/components/system/callout';

import { useOptionalWorkActivity, useOptionalWorkNavigation } from '@/contexts/work-context';
import { trpc } from '@/lib/trpc/client';
import { areasApi } from '@/lib/api/areas';
import { notesApi } from '@/lib/api/notes';
import { tasksApi } from '@/lib/api/tasks';
import { entityKeys } from '@/lib/query/entity-keys';
import { trpcClient } from '@/lib/trpc/client';

import { NoteIcon } from '@/components/shared/note-icon';

import type { AreaRecord, ChatSessionWithExecution, NoteRecord, TaskRecord } from '@/db/types';
import { coverAttachmentUrl } from '@/lib/attachments/view';
import { resolveMime } from '@/lib/attachments/mime';
import { MessageFileChip } from '@/components/chat-ui/artifacts/message-file-chip';
import { describeTeamRecord } from '@/components/chat-ui/references/team-record';
import { useInMyRi, useLocatedRecord, useOpenTeamRecord, useTeamRecord } from '@/hooks/use-team-records';
import { splitRemoteId, type RemoteRecordKind } from '@/lib/entity-refs/parse-markers';
import type { TeamRecordView } from '@/lib/spaces/team-links';

import { calendarDaysUntil, formatLocalDate, isPastDate } from '@/lib/dates';
import { cn } from '@/lib/utils';
import { isSessionUnread } from '@/lib/utils/session-sort';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, Clock, FileText, Flame, Layers, LayoutList, Loader2, SquareTerminal, Target, Users, Zap } from 'lucide-react';
import { useRouter } from '@/lib/navigation';
import { type ReactNode } from 'react';
import { documentsView, executionView } from '@/lib/client/active-view'
import { opensInWindow } from '@/lib/client/open-window'
import { deckTasks } from '@/lib/deck/entries'
import type { DeckEntry } from '@/db/types'

// ─── Types ──────────────────────────────────────────────────

type EntityType = 'task' | 'note' | 'area' | 'deck' | 'execution'

interface EntitySegment {
  type: 'text' | 'entity' | 'file'
  content: string
  entityType?: EntityType
  entityId?: string
  /** The Home of a `[[task:<home>/<id>]]` marker, a record in a connected team. */
  homeId?: string
  /** A `[[file:<name>]]` marker: a file in the home's attachments folder. */
  fileName?: string
}

// ─── Parser ─────────────────────────────────────────────────

const ENTITY_PATTERN = /\[\[(task|note|area|deck|execution):([^\]]+)\]\]|\[\[file:([A-Za-z0-9_-]+\.[A-Za-z0-9]+)\]\]/g

export function parseEntityReferences(text: string): EntitySegment[] {
  const segments: EntitySegment[] = []
  let lastIndex = 0

  for (const match of text.matchAll(ENTITY_PATTERN)) {
    const matchStart = match.index!
    if (matchStart > lastIndex) {
      segments.push({ type: 'text', content: text.slice(lastIndex, matchStart) })
    }
    const remote = match[1] === 'task' || match[1] === 'note' || match[1] === 'area' ? splitRemoteId(match[2]) : null
    segments.push(
      match[3]
        ? { type: 'file', content: match[0], fileName: match[3] }
        : remote
          ? { type: 'entity', content: match[0], entityType: match[1] as EntityType, entityId: remote.id, homeId: remote.homeId }
          : { type: 'entity', content: match[0], entityType: match[1] as EntityType, entityId: match[2] },
    )
    lastIndex = matchStart + match[0].length
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', content: text.slice(lastIndex) })
  }

  return segments
}

// ─── Config ─────────────────────────────────────────────────

const ENTITY_CONFIG: Record<EntityType, {
  icon: typeof Target
  label: string
  borderColor: string
  iconColor: string
  fetch: (id: string) => Promise<unknown>
  queryKey: (id: string) => readonly unknown[]
}> = {
  task: {
    icon: Target,
    label: 'Task',
    borderColor: 'border-l-blue-500',
    iconColor: 'text-blue-500',
    fetch: (id) => tasksApi.get(id),
    queryKey: entityKeys.tasks.detail,
  },
  note: {
    icon: FileText,
    label: 'Note',
    borderColor: 'border-l-amber-500',
    iconColor: 'text-amber-500',
    fetch: (id) => notesApi.get(id),
    queryKey: entityKeys.notes.detail,
  },
  area: {
    icon: Layers,
    label: 'Area',
    borderColor: 'border-l-emerald-500',
    iconColor: 'text-emerald-500',
    fetch: (id) => areasApi.get(id),
    queryKey: entityKeys.areas.detail,
  },
  deck: {
    icon: LayoutList,
    label: 'Deck',
    borderColor: 'border-l-foreground',
    iconColor: 'text-foreground',
    fetch: (id) => trpcClient.deck.get.query({params: {id: id}}),
    queryKey: (id) => ['entity', 'deck', id],
  },
  execution: {
    icon: SquareTerminal,
    label: 'Execution',
    borderColor: 'border-l-violet-500',
    iconColor: 'text-violet-500',
    // The marker id is the chat session id — the same handle the
    // coordinator's oversight actions deal in.
    fetch: (id) => trpcClient.sessions.get.query({params: {id: id}}),
    queryKey: (id) => ['entity', 'execution', id],
  },
}

// ─── Helpers ────────────────────────────────────────────────

function formatDeadline(iso: string | null | undefined): string | null {
  const days = calendarDaysUntil(iso)
  if (days === null) return null
  if (days === 0) return 'Today'
  if (days === 1) return 'Tomorrow'
  if (days < 0) return `${Math.abs(days)}d overdue`
  if (days <= 7) return `In ${days}d`
  return formatLocalDate(iso, { month: 'short', day: 'numeric' })
}

function stripMarkdown(text: string): string {
  return text
    .replace(/#{1,6}\s/g, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/`(.+?)`/g, '$1')
    .replace(/\[(.+?)\]\(.+?\)/g, '$1')
    .replace(/^[-*]\s/gm, '')
    .trim()
}

// ─── Task Card ──────────────────────────────────────────────

function TaskCard({ data, onClick, opens }: { data: TaskRecord; onClick: () => void; opens: ReturnType<typeof opensInWindow> }) {
  const deadline = formatDeadline(data.hardDeadline)
  const isOverdue = isPastDate(data.hardDeadline)

  return (
    <Card as="button" padding="md" density="comfortable" shadow
      {...opens}
      onClick={onClick}
      className="flex items-start gap-2.5 w-full text-left"
    >
      <Target size={14} className={cn('flex-shrink-0 mt-0.5', ENTITY_CONFIG.task.iconColor)} />
      <div className="flex-1 min-w-0">
        <div className="text-xs font-medium text-foreground truncate">{data.title}</div>
        {data.description && (
          <div className="text-[11px] text-muted-foreground truncate mt-0.5">
            {stripMarkdown(data.description)}
          </div>
        )}
        <div className="flex items-center gap-2 mt-1.5 flex-wrap">
          {data.energy && (
            <span className={cn(
              'flex items-center gap-0.5 text-[10px] font-medium',
              data.energy === 'deep' ? 'text-orange-500' : 'text-sky-400',
            )}>
              {data.energy === 'deep' ? <Flame size={9} /> : <Zap size={9} />}
              {data.energy}
            </span>
          )}
          {data.effort && (
            <span className="text-[10px] text-muted-foreground font-medium">
              {data.effort}
            </span>
          )}
          {deadline && (
            <span className={cn(
              'flex items-center gap-0.5 text-[10px] font-medium',
              isOverdue ? 'text-destructive' : 'text-muted-foreground',
            )}>
              <Clock size={9} />
              {deadline}
            </span>
          )}
          {data.status === 'done' && (
            <span className="text-[10px] text-emerald-500 font-medium">Done</span>
          )}
        </div>
      </div>
    </Card>
  )
}

// ─── Note Card ──────────────────────────────────────────────

function NoteCard({ data, onClick, opens }: { data: NoteRecord; onClick: () => void; opens: ReturnType<typeof opensInWindow> }) {
  const preview = data.body ? stripMarkdown(data.body).slice(0, 120) : null

  return (
    <Card as="button" padding="md" density="comfortable" shadow
      {...opens}
      onClick={onClick}
      className="flex items-start gap-2.5 w-full text-left"
    >
      <NoteIcon body={data.body} size={14} className={cn('flex-shrink-0 mt-0.5', ENTITY_CONFIG.note.iconColor)} />
      <div className="flex-1 min-w-0">
        {data.title && (
          <div className="text-xs font-medium text-foreground truncate">{data.title}</div>
        )}
        {preview && (
          <div className={cn(
            'text-[11px] text-muted-foreground line-clamp-2',
            data.title ? 'mt-0.5' : '',
          )}>
            {preview}{preview.length >= 120 ? '...' : ''}
          </div>
        )}
      </div>
    </Card>
  )
}

// ─── Area Card ──────────────────────────────────────────────

function AreaCard({ data }: { data: AreaRecord & { emoji?: string } }) {
  const coverUrl = coverAttachmentUrl(data.attachments)
  return (
    <Card padding="md" density="comfortable" shadow
      className="flex items-center gap-2.5 w-full"
    >
      {coverUrl ? (
        <img
          src={coverUrl}
          alt=""
          className="w-6 h-6 rounded-md object-cover flex-shrink-0 border border-border"
        />
      ) : data.emoji ? (
        <span className="w-6 h-6 rounded-md flex items-center justify-center text-sm flex-shrink-0 bg-accent/30 border border-border">
          {data.emoji}
        </span>
      ) : (
        <Layers size={14} className={cn('flex-shrink-0', ENTITY_CONFIG.area.iconColor)} />
      )}
      <div className="flex-1 min-w-0">
        <div className="text-xs font-medium text-foreground truncate">{data.name}</div>
        {data.description && (
          <div className="text-[11px] text-muted-foreground truncate mt-0.5">
            {data.description}
          </div>
        )}
      </div>
    </Card>
  )
}

// ─── Deck Card ───────────────────────────────────────────────

function DeckCard({ data, onClick }: { data: { id: string; framing?: string | null; items: DeckEntry[]; createdAt: string }; onClick: () => void }) {
  const itemCount = deckTasks(data.items ?? []).length

  return (
    <Card as="button" padding="md" density="comfortable" shadow
      onClick={onClick}
      className="flex items-start gap-2.5 w-full text-left"
    >
      <LayoutList size={14} className={cn('flex-shrink-0 mt-0.5', ENTITY_CONFIG.deck.iconColor)} />
      <div className="flex-1 min-w-0">
        <div className="text-xs font-medium text-foreground">
          Your new deck is ready
        </div>
        {data.framing && (
          <div className="text-[11px] text-muted-foreground truncate mt-0.5">
            {data.framing}
          </div>
        )}
        <div className="flex items-center gap-2 mt-1.5">
          <span className="text-[10px] text-muted-foreground font-medium">
            {itemCount} {itemCount === 1 ? 'task' : 'tasks'}
          </span>
          <span className="text-[10px] text-foreground font-medium">
            View deck
          </span>
        </div>
      </div>
    </Card>
  )
}

// ─── Execution Card ──────────────────────────────────────────

/**
 * Card for `[[execution:<sessionId>]]` references. Four data points, no
 * more: glyph, label, workspace, one status line. The card is a handle —
 * branch/PR/cost live one click away in the execution view. Actions on
 * executions are sentences to the coordinator, not chip menus, so click
 * = open, nothing else.
 */
function ExecutionCard({ data, onClick, opens }: { data: ChatSessionWithExecution; onClick: () => void; opens: ReturnType<typeof opensInWindow> }) {
  // Optional: this chip also renders in the standalone task/note slideout
  // chats, which have no DashboardProvider. There the live sets are absent
  // and we fall back to the persisted `data.status`.
  const activity = useOptionalWorkActivity()

  // Workspace name for context ("which repo is this?"). Shared cache key
  // across every execution card on screen — one fetch, many chips.
  const { data: workspaces } = useQuery({
    queryKey: trpc.workspaces.list.queryKey({}),
    queryFn: () => trpcClient.workspaces.list.query({}),
    enabled: !!data.workspaceId,
    staleTime: 60_000,
  })
  const workspaceName = workspaces?.find((w) => w.id === data.workspaceId)?.name ?? null

  // Same status priority as the rail: blocked beats running beats unread.
  // Live sets come from dashboard context (seeded by the rail poll + SSE),
  // so the chip agrees with the rail and with list_executions.
  const running = activity?.streamingSessionIds.has(data.id) ?? false
  const awaitingInput = activity?.pendingInputSessionIds.has(data.id) ?? false
  const unread = !running && isSessionUnread(data)
  const status = awaitingInput
    ? { text: 'Needs input', className: 'text-amber-500' }
    : running
      ? { text: 'Working', className: 'text-primary', pulse: true }
      : unread
        ? { text: 'Unread', className: 'text-primary' }
        : data.status === 'archived'
          ? { text: 'Archived', className: 'text-muted-foreground/70' }
          : { text: 'Idle', className: 'text-muted-foreground/70' }

  return (
    <Card as="button" padding="md" density="comfortable" shadow
      {...opens}
      onClick={onClick}
      className="flex items-start gap-2.5 w-full text-left"
    >
      <SquareTerminal size={14} className={cn('flex-shrink-0 mt-0.5', ENTITY_CONFIG.execution.iconColor)} />
      <div className="flex-1 min-w-0">
        <div className="text-xs font-medium text-foreground truncate">
          {data.label ?? 'Untitled execution'}
        </div>
        <div className="flex items-center gap-2 mt-1">
          <span className={cn('flex items-center gap-1 text-[10px] font-medium', status.className)}>
            {status.pulse && (
              <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
            )}
            {status.text}
          </span>
          {workspaceName && (
            <span className="text-[10px] text-muted-foreground truncate">{workspaceName}</span>
          )}
        </div>
      </div>
    </Card>
  )
}

// ─── Team record ────────────────────────────────────────────

/** A record in a connected team. Says what's wrong instead of "not found" when it can't be read. */
function TeamRecordCard({ kind, id, view }: { kind: RemoteRecordKind; id: string; view: TeamRecordView }) {
  const look = describeTeamRecord(kind, view)
  const open = useOpenTeamRecord()
  const config = ENTITY_CONFIG[kind]
  const Icon = config.icon
  const inner = (
    <>
      <Icon size={14} className={cn('flex-shrink-0 mt-0.5', config.iconColor)} />
      <div className="flex-1 min-w-0">
        <div className="text-xs font-medium text-foreground truncate">{look.label}</div>
        {look.reason && <div className="text-[11px] text-muted-foreground mt-0.5">{look.reason}</div>}
        {look.team && !look.reason && (
          <div className="flex items-center gap-2 mt-1.5 flex-wrap text-[10px] font-medium text-muted-foreground">
            <span className="flex items-center gap-1"><Users size={9} />{look.team}</span>
            {look.done && <span className="text-emerald-500">Done</span>}
            {look.archived && <span>Archived</span>}
          </div>
        )}
      </div>
    </>
  )
  const frame = cn('flex items-start gap-2.5 w-full rounded-lg border border-border border-l-2 bg-card px-3 py-2.5 text-left', config.borderColor, look.muted && 'opacity-70')
  return (
    <div className="my-1">
      {look.opens
        ? <Card as="button" padding="md" type="button" onClick={() => open(kind, id, view)} dimmed={look.muted} className="flex items-start gap-2.5 w-full text-left">{inner}</Card>
        : <div className={frame}>{inner}</div>}
    </div>
  )
}

function EntityLoading({ entityType }: { entityType: EntityType }) {
  const config = ENTITY_CONFIG[entityType]
  return (
    <Card padding="md" density="comfortable" shadow className="flex items-center gap-2 my-1">
      <Loader2 size={12} className="animate-spin text-muted-foreground" />
      <span className="text-[11px] text-muted-foreground">Loading {config.label.toLowerCase()}...</span>
    </Card>
  )
}

function EntityNotFound({ entityType, detail }: { entityType: EntityType; detail?: string }) {
  return (
    <Callout padding="md" density="row" shadow tone={"error"} className="flex items-center gap-2 my-1">
      <AlertCircle size={12} className="text-destructive" />
      <span className="text-[11px] text-muted-foreground">{detail ?? `${ENTITY_CONFIG[entityType].label} not found`}</span>
    </Callout>
  )
}

function RemoteEntity({ kind, homeId, id }: { kind: RemoteRecordKind; homeId: string; id: string }) {
  const inMyRi = useInMyRi()
  const record = useTeamRecord(kind, homeId, id, inMyRi)
  if (inMyRi && record.isLoading) return <EntityLoading entityType={kind} />
  const view: TeamRecordView = inMyRi && record.data ? record.data : { state: inMyRi ? 'unreachable' : 'unknown_home', homeId, teamName: null, title: null, status: null, localId: null }
  return <TeamRecordCard kind={kind} id={id} view={view} />
}

/** An ID that isn't in this Home may be in a team: old chats and agents that skipped `ref` write them bare. */
function MissingEntity({ kind, id }: { kind: RemoteRecordKind; id: string }) {
  const inMyRi = useInMyRi()
  const located = useLocatedRecord(kind, id, inMyRi)
  if (inMyRi && located.isLoading) return <EntityLoading entityType={kind} />
  if (located.data?.state === 'team') return <TeamRecordCard kind={kind} id={id} view={located.data.record} />
  const unreachable = located.data?.state === 'missing' ? located.data.unreachable : []
  return <EntityNotFound entityType={kind} detail={unreachable.length ? `${ENTITY_CONFIG[kind].label} not found in My Ri. ${unreachable.join(' and ')} can't be reached right now, so it may be there.` : undefined} />
}

// ─── EntityChip (coordinator) ──────────────────────────────

// Cheap sanity gate so LLM hallucinations like `[[area:null]]` don't hit the
// API. UUIDv7 (what we mint) always matches /^[0-9a-f-]{36}$/i — anything
// else is garbage, so skip the fetch and render "not found" inline.
function isPlausibleEntityId(id: string): boolean {
  return /^[0-9a-f-]{8,}$/i.test(id)
}

function EntityChip({ entityType, entityId }: { entityType: EntityType; entityId: string }) {
  const navigation = useOptionalWorkNavigation()
  const router = useRouter()
  const openTask = navigation?.openTask ?? ((id: string) => router.push(`/task/${id}`))
  const openNote = navigation?.openNote ?? ((id: string) => router.push(`/note/${id}`))
  const openDeck = navigation?.goHome ?? (() => router.push('/'))
  const openExecution = navigation?.openExecution ?? ((id: string) => router.push(`/?session=${encodeURIComponent(id)}`))
  const config = ENTITY_CONFIG[entityType]
  const validId = isPlausibleEntityId(entityId)

  const { data, isLoading, isError } = useQuery({
    queryKey: config.queryKey(entityId),
    queryFn: () => config.fetch(entityId),
    enabled: validId,
    retry: false,
    staleTime: 30_000,
  })

  if (!validId) return <EntityNotFound entityType={entityType} />

  if (isLoading) return <EntityLoading entityType={entityType} />

  if (isError || !data) {
    return entityType === 'task' || entityType === 'note' || entityType === 'area'
      ? <MissingEntity kind={entityType} id={entityId} />
      : <EntityNotFound entityType={entityType} />
  }

  if (entityType === 'task') {
    return (
      <div className="my-1">
        <TaskCard data={data as TaskRecord} opens={opensInWindow(documentsView({ type: 'task', id: entityId }))} onClick={() => openTask(entityId)} />
      </div>
    )
  }

  if (entityType === 'note') {
    return (
      <div className="my-1">
        <NoteCard data={data as NoteRecord} opens={opensInWindow(documentsView({ type: 'note', id: entityId }))} onClick={() => openNote(entityId)} />
      </div>
    )
  }

  if (entityType === 'area') {
    return (
      <div className="my-1">
        <AreaCard data={data as AreaRecord & { emoji?: string }} />
      </div>
    )
  }

  if (entityType === 'deck') {
    return (
      <div className="my-1">
        <DeckCard data={data as Parameters<typeof DeckCard>[0]['data']} onClick={() => openDeck()} />
      </div>
    )
  }

  if (entityType === 'execution') {
    return (
      <div className="my-1">
        <ExecutionCard
          opens={opensInWindow(executionView(entityId))}
          data={data as ChatSessionWithExecution}
          // Same navigation as clicking the rail row. Archived executions
          // auto-resume on open — that's the execution view's own behavior.
          onClick={() => openExecution(entityId)}
        />
      </div>
    )
  }

  return null
}

// ─── Message renderer with entity references ────────────────

interface EntityAwareTextProps {
  text: string
  renderMarkdown: (text: string, key: number) => ReactNode
}

export function EntityAwareText({ text, renderMarkdown }: EntityAwareTextProps) {
  const segments = parseEntityReferences(text)

  // No references — fast path
  if (segments.length === 1 && segments[0].type === 'text') {
    return <>{renderMarkdown(text, 0)}</>
  }

  return (
    <>
      {segments.map((segment, i) => {
        if (segment.type === 'file') {
          // A file the agent named from the attachments folder, shown as the
          // file (an image, text to expand, or a download), like one in a
          // user's message.
          const fileName = segment.fileName!
          return (
            <MessageFileChip
              key={i}
              variant="block"
              attachment={{ fileName, originalName: fileName, mimeType: resolveMime(null, fileName), size: 0, uploadedAt: '' }}
            />
          )
        }
        if (segment.type === 'entity' && segment.homeId) {
          return <RemoteEntity key={i} kind={segment.entityType as RemoteRecordKind} homeId={segment.homeId} id={segment.entityId!} />
        }
        if (segment.type === 'entity') {
          return (
            <EntityChip
              key={i}
              entityType={segment.entityType!}
              entityId={segment.entityId!}
            />
          )
        }
        return renderMarkdown(segment.content, i)
      })}
    </>
  )
}

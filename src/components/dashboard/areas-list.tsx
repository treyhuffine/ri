'use client';

import { StatusBadge } from '@/components/system/status-badge';
import { Button } from '@/components/system/button';
import { useCallback, useState, type ReactNode } from 'react'

import { GripVertical, Loader2, Plus } from 'lucide-react'
import {
  DndContext,
  closestCenter,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
  arrayMove,
  sortableKeyboardCoordinates,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useQueryClient } from '@tanstack/react-query'
import { useAreas, useUpdateArea } from '@/hooks/use-areas'
import { useDashboard } from '@/contexts/dashboard-context'
import { AreaCreateModal } from '@/components/dashboard/area-create-modal'
import type { AreaRecord } from '@/db/types'
import { coverAttachmentUrl } from '@/lib/attachments/view'
import { entityKeys } from '@/lib/query/entity-keys'
import { cn } from '@/lib/utils'

function SortableAreaRow({ area, onOpen }: { area: AreaRecord; onOpen: (id: string) => void }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: area.id })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  }

  const isArchived = area.status === 'archived'
  const coverUrl = coverAttachmentUrl(area.attachments)

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        'group border-b border-border last:border-b-0 transition-colors hover:bg-muted/20 cursor-pointer',
        isArchived && 'opacity-60',
        isDragging && 'opacity-50 z-50 bg-background shadow-lg'
      )}
      onClick={() => onOpen(area.id)}
    >
      <div className="flex items-center gap-2 px-4 py-2.5">
        <button
          className="touch-none p-0.5 rounded text-muted-foreground/30 hover:text-muted-foreground transition-colors cursor-grab active:cursor-grabbing flex-shrink-0"
          {...attributes}
          {...listeners}
          onClick={(e) => e.stopPropagation()}
        >
          <GripVertical size={12} />
        </button>

        {coverUrl ? (
          <img
            src={coverUrl}
            alt=""
            className="w-7 h-7 rounded-lg object-cover flex-shrink-0"
          />
        ) : area.emoji ? (
          <span className="text-lg flex-shrink-0">
            {area.emoji}
          </span>
        ) : null}

        <div className="flex-1 min-w-0">
          <span className={cn(
            'text-sm font-medium text-foreground truncate block',
            isArchived && 'line-through text-muted-foreground'
          )}>
            {area.name}
          </span>
          {area.description && (
            <span className="text-[10px] text-muted-foreground/60 truncate block">
              {area.description}
            </span>
          )}
        </div>

        <StatusBadge tone={(area.status === 'active' ? "success" : (area.status === 'inactive' ? "warning" : "neutral"))} className="flex-shrink-0">
          {area.status}
        </StatusBadge>
      </div>
    </div>
  )
}

/**
 * Your areas, in the order you drag them into: the sheet from More, and a tab
 * of its own where Home has tabs (docs/home-tabs.md). `lead` is what the
 * sheet has at the left of the top row.
 */
export function AreasList({ lead }: { lead?: ReactNode }) {
  const { data: areas = [], isLoading } = useAreas({ status: 'all' })
  const { openArea } = useDashboard()
  const updateArea = useUpdateArea()
  const queryClient = useQueryClient()
  const [showArchived, setShowArchived] = useState(false)
  const [createModalOpen, setCreateModalOpen] = useState(false)

  const activeAreas = areas.filter((a) => a.status !== 'archived')
  const archivedAreas = areas.filter((a) => a.status === 'archived')
  const displayedAreas = showArchived ? areas : activeAreas

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id) return

    const oldIndex = displayedAreas.findIndex((a) => a.id === active.id)
    const newIndex = displayedAreas.findIndex((a) => a.id === over.id)
    if (oldIndex === -1 || newIndex === -1) return

    const reordered = arrayMove([...displayedAreas], oldIndex, newIndex)

    // Optimistic update in cache
    queryClient.setQueryData(
      entityKeys.areas.list({ status: 'all' }),
      (prev: AreaRecord[] | undefined) => {
        if (!prev) return prev
        // Build a full list preserving any items not in displayedAreas
        const reorderedIds = new Set(reordered.map((a) => a.id))
        const others = prev.filter((a) => !reorderedIds.has(a.id))
        return [...reordered.map((a, i) => ({ ...a, sortOrder: i })), ...others]
      }
    )

    // Persist new sortOrder for each moved item
    reordered.forEach((area, i) => {
      if (area.sortOrder !== i) {
        updateArea.mutate({ id: area.id, sortOrder: i })
      }
    })
  }, [displayedAreas, queryClient, updateArea])

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Header */}
      <div className="flex items-center justify-between px-4 h-11 flex-shrink-0 border-b border-border">
        {lead}
        <Button
          onClick={() => setCreateModalOpen(true)}
          variant="ghost"
          size="sm"
          className="ml-auto flex items-center gap-1"
        >
          <Plus size={12} />
          New
        </Button>
      </div>

      {/* Area list */}
      <div className="flex-1 overflow-y-auto">
        {isLoading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 size={16} className="animate-spin text-muted-foreground" />
          </div>
        ) : displayedAreas.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-2">
            <p className="text-[11px]">No areas yet</p>
            <Button
              onClick={() => setCreateModalOpen(true)}
              variant="link"
              size="sm"
            >
              Create your first area
            </Button>
          </div>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={displayedAreas.map((a) => a.id)} strategy={verticalListSortingStrategy}>
              <div>
                {displayedAreas.map((area) => (
                  <SortableAreaRow key={area.id} area={area} onOpen={(id) => openArea(id)} />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        )}
      </div>

      {/* Footer */}
      {archivedAreas.length > 0 && (
        <div className="flex-shrink-0 border-t border-border px-4 py-2">
          <Button
            onClick={() => setShowArchived(!showArchived)}
            variant="ghost"
            size="sm"
          >
            {showArchived
              ? 'Hide archived'
              : `Show ${archivedAreas.length} archived`}
          </Button>
        </div>
      )}
      <AreaCreateModal open={createModalOpen} onOpenChange={setCreateModalOpen} />
    </div>
  )
}

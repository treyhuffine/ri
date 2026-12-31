'use client';
import { SheetFrame } from '@/components/system/sheet';

import { DialogPrimitive as Dialog } from '@/components/system/dialog';

import { IconButton } from '@/components/system/icon-button';
import { useCallback, useRef, useState } from 'react'

import { X } from 'lucide-react'
import { AreasList } from '@/components/dashboard/areas-list'
import { cn } from '@/lib/utils'
import { useEnterTransition } from '@/hooks/use-enter-transition'

const DEFAULT_WIDTH = 560
const MIN_WIDTH = 380
const MAX_WIDTH = 800

interface AreasSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function AreasSheet({ open, onOpenChange }: AreasSheetProps) {
  const [width, setWidth] = useState(DEFAULT_WIDTH)
  const [isResizing, setIsResizing] = useState(false)
  // Slides in two frames after opening (see the hook).
  const isVisible = useEnterTransition(open)
  const containerRef = useRef<HTMLDivElement>(null)

  // Drag to resize
  const handleResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      setIsResizing(true)
      const startX = e.clientX
      const startWidth = width

      const handleMouseMove = (e: MouseEvent) => {
        const delta = startX - e.clientX
        const newWidth = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + delta))
        setWidth(newWidth)
      }

      const handleMouseUp = () => {
        setIsResizing(false)
        document.removeEventListener('mousemove', handleMouseMove)
        document.removeEventListener('mouseup', handleMouseUp)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }

      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
      document.addEventListener('mousemove', handleMouseMove)
      document.addEventListener('mouseup', handleMouseUp)
    },
    [width]
  )

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        {/* Overlay */}
        <Dialog.Overlay
          className={cn(
            'fixed inset-0 z-40 transition-opacity duration-150',
            isVisible ? 'opacity-100' : 'opacity-0'
          )}
        />

        {/* Slideout panel */}
        <SheetFrame padding="none"
          data-slot="sheet-content" data-side="right" data-kind="slideout"
          ref={containerRef}
          className={cn(
            "fixed top-0 right-0 bottom-0 z-50 flex transition-transform duration-150 ease-out",
            isVisible ? 'translate-x-0' : 'translate-x-full'
          )}
          style={{ width: `min(${width}px, 100vw)` }}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => { if (isResizing) e.preventDefault() }}
          onEscapeKeyDown={(e) => {
            e.preventDefault()
            onOpenChange(false)
          }}
        >
          <Dialog.Title className="sr-only">Areas</Dialog.Title>

          {/* Resize handle */}
          <div
            className={cn(
              'w-1.5 cursor-col-resize flex-shrink-0 group relative',
              'hover:bg-primary/20 active:bg-primary/30 transition-colors',
              isResizing && 'bg-primary/30'
            )}
            onMouseDown={handleResizeStart}
          >
            <div className="absolute inset-y-0 -left-1 -right-1" />
          </div>

          {/* Panel content */}
          <div className="flex-1 flex flex-col bg-background border-l border-border overflow-hidden">
            <AreasList lead={
              <div className="flex items-center gap-3">
                <IconButton
                  onClick={() => onOpenChange(false)}
                  label="Close"
                  variant="ghost"
                  size="sm"
                >
                  <X size={16} />
                </IconButton>
                <span className="text-[10px] font-bold text-muted-foreground/60">
                  Areas
                </span>
              </div>
            } />
          </div>
        </SheetFrame>
      </Dialog.Portal>

    </Dialog.Root>
  )
}

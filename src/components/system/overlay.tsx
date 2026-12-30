'use client';

import {
  createElement,
  type ComponentPropsWithRef,
  type ElementType,
} from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import type { DialogContentPrimitive } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { toneClass, type ContentTone } from './callout';

export const overlayVariants = cva('ri-overlay', {
  variants: {
    kind: {
      dialog: 'ri-overlay--dialog',
      sheet: 'ri-overlay--sheet',
      popover: 'ri-overlay--popover',
      menu: 'ri-overlay--menu',
      preview: 'ri-overlay--preview',
      toast: 'ri-overlay--toast',
      tooltip: 'ri-overlay--tooltip',
      toolbar: 'ri-overlay--toolbar',
    },
    phonePage: { true: 'ri-overlay--phone-page' },
    padding: {
      none: 'ri-overlay-inset--none',
      xs: 'ri-overlay-inset--xs',
      compact: 'ri-overlay-inset--compact',
      sm: 'ri-overlay-inset--sm',
      md: 'ri-overlay-inset--md',
      lg: 'ri-overlay-inset--lg',
      xl: 'ri-overlay-inset--xl',
    },
  },
});
/** Radix's report of a click or a focus outside a window. */
type InteractOutside = NonNullable<ComponentPropsWithRef<typeof DialogContentPrimitive>['onInteractOutside']>;

/**
 * A toast is drawn over every window, so using one (Undo, Close) isn't leaving
 * the window under it. Without this, clicking a toast's button closes the
 * window first.
 */
export function stayOpenForToasts(onInteractOutside?: InteractOutside): InteractOutside {
  return (event) => {
    const target = event.detail.originalEvent.target;
    if (target instanceof Element && target.closest('[data-sonner-toaster]')) event.preventDefault();
    onInteractOutside?.(event);
  };
}
export const frameHeightVariants = cva('', { variants: { height: {
  chat: 'ri-frame-height--chat', document: 'ri-frame-height--document', form: 'ri-frame-height--form',
  application: 'ri-frame-height--application', settings: 'ri-frame-height--settings', fit: 'ri-frame-height--fit',
  window: 'ri-frame-height--window', search: 'ri-frame-height--search',
} } });
export type FrameHeight = VariantProps<typeof frameHeightVariants>;
export type OverlayDrawing = VariantProps<typeof overlayVariants>;
type SurfaceProps<E extends ElementType> = OverlayDrawing & FrameHeight & {
  as?: E;
  className?: string;
  tone?: ContentTone;
} & Omit<ComponentPropsWithRef<E>, keyof OverlayDrawing | keyof FrameHeight | 'as' | 'className'>;
/** A frame for an existing custom positioning or dismissal engine. */
export function OverlaySurface<E extends ElementType = 'div'>({
  as,
  kind = 'popover',
  padding = 'none',
  className,
  tone,
  phonePage,
  height,
  ...props
}: SurfaceProps<E>) {
  return createElement(as ?? 'div', {
    'data-slot': 'overlay-surface',
    ...props,
    className: cn(
      overlayVariants({ kind, padding, phonePage }),
      frameHeightVariants({ height }),
      toneClass(tone),
      className,
    ),
  });
}
export function OverlayScrim({
  className,
  ...props
}: ComponentPropsWithRef<'div'>) {
  return <div className={cn('ri-overlay-scrim', className)} {...props} />;
}

'use client';
import type { ComponentProps } from 'react';
import { Toaster as ToasterPrimitive } from '@/components/ui/sonner';
import { cn } from '@/lib/utils';
import { OverlaySurface } from './overlay';
/** Sonner's own distances from the edge, plus the home indicator and a cutout. */
const clearOf = (gap: string) => ({
  bottom: `calc(${gap} + env(safe-area-inset-bottom, 0px))`,
  left: `calc(${gap} + env(safe-area-inset-left, 0px))`,
  right: `calc(${gap} + env(safe-area-inset-right, 0px))`,
});
export function Toaster({
  toastOptions,
  ...props
}: ComponentProps<typeof ToasterPrimitive>) {
  return (
    <ToasterPrimitive
      offset={clearOf('24px')}
      mobileOffset={clearOf('16px')}
      {...props}
      toastOptions={{
        ...toastOptions,
        classNames: {
          ...toastOptions?.classNames,
          toast: cn('ri-toast', toastOptions?.classNames?.toast),
          title: cn('ri-toast-title', toastOptions?.classNames?.title),
          description: cn(
            'ri-toast-description',
            toastOptions?.classNames?.description,
          ),
        },
      }}
    />
  );
}
export function ToastSurface(props: ComponentProps<typeof OverlaySurface>) {
  return <OverlaySurface kind="toast" padding="lg" {...props} />;
}

'use client';

import type { ReactNode } from 'react';

/** Something the page is waiting on. It sits over the page, where the page's own box would be. */
export function PageBox({ label, actions, children, onAccept, onCancel }: { label: string; actions: ReactNode; children: ReactNode; onAccept: () => void; onCancel: () => void }) {
  return (
    <div data-over-page className="absolute inset-0 z-20 flex items-start justify-center bg-black/20 p-4 pt-10">
      <form role="alertdialog" aria-modal="true" aria-label={label} className="ri-overlay ri-overlay--dialog flex w-full max-w-sm select-text flex-col gap-3 p-4"
        onSubmit={event => { event.preventDefault(); onAccept(); }}
        onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); onCancel(); } }}>
        {children}
        <div className="flex justify-end gap-2">{actions}</div>
      </form>
    </div>
  );
}

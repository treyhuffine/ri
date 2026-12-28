'use client';

import { useState } from 'react';
import { cn } from '@/lib/utils';

/**
 * A GitHub picture, or the first letter of the login when there is none or
 * it doesn't load (offline, say). Decorative: the login is always written
 * beside it. The server only passes pictures from GitHub's own avatar host.
 */
export function Avatar({ login, url, className }: { login: string; url?: string | null; className?: string }) {
  const [failed, setFailed] = useState(false);
  const box = cn('inline-flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-[9px] font-semibold uppercase leading-none text-muted-foreground', className);
  if (url && !failed) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt="" aria-hidden loading="lazy" decoding="async" referrerPolicy="no-referrer" className={box}
      onError={() => setFailed(true)} />;
  }
  return <span aria-hidden className={box}>{login.charAt(0)}</span>;
}

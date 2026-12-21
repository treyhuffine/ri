'use client';

import { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { getAuthToken } from '@/lib/api/client';
import type { SavedTarget } from '@/lib/client/pull-navigation';
import { IconButton } from '@/components/system/icon-button';
import { Button } from '@/components/system/button';
import { cn } from '@/lib/utils';

export function SavedDiff({ target, back }: { target: SavedTarget; back: () => void }) {
  const [limit, setLimit] = useState(300);
  const { data, error } = useQuery({
    queryKey: ['attachment', target.url, 'patch'],
    queryFn: async ({ signal }) => {
      const token = getAuthToken();
      const response = await fetch(target.url, { signal, headers: token ? { Authorization: 'Bearer ' + token } : {} });
      if (!response.ok) throw new Error('The saved diff is unavailable.');
      return (await response.text()).split('\n');
    },
    retry: false,
  });
  return <>
    <header className="flex items-center gap-2 border-b px-3 py-2">
      <IconButton label="Back to pull requests" onClick={back}><ArrowLeft /></IconButton>
      <h2 className="min-w-0 truncate text-sm font-medium">{target.local}</h2>
      <span className="ml-auto shrink-0 text-xs text-muted-foreground">Local · {target.sha.slice(0, 8)}</span>
    </header>
    <div className="min-h-0 flex-1 overflow-auto py-2 font-mono text-xs leading-5">
      {!data && <p role="status" className="p-3">{error?.message ?? 'Loading saved diff…'}</p>}
      {data?.slice(0, limit).map((line, i) => <div key={i} className={cn('min-h-5 whitespace-pre-wrap break-all px-3',
        line.startsWith('diff --git') && 'bg-muted font-medium',
        line.startsWith('+') && 'bg-[var(--success-fill)]',
        line.startsWith('-') && 'bg-[var(--danger-fill)]')}>{line}</div>)}
      {data && data.length > limit && <Button className="m-3" onClick={() => setLimit(limit + 300)}>Show more lines</Button>}
    </div>
  </>;
}

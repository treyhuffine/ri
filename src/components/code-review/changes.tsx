'use client';

import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { usePullFile, usePullFiles, type ReviewDetail } from '@/hooks/use-code-review';
import { IconButton } from '@/components/system/icon-button';
import { NativeSelect } from '@/components/system/native-select';
import { StatusBadge } from '@/components/system/status-badge';
import { InlineAction } from '@/components/system/inline-action';
import { Callout } from '@/components/system/callout';
import { DiffContents } from '@/components/executions/viewer/diff-view';
import { FileSkeleton } from '@/components/executions/skeletons';
import { Totals } from './totals';

export function Changes({ detail }: { detail: ReviewDetail }) {
  const [index, setIndex] = useState(0);
  const { data, error } = usePullFiles(detail);
  if (error) return <Callout role="alert" tone="warning" className="m-4">{error.message}</Callout>;
  if (!data) return <FileSkeleton variant="split" />;
  const file = data.files[index];
  if (!file) return <p className="p-4 text-sm">No changed files.</p>;
  return <div className="flex h-full min-w-0 flex-col">
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
      <NativeSelect aria-label="Changed file" className="min-w-0 flex-1 basis-48" value={index} onChange={e => setIndex(Number(e.target.value))}>
        {data.files.map((f, i) => <option key={f.path} value={i}>{f.path}</option>)}
      </NativeSelect>
      <StatusBadge>{file.status}</StatusBadge>
      {!file.binary && <Totals {...file} />}
      <div className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
        <IconButton label="Previous file" disabled={index === 0} onClick={() => setIndex(index - 1)}><ChevronLeft /></IconButton>
        {index + 1} of {data.files.length}
        <IconButton label="Next file" disabled={index + 1 >= data.files.length} onClick={() => setIndex(index + 1)}><ChevronRight /></IconButton>
      </div>
    </div>
    {file.oldPath && <div className="truncate px-4 py-2 text-xs text-muted-foreground">Previously {file.oldPath}</div>}
    {!data.local && <div className="px-4 py-2 text-xs text-muted-foreground">
      GitHub may shorten patches or omit large files.{' '}
      <InlineAction asChild appearance="link"><a href={detail.pull.url + '/files'} target="_blank" rel="noopener noreferrer">See files on GitHub</a></InlineAction>
    </div>}
    <div className="min-h-0 flex-1 overflow-auto">
      <FileDiff detail={detail} index={index} path={file.path} key={file.path} />
    </div>
  </div>;
}

function FileDiff({ detail, index, path }: { detail: ReviewDetail; index: number; path: string }) {
  const { data, error } = usePullFile(detail, index);
  if (error) return <Callout role="alert" tone="warning" className="m-4">{error.message}</Callout>;
  if (!data) return <FileSkeleton variant="split" />;
  if (data.kind === 'split') return <div className="h-full min-w-[38rem]">
    <DiffContents path={path} baseContent={data.base} currentContent={data.current} />
  </div>;
  if (data.kind === 'patch' && data.patch) return (
    <pre className="min-w-max py-2 font-mono text-xs leading-5">
      {data.patch.split('\n').map((line, i) =>
        <span key={i} className={'block min-h-5 px-3 ' + (line.startsWith('+') ? 'bg-[var(--success-fill)]' :
          line.startsWith('-') ? 'bg-[var(--danger-fill)]' : line.startsWith('@@') ? 'text-muted-foreground' : '')}>{line}</span>)}
    </pre>
  );
  return <p className="p-4 text-sm text-muted-foreground">
    {data.kind === 'binary' ? 'Binary file.' : data.kind === 'unavailable' ? 'This file is unavailable or over 1 MiB.' : 'GitHub supplied no text patch.'}
  </p>;
}

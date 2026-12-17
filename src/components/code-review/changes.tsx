'use client';

import { useCallback, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Columns2, List, MessageSquare, Plus } from 'lucide-react';
import { usePullFile, usePullFiles } from '@/hooks/use-code-review';
import { useElementWidth } from '@/hooks/use-element-width';
import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { NativeSelect } from '@/components/system/native-select';
import { InlineAction } from '@/components/system/inline-action';
import { Callout } from '@/components/system/callout';
import { DiffContents } from '@/components/executions/viewer/diff-view';
import { FileSkeleton } from '@/components/executions/skeletons';
import type { LineAnchor } from '@/lib/github/review/types';
import { cn } from '@/lib/utils';
import { CommentForm, Thread, type DiscussionProps } from './discussion';
import { commentGutters, lineLabel } from './comment-gutter';
import { patchRows, type PatchRow } from './patch';
import { Totals } from './totals';

export function Changes(props: DiscussionProps) {
  const { detail, disabled, threads, error: commentError } = props;
  const [measure, width] = useElementWidth<HTMLDivElement>();
  const [path, setPath] = useState<string>();
  const [split, setSplit] = useState<boolean>();
  const [selected, setSelected] = useState<LineAnchor>();
  const { data, error } = usePullFiles(detail);
  const wide = split ?? (width ?? 0) >= 720;
  const index = Math.max(0, data?.files.findIndex(entry => entry.path === path) ?? 0);
  const file = data?.files[index];
  const anchor = selected;
  const select = useCallback((a: LineAnchor) => setSelected(a), []);
  const matches = (target?: LineAnchor) => target?.path === anchor?.path && target?.line === anchor?.line && target?.side === anchor?.side;
  const change = (next: number) => { setPath(data?.files[next]?.path); setSelected(undefined); };
  return <div ref={measure} className="flex h-full min-w-0 flex-col">
    {error ? <Callout role="alert" tone="warning" className="m-4">{error.message}</Callout> :
      !data ? <FileSkeleton variant="split" /> : !file ? <p className="p-4 text-sm">No changed files.</p> : <>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <NativeSelect aria-label="Changed file" className="min-w-0 flex-1 basis-40" value={index} onChange={e => change(Number(e.target.value))}>
          {data.files.map((f, i) => <option key={f.path} value={i}>{f.path}</option>)}
        </NativeSelect>
        {!file.binary && <Totals {...file} />}
        <div className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          {data.local && !file.binary && <IconButton label={wide ? 'Show unified diff' : 'Show split diff'} onClick={() => setSplit(!wide)}>
            {wide ? <List /> : <Columns2 />}
          </IconButton>}
          <IconButton label="Previous file" disabled={index === 0} onClick={() => change(index - 1)}><ChevronLeft /></IconButton>
          {index + 1} of {data.files.length}
          <IconButton label="Next file" disabled={index + 1 >= data.files.length} onClick={() => change(index + 1)}><ChevronRight /></IconButton>
        </div>
      </div>
      {file.oldPath && <div className="truncate px-4 py-2 text-xs text-muted-foreground">Previously {file.oldPath}</div>}
      {!data.local && <div className="px-4 py-2 text-xs text-muted-foreground">
        GitHub may shorten patches or omit large files.{' '}
        <InlineAction asChild appearance="link"><a href={detail.pull.url + '/files'} target="_blank" rel="noopener noreferrer">See files on GitHub</a></InlineAction>
      </div>}
      {commentError && <Callout role="alert" tone="warning">{commentError.message}</Callout>}
      <div className="min-h-0 flex-1 overflow-auto">
        <FileDiff {...props} index={index} path={file.path} key={file.path} wide={wide}
          select={select} />
      </div>
    </>}
    {selected && <div className="max-h-[60%] shrink-0 overflow-y-auto border-t border-border px-4 py-3">
      {threads?.filter(t => !t.outdated && matches(t.anchor)).map(thread =>
        <Thread key={thread.id} inline thread={thread} detail={detail} disabled={disabled} />)}
      <CommentForm key={JSON.stringify(anchor)} detail={detail} anchor={anchor} disabled={disabled} cancel={() => setSelected(undefined)} />
    </div>}
  </div>;
}

function FileDiff({ detail, index, path, wide, select, threads }: DiscussionProps & {
  index: number; path: string; wide: boolean; select: (anchor: LineAnchor) => void;
}) {
  const { data, error } = usePullFile(detail, index);
  const patch = data?.kind === 'patch' || data?.kind === 'split' ? data.patch : null;
  const rows = useMemo(() => patchRows(path, patch ?? ''), [path, patch]);
  const conversations = useMemo(() => new Set(threads?.flatMap(t =>
    !t.outdated && t.anchor?.path === path ? [t.anchor.side + t.anchor.line] : [])), [path, threads]);
  const gutters = useMemo(() => commentGutters(rows, select), [rows, select]);
  if (error) return <Callout role="alert" tone="warning" className="m-4">{error.message}</Callout>;
  if (!data) return <FileSkeleton variant="split" />;
  if (data.kind === 'split' && (wide || !patch)) return <div className="h-full min-w-[38rem]">
    <DiffContents path={path} baseContent={data.base} currentContent={data.current} gutters={gutters} />
  </div>;
  if (rows.length) return <Unified rows={rows} select={select} conversations={conversations} />;
  return <p className="p-4 text-sm text-muted-foreground">
    {data.kind === 'binary' ? 'Binary file.' : data.kind === 'unavailable' ? 'This file is unavailable or over 1 MiB.' : 'GitHub supplied no text patch.'}
  </p>;
}

function Unified({ rows, select, conversations }: {
  rows: PatchRow[]; select: (anchor: LineAnchor) => void; conversations: Set<string>;
}) {
  const [limit, setLimit] = useState(300);
  return <div className="min-w-full py-2 font-mono text-xs leading-5">
    {rows.slice(0, limit).map(({ text, old, next, anchor }, i) => {
      if (!anchor) return <div key={i} className="bg-muted px-3 py-1 text-muted-foreground [overflow-wrap:anywhere]">{text}</div>;
      const hasThread = conversations.has(anchor.side + anchor.line);
      return <div key={i} className={cn('flex min-h-6 items-start gap-2 pr-2', text.startsWith('+') && 'bg-[var(--success-fill)]',
        text.startsWith('-') && 'bg-[var(--danger-fill)]')}>
        <Button variant="ghost" size="xs" aria-label={lineLabel(anchor)} onClick={() => select(anchor)}
          className="shrink-0 gap-1">
          {hasThread ? <MessageSquare aria-label="Has comments" /> : <Plus />}
          <span className="w-8 text-right">{old}</span><span className="w-8 text-right">{next}</span>
        </Button>
        <code className="min-w-0 whitespace-pre-wrap break-all">{text}</code>
      </div>;
    })}
    {rows.length > limit && <Button className="m-3" onClick={() => setLimit(limit + 300)}>Show more lines</Button>}
  </div>;
}

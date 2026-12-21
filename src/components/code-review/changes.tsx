'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Columns2, List, MessageSquare, Plus } from 'lucide-react';
import { usePullFile, usePullFiles } from '@/hooks/use-code-review';
import { useElementWidth } from '@/hooks/use-element-width';
import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { NativeSelect } from '@/components/system/native-select';
import { InlineAction } from '@/components/system/inline-action';
import { Callout } from '@/components/system/callout';
import { ChoiceRow } from '@/components/system/choice-row';
import { Tip } from '@/components/ui/tip';
import { DiffContents } from '@/components/executions/viewer/diff-view';
import { FileSkeleton } from '@/components/executions/skeletons';
import type { LineAnchor, PullFile } from '@/lib/github/review/types';
import { cn } from '@/lib/utils';
import { CommentForm, Thread, type DiscussionProps } from './discussion';
import { commentGutters, lineLabel } from './comment-gutter';
import { patchRows, type PatchRow } from './patch';
import { Totals } from './totals';

type ChangedFile = Omit<PullFile, 'patch'>;

/** One stated rule for what starts folded: a file with more changed lines
 * than this (a lockfile, a generated snapshot). Its header says how many. */
export const FOLD_LINES = 1000;
/** Below this panel width the file list folds into a picker above the diffs. */
const LIST_WIDTH = 900;
const LIST_COLUMN = 240;

/**
 * Every changed file in one scroll, GitHub style: a list of files with their
 * totals beside it, each file under its own header that stays in view while
 * you read it. A file's diff loads as it comes near, so a large pull request
 * opens at once.
 */
export function Changes(props: DiscussionProps) {
  const { detail, disabled, threads, error: commentError } = props;
  const [measure, width] = useElementWidth<HTMLDivElement>();
  const [split, setSplit] = useState<boolean>();
  const [selected, setSelected] = useState<LineAnchor>();
  const [current, setCurrent] = useState<string>();
  // The file picked from the list or the picker loads before the ones around it.
  const [target, setTarget] = useState<string>();
  // A file you hid or showed. Otherwise the fold rule decides.
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  const { data, error } = usePullFiles(detail);
  const files = useMemo(() => data?.files ?? [], [data]);
  const listed = (width ?? 0) >= LIST_WIDTH;
  const wide = split ?? (width ?? 0) - (listed ? LIST_COLUMN : 0) >= 720;
  const scroller = useRef<HTMLDivElement>(null);
  const sections = useRef(new Map<string, HTMLElement>());
  const index = Math.max(0, files.findIndex(entry => entry.path === current));
  const totals = useMemo(() => files.reduce((sum, f) => ({ additions: sum.additions + f.additions, deletions: sum.deletions + f.deletions }),
    { additions: 0, deletions: 0 }), [files]);
  const anchor = selected;
  const select = useCallback((a: LineAnchor) => setSelected(a), []);
  const matches = (target?: LineAnchor) => target?.path === anchor?.path && target?.line === anchor?.line && target?.side === anchor?.side;
  const register = useCallback((path: string, node: HTMLElement | null) => {
    if (node) sections.current.set(path, node);
    else sections.current.delete(path);
  }, []);

  // The file you're reading is the last one whose header has reached the
  // top. A file you jumped to stays current while its header is in view,
  // since one near the end can't scroll all the way up.
  const frame = useRef(0);
  const pinned = useRef<string | null>(null);
  const track = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const box = scroller.current;
      if (!box) return;
      const jumped = pinned.current ? sections.current.get(pinned.current) : null;
      if (jumped && jumped.offsetTop >= box.scrollTop - 1 && jumped.offsetTop < box.scrollTop + box.clientHeight) return;
      pinned.current = null;
      let at = files[0]?.path;
      for (const file of files) {
        const node = sections.current.get(file.path);
        if (node && node.offsetTop <= box.scrollTop + 8) at = file.path;
      }
      setCurrent(at);
    });
  }, [files]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const jump = (path: string | undefined) => {
    const node = path && sections.current.get(path);
    if (!node || !scroller.current) return;
    pinned.current = path;
    scroller.current.scrollTo({ top: node.offsetTop });
    setCurrent(path);
    setTarget(path);
  };
  const fold = (file: ChangedFile) => hidden[file.path] ?? file.additions + file.deletions > FOLD_LINES;

  return <div ref={measure} className="flex h-full min-w-0 flex-col">
    {error ? <Callout role="alert" tone="warning" className="m-4">{error.message}</Callout> :
      !data ? <FileSkeleton variant="split" /> : !files.length ? <p className="p-4 text-sm">No changed files.</p> : <>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        {listed ? <span className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground">
          {files.length === 1 ? '1 file' : files.length.toLocaleString() + ' files'}<Totals {...totals} />
        </span> : <NativeSelect aria-label="Changed file" className="min-w-0 flex-1 basis-40" value={files[index].path}
          onChange={e => jump(e.target.value)}>
          {files.map(f => <option key={f.path} value={f.path}>{f.path}</option>)}
        </NativeSelect>}
        <div className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          {data.local && <IconButton label={wide ? 'Show unified diff' : 'Show split diff'} onClick={() => setSplit(!wide)}>
            {wide ? <List /> : <Columns2 />}
          </IconButton>}
          <IconButton label="Previous file" disabled={index === 0} onClick={() => jump(files[index - 1]?.path)}><ChevronLeft /></IconButton>
          <span className="tabular-nums">{index + 1} of {files.length}</span>
          <IconButton label="Next file" disabled={index + 1 >= files.length} onClick={() => jump(files[index + 1]?.path)}><ChevronRight /></IconButton>
        </div>
      </div>
      {!data.local && <div className="px-4 py-2 text-xs text-muted-foreground">
        GitHub may shorten patches or omit large files.{' '}
        <InlineAction asChild appearance="link"><a href={detail.pull.url + '/files'} target="_blank" rel="noopener noreferrer">See files on GitHub</a></InlineAction>
      </div>}
      {commentError && <Callout role="alert" tone="warning">{commentError.message}</Callout>}
      <div className="flex min-h-0 flex-1">
        {listed && <nav aria-label="Changed files" className="shrink-0 overflow-y-auto border-r border-border p-2" style={{ width: LIST_COLUMN }}>
          {files.map(file => {
            const slash = file.path.lastIndexOf('/');
            return <ChoiceRow key={file.path} className="w-full" surface="plain" density="compact"
              selected={file.path === files[index].path} aria-current={file.path === files[index].path ? 'true' : undefined}
              onClick={() => jump(file.path)}
              title={<span className="block truncate font-mono text-xs">{file.path.slice(slash + 1)}</span>}
              description={slash > 0 ? <span className="block truncate font-mono">{file.path.slice(0, slash)}</span> : undefined}
              trailing={file.binary ? undefined : <Totals {...file} />} />;
          })}
        </nav>}
        {/* A scrollbar that appears as files load would narrow the diffs, rewrap their lines and move everything below. */}
        <div ref={scroller} onScroll={track} className="relative min-w-0 flex-1 overflow-auto [scrollbar-gutter:stable]" data-changes-scroll="">
          {files.map(file => <FileSection key={file.path} {...props} file={file} wide={wide} select={select} scroller={scroller}
            picked={file.path === target}
            register={register} folded={fold(file)} toggle={() => setHidden(was => ({ ...was, [file.path]: !fold(file) }))} />)}
        </div>
      </div>
    </>}
    {selected && <div className="max-h-[60%] shrink-0 overflow-y-auto border-t border-border px-4 py-3">
      {threads?.filter(t => !t.outdated && matches(t.anchor)).map(thread =>
        <Thread key={thread.id} inline thread={thread} detail={detail} disabled={disabled} />)}
      <CommentForm key={JSON.stringify(anchor)} detail={detail} anchor={anchor} disabled={disabled} cancel={() => setSelected(undefined)} />
    </div>}
  </div>;
}

/** Room held for a file's diff before it loads: about a line per changed line, up to a screenful. */
function placeholder(lines: number) {
  return Math.min(lines + 2, 24) * 20;
}

// Each side-by-side diff is two editors. Opening a long pull request would
// start a dozen or more at once and freeze the page, so the files that come
// near open one per frame, in the order they came near.
const waiting: (() => void)[] = [];
let draining = false;
function soon(open: () => void) {
  waiting.push(open);
  if (draining) return;
  draining = true;
  const next = () => {
    waiting.shift()?.();
    if (waiting.length) requestAnimationFrame(next);
    else draining = false;
  };
  requestAnimationFrame(next);
}

function FileSection({ file, folded, toggle, register, scroller, picked, ...props }: DiscussionProps & {
  file: ChangedFile; wide: boolean; select: (anchor: LineAnchor) => void; folded: boolean; toggle: () => void; picked: boolean;
  register: (path: string, node: HTMLElement | null) => void; scroller: RefObject<HTMLDivElement | null>;
}) {
  const node = useRef<HTMLElement | null>(null);
  // Without a way to watch the scroll, load every file at once.
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  // Load a file's diff when it comes within a few screens, and keep it.
  useEffect(() => {
    const target = node.current;
    if (near || !target) return;
    const watch = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      watch.disconnect();
      soon(() => setNear(true));
    }, { root: scroller.current, rootMargin: '600px 0px' });
    watch.observe(target);
    return () => watch.disconnect();
  }, [near, scroller]);
  const lines = file.additions + file.deletions;
  const label = file.oldPath ? file.oldPath + ' → ' + file.path : file.path;
  return <section ref={element => { node.current = element; register(file.path, element); }} aria-label={file.path}
    className="border-b border-border">
    <header className="sticky top-0 z-10 flex min-h-10 items-center gap-1 border-b border-border bg-background px-2">
      <IconButton label={folded ? 'Show changes' : 'Hide changes'} aria-expanded={!folded} onClick={toggle}>
        {folded ? <ChevronRight /> : <ChevronDown />}
      </IconButton>
      <Tip label={label} onlyWhenTextHidden><span className="min-w-0 flex-1 truncate font-mono text-xs">{label}</span></Tip>
      {!file.binary && <Totals {...file} />}
    </header>
    {folded ? <div className="px-4 py-3 text-xs text-muted-foreground">
      {lines > FOLD_LINES ? <InlineAction onClick={toggle}>Show {lines.toLocaleString()} changed lines</InlineAction> : 'Hidden'}
    </div> : near || picked ? <FileDiff {...props} path={file.path} lines={lines} /> :
      <div aria-hidden style={{ height: placeholder(lines) }} />}
  </section>;
}

function FileDiff({ detail, path, lines, wide, select, threads }: DiscussionProps & {
  path: string; lines: number; wide: boolean; select: (anchor: LineAnchor) => void;
}) {
  const { data, error } = usePullFile(detail, path);
  const patch = data?.kind === 'patch' || data?.kind === 'split' ? data.patch : null;
  const rows = useMemo(() => patchRows(path, patch ?? ''), [path, patch]);
  const conversations = useMemo(() => new Set(threads?.flatMap(t =>
    !t.outdated && t.anchor?.path === path ? [t.anchor.side + t.anchor.line] : [])), [path, threads]);
  const gutters = useMemo(() => commentGutters(rows, select), [rows, select]);
  if (error) return <Callout role="alert" tone="warning" className="m-4">{error.message}</Callout>;
  // The height held for it while it was far away, so nothing below moves until the diff itself arrives.
  if (!data) return <div className="overflow-hidden" style={{ height: placeholder(lines) }}><FileSkeleton variant="split" /></div>;
  if (data.kind === 'split' && (wide || !patch)) return <div className="min-w-[38rem]">
    <DiffContents path={path} baseContent={data.base} currentContent={data.current} gutters={gutters} fit />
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

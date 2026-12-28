'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Columns2, List } from 'lucide-react';
import { usePullFile, usePullFiles } from '@/hooks/use-code-review';
import { useElementWidth } from '@/hooks/use-element-width';
import { IconButton } from '@/components/system/icon-button';
import { NativeSelect } from '@/components/system/native-select';
import { InlineAction } from '@/components/system/inline-action';
import { Callout } from '@/components/system/callout';
import { ChoiceRow } from '@/components/system/choice-row';
import { Tip } from '@/components/ui/tip';
import { DiffContents } from '@/components/executions/viewer/diff-view';
import { FileSkeleton } from '@/components/executions/skeletons';
import type { LineAnchor, PullFile } from '@/lib/github/review/types';
import { CommentForm, Thread, type DiscussionProps } from './discussion';
import { commentGutters } from './comment-gutter';
import { patchRows } from './patch';
import { placeNow, readingPlace, type Place, type Spot } from './reading-place';
import { Unified } from './unified';
import { Totals } from './totals';

type ChangedFile = Omit<PullFile, 'patch'>;

/** One stated rule for what starts folded: a file with more changed lines
 * than this (a lockfile, a generated snapshot). Its header says how many. */
export const FOLD_LINES = 1000;
/** Below this panel width the file list folds into a picker above the diffs. */
const LIST_WIDTH = 900;
const LIST_COLUMN = 240;
/** Frames in a row a held line must stay put before the page stops checking it, about half a second. */
const STILL_FRAMES = 30;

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
  // The place kept while a view switch rebuilds the files around it (`switchView`).
  const hold = useRef<{ path: string; offset: number; place: Place | null; at: number; set: number } | null>(null);
  const check = useRef(0);
  const release = useCallback(() => {
    hold.current = null;
    cancelAnimationFrame(check.current);
    if (scroller.current) scroller.current.style.overflowAnchor = '';
  }, []);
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
  useEffect(() => () => { cancelAnimationFrame(frame.current); cancelAnimationFrame(check.current); }, []);
  const jump = (path: string | undefined) => {
    const node = path && sections.current.get(path);
    if (!node || !scroller.current) return;
    // Going to a file is your own move, so it ends any place held from a view switch.
    release();
    pinned.current = path;
    scroller.current.scrollTo({ top: node.offsetTop });
    setCurrent(path);
    setTarget(path);
  };
  // Switching views rebuilds the files around you at new heights, one per
  // frame, and the browser's own scroll anchoring gives up when the file
  // you're reading is rebuilt too. Hold the line you were reading where it was
  // on screen, however long that takes, until you move.
  const content = useRef<HTMLDivElement | null>(null);
  // The line a view switch must bring back, so unified draws its row however deep it is.
  const [reading, setReading] = useState<{ path: string; spot: Spot } | null>(null);
  const switchView = () => {
    const box = scroller.current;
    // The file at the top of the view right now. The highlighted file can lag a scroll by a frame.
    let path: string | undefined;
    for (const file of files) {
      const node = sections.current.get(file.path);
      if (box && node && node.offsetTop <= box.scrollTop + 8) path = file.path;
    }
    const node = path ? sections.current.get(path) : undefined;
    if (box && path && node) {
      const place = readingPlace(node);
      setReading(place && { path, spot: place.spot });
      hold.current = { path, offset: node.offsetTop - box.scrollTop, place,
        at: place ? place.y - box.getBoundingClientRect().top : 0, set: box.scrollTop };
      // The browser's own anchoring would move the scroll too, and look like you did.
      box.style.overflowAnchor = 'none';
    }
    setSplit(!wide);
  };
  // Any scroll to a place we didn't set is yours, by wheel, touch, keys or the
  // scrollbar, so it ends the hold.
  const scrolled = () => {
    if (hold.current && scroller.current && Math.abs(scroller.current.scrollTop - hold.current.set) >= 1) release();
    track();
  };
  // Put the line back where it was. Until the file's new view is built, keep
  // the file where it was, and never past its end. Says whether it moved.
  const restore = useCallback(() => {
    const held = hold.current;
    const box = scroller.current;
    const node = held && sections.current.get(held.path);
    if (!held || !box || !node) return false;
    const was = box.scrollTop;
    // You've scrolled and the browser hasn't said so yet. It's only the browser's doing when the content got too short.
    if (Math.abs(was - held.set) >= 1 && was < box.scrollHeight - box.clientHeight - 1) { release(); return false; }
    const now = held.place && placeNow(node, held.place);
    if (now !== null) box.scrollTop += now - box.getBoundingClientRect().top - held.at;
    else box.scrollTop = Math.min(node.offsetTop - held.offset, node.offsetTop + Math.max(0, node.offsetHeight - 40));
    held.set = box.scrollTop;
    if (Math.abs(held.set - was) < 1) return false;
    track();
    return true;
  }, [release, track]);
  // Then keep checking until it stays put. The split view measures its lines
  // after it draws them, and one that turns out a row taller can take that row
  // from the blank space beside it. Your line moves and nothing changes size.
  const settle = useCallback(() => {
    if (!hold.current) return;
    restore();
    let still = 0;
    const next = () => {
      still = restore() ? 0 : still + 1;
      if (hold.current && still < STILL_FRAMES) check.current = requestAnimationFrame(next);
    };
    cancelAnimationFrame(check.current);
    check.current = requestAnimationFrame(next);
  }, [restore]);
  useEffect(() => {
    const inner = content.current;
    if (!inner || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(settle);
    watch.observe(inner);
    return () => watch.disconnect();
  }, [files, settle]);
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
          {data.local && <IconButton label={wide ? 'Show unified diff' : 'Show split diff'} onClick={switchView}>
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
        <div ref={scroller} onScroll={scrolled} className="relative min-w-0 flex-1 overflow-auto [scrollbar-gutter:stable]" data-changes-scroll="">
          <div ref={content}>{files.map(file => <FileSection key={file.path} {...props} file={file} wide={wide} select={select} scroller={scroller}
            picked={file.path === target} settle={settle} reading={reading?.path === file.path ? reading.spot : null}
            register={register} folded={fold(file)} toggle={() => { release(); setHidden(was => ({ ...was, [file.path]: !fold(file) })); }} />)}</div>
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

// Each side-by-side diff is two editors. Opening a long pull request, or
// switching between split and unified, would build a dozen or more at once
// and freeze the page, so diffs open one per frame, in the order they asked.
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

/**
 * One file. Its diff is built only while the file is within a few screens of
 * what you're reading, and dropped again once you've scrolled well past, so a
 * long pull request never holds more than a handful of editors. A dropped diff
 * leaves a space of the height it had, so nothing you're reading moves.
 */
function FileSection({ file, folded, toggle, register, scroller, picked, settle, reading, ...props }: DiscussionProps & {
  file: ChangedFile; wide: boolean; select: (anchor: LineAnchor) => void; folded: boolean; toggle: () => void; picked: boolean;
  register: (path: string, node: HTMLElement | null) => void; scroller: RefObject<HTMLDivElement | null>;
  settle: () => void; reading: Spot | null;
}) {
  const node = useRef<HTMLElement | null>(null);
  const body = useRef<HTMLDivElement | null>(null);
  const view = props.wide ? 'split' : 'unified';
  // The view built for this file, if any. Without a way to watch the scroll, every file builds at once.
  const [built, setBuilt] = useState<string | null>(() => typeof IntersectionObserver === 'undefined' ? view : null);
  const [height, setHeight] = useState<number | null>(null);
  const [heights] = useState(() => new Map<number, number>());
  const near = useRef(built !== null);
  const wanted = useRef(view);
  // Once, not on every render, which would leave a file unknown for a moment in the middle of a switch.
  useLayoutEffect(() => {
    register(file.path, node.current);
    return () => register(file.path, null);
  }, [register, file.path]);
  // Build when the file comes within a few screens, drop it when it leaves.
  useEffect(() => {
    const target = node.current;
    if (!target || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver(entries => {
      // A busy page can report leaving and coming back together. The last one is where the file is now.
      near.current = !!entries.at(-1)?.isIntersecting;
      if (near.current) soon(() => { if (near.current) setBuilt(wanted.current); });
      else setBuilt(null);
    }, { root: scroller.current, rootMargin: '600px 0px' });
    watch.observe(target);
    return () => watch.disconnect();
  }, [scroller]);
  // A switch between split and unified rebuilds one file per frame too.
  useEffect(() => {
    wanted.current = view;
    if (built !== null && built !== view) soon(() => { if (near.current) setBuilt(wanted.current); });
  }, [view, built]);
  // The new view can be exactly as tall as the space held for it, which no resize would report.
  useLayoutEffect(() => { if (built !== null) settle(); }, [built, settle]);
  // Remember the diff's height for the space it leaves.
  useEffect(() => {
    const target = body.current;
    if (!target || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => { if (target.offsetHeight) setHeight(target.offsetHeight); });
    watch.observe(target);
    return () => watch.disconnect();
  }, [built, picked]);
  const lines = file.additions + file.deletions;
  const open = picked || built === view;
  const label = file.oldPath ? file.oldPath + ' → ' + file.path : file.path;
  return <section ref={node} aria-label={file.path}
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
    </div> : open ? <div ref={body}><FileDiff {...props} path={file.path} lines={lines} reading={reading} heights={heights} scroller={scroller} /></div> :
      <div aria-hidden style={{ height: height ?? placeholder(lines) }} />}
  </section>;
}

function FileDiff({ detail, path, lines, wide, select, threads, reading, heights, scroller }: DiscussionProps & {
  path: string; lines: number; wide: boolean; select: (anchor: LineAnchor) => void;
  reading: Spot | null; heights: Map<number, number>; scroller: RefObject<HTMLDivElement | null>;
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
  if (rows.length) return <Unified rows={rows} select={select} conversations={conversations} reading={reading} heights={heights} scroller={scroller} />;
  return <p className="p-4 text-sm text-muted-foreground">
    {data.kind === 'binary' ? 'Binary file.' : data.kind === 'unavailable' ? 'This file is unavailable or over 1 MiB.' : 'GitHub supplied no text patch.'}
  </p>;
}

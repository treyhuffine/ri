'use client';

import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { Download, File, FileAudio, FileImage, FileText, FileVideo, FolderOpen, X } from 'lucide-react';
import { useArtifactPreview } from '@/components/chat-ui/artifacts/artifact-preview-provider';
import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { MenuAction } from '@/components/system/menu-action';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import type { BrowserViewCommand, BrowserViewDownload } from '@/lib/browser/viewer-contract';
import { fileSizeLabel, filePreviewUrl } from '@/lib/files/preview-types';

type Run = (command: BrowserViewCommand) => void;
/** Set when the browser is on this computer, so its files already are. */
export type LocalFile = (id: string, show: boolean) => void;

/** Put it on this device, wherever its browser keeps downloads. */
function save({ fileName, name }: BrowserViewDownload): void {
  const link = document.createElement('a');
  link.href = filePreviewUrl({ kind: 'attachment', fileName: fileName! }, true, name);
  link.download = name;
  link.click();
}

function useOpen(): (download: BrowserViewDownload, from: HTMLElement) => void {
  const open = useArtifactPreview();
  return ({ fileName, mimeType, name }, from) => {
    const src = `/api/attachments/${fileName}`;
    if (mimeType?.startsWith('image/')) return open({ kind: 'image', src, name, alt: name }, from);
    if (mimeType === 'application/pdf') return open({ kind: 'pdf', src: `${src}?name=${encodeURIComponent(name)}`, name, source: name }, from);
    const media = mimeType?.startsWith('audio/') ? 'audio' : mimeType?.startsWith('video/') ? 'video' : undefined;
    open({ kind: 'file', name, source: { kind: 'attachment', fileName: fileName!, ...(media && { media }) } }, from);
  };
}

function detail({ state, received, total, site }: BrowserViewDownload): string {
  if (state === 'running') return total ? `${fileSizeLabel(received)} of ${fileSizeLabel(total)}` : received ? fileSizeLabel(received) : 'Starting';
  if (state === 'failed') return 'Didn\'t finish';
  if (state === 'canceled') return 'Canceled';
  return [fileSizeLabel(total), site].filter(Boolean).join(' from ');
}

function icon({ mimeType }: BrowserViewDownload) {
  const kind = mimeType?.split('/')[0];
  return kind === 'image' ? FileImage : kind === 'audio' ? FileAudio : kind === 'video' ? FileVideo : kind === 'text' || mimeType === 'application/pdf' ? FileText : File;
}

/** What this browser downloaded since it was opened. */
export function DownloadList({ downloads, run, touch, local }: { downloads: BrowserViewDownload[]; run: Run; touch?: boolean; local?: LocalFile }) {
  const open = useOpen();
  const size = touch ? 'touch' as const : undefined;
  return (
    <div className="flex flex-col">
      {downloads.map(download => {
        const Icon = icon(download);
        const { id, name, state, received, total } = download;
        return (
          <div key={id} className="flex items-center gap-0.5 pr-1">
            <MenuAction size={size} className="min-w-0 flex-1" disabled={state !== 'done'} leading={<Icon size={16} aria-hidden />}
              label={<span className="block truncate">{name}</span>} description={<span className="tabular-nums">{detail(download)}</span>} onClick={event => { if (local) local(id, false); else open(download, event.currentTarget); }}>
              {state === 'running' && <progress className="ri-browser-bar mt-1" value={total ? received / total : undefined} aria-label={`Downloading ${name}`} />}
            </MenuAction>
            {state === 'running' && <IconButton size={size} label={`Stop downloading ${name}`} tooltip="Stop" onClick={() => run({ kind: 'cancel-download', id })}><X /></IconButton>}
            {state === 'done' && local && <IconButton size={size} label={`Show ${name} in its folder`} tooltip="Show in folder" onClick={() => local(id, true)}><FolderOpen /></IconButton>}
            {state === 'done' && !local && <IconButton size={size} label={`Save ${name} to this device`} tooltip="Save to this device" onClick={() => save(download)}><Download /></IconButton>}
          </div>
        );
      })}
    </div>
  );
}

/** Only there once something was downloaded. */
export function DownloadsButton({ downloads, run, open, setOpen, local }: { downloads: BrowserViewDownload[]; run: Run; open: boolean; setOpen: (open: boolean) => void; local?: LocalFile }) {
  if (!downloads.length && !open) return null;
  const running = downloads.filter(({ state }) => state === 'running');
  const total = running.reduce((sum, download) => sum + download.total, 0);
  const done = total ? running.reduce((sum, download) => sum + (download.total ? download.received : 0), 0) / total : undefined;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconButton label={running.length ? `Downloads, ${running.length} in progress` : 'Downloads'} tooltip="Downloads" tipSide="top" className="relative">
          <Download />
          {running.length > 0 && <progress className="ri-browser-bar absolute inset-x-1.5 bottom-0.5 w-auto" value={done} aria-hidden />}
        </IconButton>
      </PopoverTrigger>
      <PopoverContent align="end" padding="xs" className="w-80">
        <div className="max-h-96 overflow-y-auto"><DownloadList downloads={downloads} run={run} local={local} /></div>
        {!downloads.length && <p className="px-2 py-3 text-sm text-muted-foreground">Nothing downloaded</p>}
        {downloads.some(({ state }) => state !== 'running') && (
          <div className="mt-1 flex justify-end border-t border-border px-1 pt-1"><Button variant="ghost" onClick={() => run({ kind: 'clear-downloads' })}>Clear the list</Button></div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Say when something the person asked for has arrived. It's on the Home, and they may want it here. */
export function useDownloadNews(downloads: BrowserViewDownload[] | undefined, listOpen: boolean, local?: LocalFile): void {
  const waiting = useRef(new Set<string>());
  useEffect(() => {
    for (const download of downloads ?? []) {
      if (download.state === 'running') { if (download.mine) waiting.current.add(download.id); continue; }
      // With the list open they can see it.
      if (!waiting.current.delete(download.id) || listOpen) continue;
      if (download.state === 'done') toast.success(`${download.name} downloaded`, { action: local ? { label: 'Open', onClick: () => local(download.id, false) } : { label: 'Save to this device', onClick: () => save(download) } });
      else if (download.state === 'failed') toast.error(`${download.name} didn't download`);
    }
  }, [downloads, listOpen, local]);
}

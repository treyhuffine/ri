'use client';
import { ChoiceRow } from '@/components/system/choice-row';

import { SegmentedControl } from '@/components/system/segmented-control';

import { IconButton } from '@/components/system/icon-button';
import { useId } from 'react';
import { ChevronLeft, ChevronRight, Copy, Download, Expand, File, FileArchive, FileAudio, FileCode2, FileText, FileVideo, Globe, ImageIcon, PanelLeft, PanelRight, Sheet } from 'lucide-react';
import { Button } from '@/components/system/button';

import { HtmlView, SavedHtmlView } from '@/components/chat-ui/artifacts/html-view';
import { AppPreviewView } from './app-preview-view';
import { HOTKEYS } from '@/constants/commands';
import { sessionFolder } from '@/lib/folders/source';
import type { PreviewPlace } from '@/lib/client/preview-place';

import { previewCopySource, previewDownload, previewNote, type ArtifactPreview } from './artifact-previews';
import { PreviewImage } from './preview-image';
import { PdfView } from './pdf-view';
import { TextFileView } from './text-file-view';
import { copyText } from '@/lib/clipboard';
import { FilePreviewView } from './file-preview-view';
import { filePreviewKind } from '@/lib/files/preview-types';
import { FileSourceTip } from './file-source-tip';
import { useSessionCookieReady } from '@/hooks/use-session-cookie-ready';
import { syncSessionCookie } from '@/lib/api/client';

/** The pieces the large dialog and the view beside a chat share. */

export function previewName(preview: ArtifactPreview): string {
  return preview.kind === 'html' || preview.kind === 'text' ? preview.path.split('/').at(-1) || preview.path : preview.name;
}

export function PreviewIcon({ preview, size = 13, className }: { preview: ArtifactPreview; size?: number; className?: string }) {
  const fileKind = preview.kind === 'file' ? filePreviewKind(preview.name) : null;
  const Icon = fileKind === 'video' ? FileVideo : fileKind === 'audio' ? FileAudio : fileKind === 'archive' ? FileArchive : fileKind === 'table' ? Sheet : fileKind === 'file' ? File : preview.kind === 'html' ? FileCode2 : preview.kind === 'saved-html' || preview.kind === 'app' ? Globe : preview.kind === 'image' ? ImageIcon : FileText;
  return <Icon size={size} aria-hidden className={className} />;
}

/** The file itself, filling the space it's given. */
export function PreviewBody({ preview }: { preview: ArtifactPreview }) {
  if (preview.kind === 'file') return <FilePreviewView key={JSON.stringify(preview.source)} source={preview.source} name={preview.name} />;
  if (preview.kind === 'text') return <TextFileView key={`${preview.sessionId}:${preview.path}`} sessionId={preview.sessionId} path={preview.path} />;
  if (preview.kind === 'html') return <HtmlView key={`${preview.sessionId}:${preview.path}`} source={sessionFolder(preview.sessionId)} path={preview.path} />;
  if (preview.kind === 'saved-html') return <SavedHtmlView key={`${preview.resultId}:${preview.fileName}`} resultId={preview.resultId} fileName={preview.fileName} name={preview.name} />;
  if (preview.kind === 'app') return <AppPreviewView key={`${preview.resultId}:${preview.targetId}:${preview.path ?? ''}`} resultId={preview.resultId} targetId={preview.targetId} path={preview.path} name={preview.name} />;
  if (preview.kind === 'image') return <PreviewImage key={preview.src} src={preview.src} alt={preview.alt || preview.name} zoomable />;
  return <PdfView key={preview.src} src={preview.src} name={preview.name} />;
}

/** Every file Ri holds downloads under its own name: PDFs, images, HTML and text
 * (`previewDownload`). The browser's PDF viewer has its own button too, but
 * not every browser shows that viewer (Android's Chrome gets page images),
 * and this one sits in the same place for every kind. `compact` is the icon
 * alone, for a narrow panel. */
export function PreviewDownload({ preview, compact = false }: { preview: ArtifactPreview; compact?: boolean }) {
  const cookieReady = useSessionCookieReady();
  const download = previewDownload(preview);
  if (!download) return null;
  const link = <a href={download.href} download={download.name} aria-label={compact ? `Download ${download.name}` : undefined} onClick={event => {
    if (cookieReady || event.defaultPrevented) return;
    event.preventDefault();
    void syncSessionCookie().then(() => {
      const anchor = document.createElement('a');
      anchor.href = download.href; anchor.download = download.name;
      anchor.click();
    });
  }}><Download />{!compact && 'Download'}</a>;
  if (!compact) return <Button
    asChild
    variant="ghost"
    size="xs"
    className="shrink-0"
  >{link}</Button>;
  return <IconButton
    asChild
    label="Download"
    tooltip="Download"
    variant="ghost"
    size="xs"
    className="shrink-0"
  >{link}</IconButton>;
}

/** The destination and its explicit copy action stay together in both preview headers. */
export function PreviewSource({ preview }: { preview: ArtifactPreview }) {
  const descriptionId = useId();
  const source = previewCopySource(preview);
  if (!source) return <span className="text-xs text-muted-foreground">{previewNote(preview)}</span>;
  return <FileSourceTip source={source.value} onlyWhenTextHidden>
    <ChoiceRow type="button" aria-label={source.label} aria-describedby={descriptionId}
      className="flex w-full min-w-0 items-center gap-3 text-left"
      onClick={() => {
        let value = source.value;
        if (source.label === 'Copy link') {
          try { value = new URL(value, window.location.href).href; } catch { /* An invalid source is still useful to copy as written. */ }
        }
        void copyText(value, source.label === 'Copy path' ? 'Path copied' : 'Link copied');
      }}>
      <span id={descriptionId} className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">{source.value}</span>
      <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-foreground"><Copy size={12} aria-hidden />{source.label}</span>
    </ChoiceRow>
  </FileSourceTip>;
}

/** Previous and Next through the other files in the same chat, with where this one is. */
export function PreviewSteps({ index, count, onStep }: { index: number; count: number; onStep: (delta: 1 | -1) => void }) {
  if (count < 2 || index < 0) return null;
  return (
    <div className="flex shrink-0 items-center gap-1">

        <IconButton
          disabled={index === 0}
          onClick={() => onStep(-1)}
          label="Previous preview"
          tooltip="Previous"
          shortcut={HOTKEYS.previewPrevious.label}
          variant="ghost"
          size="xs"
        ><ChevronLeft /></IconButton>

      <span className="min-w-12 text-center text-[11px] text-muted-foreground tabular-nums">{index + 1} of {count}</span>

        <IconButton
          disabled={index === count - 1}
          onClick={() => onStep(1)}
          label="Next preview"
          tooltip="Next"
          shortcut={HOTKEYS.previewNext.label}
          variant="ghost"
          size="xs"
        ><ChevronRight /></IconButton>

    </div>
  );
}

/**
 * Large or beside the chat: the place this file is in shows pressed, and the
 * other moves it there. Wherever it goes is where the next file opens too
 * (`preview-place.ts`). `side` is where the panel beside the chat is.
 */
export function PlaceSwitch({ place, side, onMove }: { place: PreviewPlace; side: 'left' | 'right'; onMove: () => void }) {
  const Beside = side === 'left' ? PanelLeft : PanelRight;
  return (
    <SegmentedControl
      mode="choice"
      ariaLabel="Where files open"
      value={place}
      onChange={(next) => {
        if (next !== place) onMove();
      }}
      iconOnly
      options={[
        { value: 'large', label: 'Show large', icon: <Expand /> },
        { value: 'beside', label: 'Show beside the chat', icon: <Beside /> },
      ]}
    />
  );
}

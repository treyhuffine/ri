
import { InlineAction } from '@/components/system/inline-action';
import { IconButton } from '@/components/system/icon-button';
/**
 * Inline file chip — a Tiptap atom node that renders as a small chip
 * directly in the flow of typed text. Position-preserving (where the
 * user pasted/dropped, the chip lives), removable (X click or
 * Backspace adjacent), serializable to a marker token
 * (`[[file:<fileName>]]`) for the execution chat path or a
 * `FileUIPart` for the coordinator path.
 *
 * The node carries the same `Attachment` shape that tasks/notes/areas
 * use — `fileName | originalName | mimeType | size | uploadedAt`
 * — so the editor speaks the same language as every other attachment
 * surface in the app. No separate marker id; `fileName` is the
 * stable key.
 */

import {
  Node, mergeAttributes, type NodeViewProps,
} from '@tiptap/core';
import { ReactNodeViewRenderer, NodeViewWrapper } from '@tiptap/react';
import { useMemo } from 'react';
import { FileText, X, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { attachmentUrl } from '@/lib/attachments/view';
import type { Attachment } from '@/db/types';
import { Tip } from '@/components/ui/tip';
import { attachmentPdfUrl } from '@/lib/sessions/reply-pdf';
import { useArtifactPreview, useArtifactPreviewCard, type ArtifactPreview } from '@/components/chat-ui/artifacts/artifact-preview-provider';

export const FILE_CHIP_NAME = 'fileChip';

/**
 * Chip attrs are a superset of the persisted `Attachment` shape:
 *   - `pending` true while the upload is in flight (placeholder chip,
 *     spinner shown). fileName in that state is a temporary uuid
 *     used to find + replace the chip after upload completes.
 *   - `pendingId` matches what `uploadAndInsert` stashes so the
 *     post-upload replace can find this exact chip.
 */
export interface FileChipAttrs extends Attachment {
  pending?: boolean;
  pendingId?: string;
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    fileChip: {
      /** Insert a file chip at the current cursor position. */
      insertFileChip: (attrs: FileChipAttrs) => ReturnType;
    };
  }
}

export const FileChipNode = Node.create<Record<string, never>>({
  name: FILE_CHIP_NAME,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      fileName: { default: '' },
      originalName: { default: '' },
      mimeType: { default: 'application/octet-stream' },
      size: { default: 0 },
      uploadedAt: { default: '' },
      pending: { default: false },
      pendingId: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: `span[data-file-chip]` }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { 'data-file-chip': 'true' }),
    ];
  },

  addCommands() {
    return {
      insertFileChip:
        (attrs: FileChipAttrs) =>
        ({ commands }) => {
          // Insert a paragraph break neither before nor after — chip is
          // inline so it slots straight into the cursor's text run.
          return commands.insertContent({
            type: FILE_CHIP_NAME,
            attrs,
          });
        },
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(FileChipView);
  },
});

/** How a draft's file opens: what it is, and where it's read from. */
export function draftFilePreview({ fileName, originalName, mimeType }: Pick<Attachment, 'fileName' | 'originalName' | 'mimeType'>): ArtifactPreview {
  const name = originalName || fileName;
  const src = attachmentUrl(fileName);
  if (mimeType.startsWith('image/')) return { kind: 'image', src, name, alt: name };
  if (mimeType === 'application/pdf') return { kind: 'pdf', src: attachmentPdfUrl(src, name), name, source: name };
  return {
    kind: 'file', name,
    source: { kind: 'attachment', fileName, ...(/^(audio|video)\//.test(mimeType) ? { media: mimeType.startsWith('audio/') ? 'audio' as const : 'video' as const } : {}) },
  };
}

function FileChipView({ node, editor, getPos, selected }: NodeViewProps) {
  const attrs = node.attrs as FileChipAttrs;
  const { fileName, originalName, mimeType, size, pending } = attrs;
  const display = originalName || fileName;
  const isImage = mimeType.startsWith('image/');
  const ready = !pending && !!fileName;
  const preview = useMemo(() => draftFilePreview({ fileName, originalName, mimeType }), [fileName, originalName, mimeType]);
  const open = useArtifactPreview();
  const previewRef = useArtifactPreviewCard(preview);

  const handleRemove = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (typeof getPos !== 'function') return;
    const pos = getPos();
    if (pos == null) return;
    editor
      .chain()
      .focus()
      .deleteRange({ from: pos, to: pos + node.nodeSize })
      .run();
  };

  // contentEditable=false so caret skips over the chip rather than
  // entering it; users can still backspace-from-right to select it.
  return (
    <NodeViewWrapper
      as="span"
      contentEditable={false}
      data-drag-handle="false"
      className={cn(
        'inline-flex items-center align-middle gap-1 px-1.5 py-0.5 mx-0.5',
        'rounded-md border bg-muted/40 text-foreground text-[12px] font-medium',
        'border-border hover:border-foreground/30 transition-colors',
        'cursor-default select-none',
        selected && 'ring-2 ring-primary/40 border-primary/40',
        pending && 'opacity-70',
      )}
    >
      <Tip label={pending ? `Uploading ${display}…` : `${display}${size ? ` · ${formatSize(size)}` : ''}`} onlyWhenTextHidden={!pending}>
        <InlineAction
          ref={ready ? previewRef : undefined}
          type="button"
          disabled={!ready}
          data-artifact-card={ready ? '' : undefined}
          aria-label={`Preview ${display}`}
          onClick={event => { event.stopPropagation(); open(preview, event.currentTarget); }}
          className="inline-flex min-w-0 items-center gap-1 text-left cursor-pointer disabled:cursor-wait"
        >
          {pending ? (
            <Loader2 size={11} className="text-muted-foreground/80 shrink-0 animate-spin" />
          ) : isImage ? (
            <img
              src={attachmentUrl(fileName)}
              alt=""
              className="w-4 h-4 rounded object-cover shrink-0"
            />
          ) : (
            <FileText size={11} className="text-muted-foreground/80 shrink-0" />
          )}
          <span className="font-mono text-[11px] truncate max-w-[180px]">{display}</span>
        </InlineAction>
      </Tip>
      <IconButton
        type="button"
        onMouseDown={event => event.preventDefault()}
        onClick={handleRemove}
        tabIndex={-1}
        label={`Remove ${display}`}
        variant="ghost"
        size="xs"
        focus="inside"
        className="ri-chip-remove ml-0.5 inline-flex items-center justify-center"
      >
        <X size={10} />
      </IconButton>
    </NodeViewWrapper>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 100) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

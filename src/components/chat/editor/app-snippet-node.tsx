import { IconButton } from '@/components/system/icon-button';
/**
 * A titled item an app put in the composer (OpenAI's `ui/message` titles,
 * docs/connected-mcp-apps.md "Messages"). It shows its title as a chip, is
 * removed as one unit, and sends as its text: the person sees "Agent dial",
 * the agent reads "Selected: agent dial". What they pick, draw or record in the
 * Browser is one too, with its picture or video inside: one thing they did is
 * one chip, and it opens.
 *
 * Inserted by the composer's app channel (`app-chat-intent.ts`), never typed.
 */
import { Node, mergeAttributes, type NodeViewProps } from '@tiptap/core';
import { ReactNodeViewRenderer, NodeViewWrapper } from '@tiptap/react';
import { useMemo } from 'react';
import { AppWindow, FileText, Video, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Attachment } from '@/db/types';
import { attachmentUrl } from '@/lib/attachments/view';
import { useArtifactPreview, useArtifactPreviewCard } from '@/components/chat-ui/artifacts/artifact-preview-provider';
import { InlineAction } from '@/components/system/inline-action';
import { Tip } from '@/components/ui/tip';
import { draftFilePreview } from './file-chip-node';

export const APP_SNIPPET_NAME = 'appSnippet';

export interface AppSnippetAttrs {
  /** What the person sees. */
  title: string;
  /** What the message carries. */
  text: string;
  /** What goes with it, first the one that shows what it is. */
  files: Attachment[];
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    appSnippet: {
      /** Insert a titled app item at the cursor. */
      insertAppSnippet: (attrs: AppSnippetAttrs) => ReturnType;
    };
  }
}

function filesIn(json: string | null): Attachment[] {
  try {
    const files: unknown = JSON.parse(json ?? '[]');
    return Array.isArray(files) ? files.filter((file): file is Attachment => typeof file?.fileName === 'string' && typeof file.mimeType === 'string') : [];
  } catch {
    return [];
  }
}

export const AppSnippetNode = Node.create({
  name: APP_SNIPPET_NAME,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      title: { default: '' },
      text: { default: '' },
      // As one attribute, since cutting and pasting a chip goes through HTML.
      files: {
        default: [],
        parseHTML: element => filesIn(element.getAttribute('data-files')),
        renderHTML: ({ files }) => (files as Attachment[]).length ? { 'data-files': JSON.stringify(files) } : {},
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-app-snippet]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-app-snippet': 'true' })];
  },

  addCommands() {
    return {
      insertAppSnippet:
        (attrs: AppSnippetAttrs) =>
        ({ commands }) =>
          commands.insertContent({ type: APP_SNIPPET_NAME, attrs }),
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(AppSnippetView);
  },
});

/** A snippet's preview: its text, shortened for a tooltip. */
export function snippetPreview(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 240 ? `${flat.slice(0, 239)}…` : flat;
}

function AppSnippetView({ node, editor, getPos, selected }: NodeViewProps) {
  const attrs = node.attrs as AppSnippetAttrs;
  const file = attrs.files[0];
  const remove = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (typeof getPos !== 'function') return;
    const pos = getPos();
    if (pos == null) return;
    editor.chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize }).run();
  };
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
      )}
    >
      {file ? <SnippetFile {...attrs} file={file} /> : (
        <Tip label={snippetPreview(attrs.text)}>
          <span className="inline-flex min-w-0 items-center gap-1">
            <AppWindow size={11} className="shrink-0 text-muted-foreground/80" aria-hidden />
            <SnippetTitle>{attrs.title}</SnippetTitle>
          </span>
        </Tip>
      )}
      <IconButton
        type="button"
        onMouseDown={remove}
        tabIndex={-1}
        label={`Remove ${attrs.title}`}
        variant="ghost"
        size="xs"
        className="ri-chip-remove ml-0.5 inline-flex items-center justify-center"
      >
        <X size={10} />
      </IconButton>
    </NodeViewWrapper>
  );
}

const SnippetTitle = ({ children }: { children: string }) => <span className="max-w-[200px] truncate text-[11px]">{children}</span>;

/** The chip's name with its picture, or a sign of what it is, opening it like any file in the draft. */
function SnippetFile({ title, text, file }: AppSnippetAttrs & { file: Attachment }) {
  const preview = useMemo(() => draftFilePreview(file), [file]);
  const open = useArtifactPreview();
  const card = useArtifactPreviewCard(preview);
  const Icon = file.mimeType.startsWith('video/') ? Video : FileText;
  return (
    <Tip label={snippetPreview(text)}>
      <InlineAction
        ref={card}
        type="button"
        data-artifact-card=""
        aria-label={`Preview ${title}`}
        onClick={event => { event.stopPropagation(); open(preview, event.currentTarget); }}
        className="inline-flex min-w-0 cursor-pointer items-center gap-1 text-left"
      >
        {file.mimeType.startsWith('image/')
          ? <img src={attachmentUrl(file.fileName)} alt="" className="size-4 shrink-0 rounded object-cover" />
          : <Icon size={11} className="shrink-0 text-muted-foreground/80" aria-hidden />}
        <SnippetTitle>{title}</SnippetTitle>
      </InlineAction>
    </Tip>
  );
}

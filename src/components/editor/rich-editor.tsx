'use client'
import { TextArea } from '@/components/system/text-area';

import { useEditor, EditorContent } from '@tiptap/react'
import { RiStarterKit } from './starter-kit'
import { Markdown } from '@tiptap/markdown'
import Placeholder from '@tiptap/extension-placeholder'
import Typography from '@tiptap/extension-typography'
import TaskList from '@tiptap/extension-task-list'
import { TaskItem } from './task-item'
import Highlight from '@tiptap/extension-highlight'
import Underline from '@tiptap/extension-underline'
import Link from '@tiptap/extension-link'
import Image from '@tiptap/extension-image'
import CharacterCount from '@tiptap/extension-character-count'
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight'
import { common, createLowlight } from 'lowlight'
import { DragHandle } from './drag-handle'
import AutoJoiner from 'tiptap-extension-auto-joiner'
import {
  CollapsibleHeading,
  applyFoldedHeadingIds,
  getFoldedHeadingIds,
} from './collapsible-heading'
import { Toggle, ToggleSummary, ToggleContent } from './toggle-block'
import { Paragraph } from './paragraph'
import { EditorBubbleMenu } from './editor-bubble-menu'
import { ListKeymap } from './list-keymap'
import { SlashCommands } from './slash-commands'
import { EntityLinkNode } from './entity-link-node'
import { FileLinkNode } from './file-link-node'
import { EntityLinkMenuExtension } from './entity-link-menu/extension'
import { useEntityLinkHome } from './entity-link-scope'
import { useOptionalHomeContext } from '@/components/home/home-context'
import { pastedEntityLinks } from './pasted-entity-links'
import { useCallback, useEffect, useRef } from 'react'
import { useAutosizeTextarea } from '@/hooks/use-autosize-textarea'
import type { Editor, JSONContent } from '@tiptap/core'
import type { Attachment } from '@/db/types'
import { insertUploadedFiles, type AttachmentStore } from './upload-files'
import { TextSelection } from '@tiptap/pm/state'
import { changedParts } from './changed-parts'

const lowlight = createLowlight(common)

/**
 * Show a new version of the text by changing only the parts that differ. The
 * caret, the scroll position and open menus stay where they are, and undo
 * still takes back only what was typed here, never what arrived.
 */
function showDocument(editor: Editor, content: JSONContent): void {
  const next = editor.schema.nodeFromJSON(content)
  const { doc, tr } = editor.state
  // From the end, so the places before each change stay where they were.
  for (const { from, to, slice } of changedParts(doc, next).reverse()) tr.replace(from, to, slice)
  if (!tr.docChanged) return
  if (!tr.doc.eq(next)) {
    editor.commands.setContent(content, { emitUpdate: false })
    return
  }
  // Words that arrive right where someone is typing go after the caret, so their next letter still joins their own.
  const { selection } = editor.state
  if (selection instanceof TextSelection && selection.empty && editor.isFocused && document.hasFocus()) {
    const caret = tr.mapping.mapResult(selection.head, -1)
    if (!caret.deleted) tr.setSelection(TextSelection.near(tr.doc.resolve(caret.pos), -1))
  }
  editor.view.dispatch(tr.setMeta('preventUpdate', true).setMeta('addToHistory', false))
}

/** How this editor would write the same markdown, for comparing text it wrote with text it didn't. */
function canonicalFor(editor: Editor): (markdown: string) => string {
  const { markdown: manager, schema } = editor
  return (markdown) => {
    const parsed = manager?.parse(markdown)
    return parsed && manager ? manager.serialize(schema.nodeFromJSON(parsed).toJSON()) : markdown
  }
}

/** Text that other windows change too (docs/multi-window.md). */
export interface LiveText {
  /** What the editor should show at this moment. */
  text(): string | undefined
  /** The editor now holds `text`. `canonical` writes any markdown the way this editor would. */
  took(text: string, canonical: (markdown: string) => string): void
}

export interface RichEditorProps {
  /**
   * Take in new text as soon as it arrives, even while focused. Its owner
   * offers none while typing is unsaved, so nothing moves mid-sentence, and
   * hears back exactly when the editor holds it.
   */
  live?: LiveText
  /** Shared editors acknowledge a revision only with the synchronous text replacement. */
  applyExternalContent?: (content: string, apply: () => void) => void
  /** Initial content as markdown string */
  content?: string
  /** Called when content changes, with markdown string */
  onChange?: (markdown: string) => void
  /** Placeholder text for body */
  placeholder?: string
  /** Whether the editor is read-only */
  editable?: boolean
  /** Additional class names for the editor wrapper */
  className?: string
  /** Auto-focus the editor on mount */
  autoFocus?: 'start' | 'end' | false;
  /** Hide the built-in word/character count footer */
  hideFooter?: boolean
  /** Called when a file is uploaded via drag/drop/paste. The parent should
   *  accumulate these in a ref and include them in the save payload so the
   *  server can populate attachment metadata (originalName, mimeType, size)
   *  on the entity's manifest without a cross-entity lookup. */
  onAttachment?: (attachment: Attachment) => void
  /** Where dropped, pasted and picked files go, when not this Ri's own attachments. */
  attachmentStore?: AttachmentStore
  /** Heading IDs that should be folded on initial render. Identity is `${ordinal}:${text}`
   *  — see collapsible-heading.tsx. Survives reorders/inserts; lost on rename or
   *  level change (toggle to re-set). */
  foldedHeadings?: readonly string[]
  /** Fires when the user toggles a heading fold. The full current set is sent
   *  every time so the parent just persists `foldedHeadings = arg`. */
  onFoldedHeadingsChange?: (folded: string[]) => void
  /** The live editor once it exists (null on unmount), for a parent that acts
   *  on the selection or replaces the text itself (the scratchpad). */
  onEditor?: (editor: Editor | null) => void
}

export function RichEditor({
  content = '',
  onChange,
  placeholder = "Start writing, or type '/' for commands...",
  editable = true,
  className = '',
  autoFocus = false,
  hideFooter = false,
  onAttachment,
  attachmentStore,
  foldedHeadings,
  onFoldedHeadingsChange,
  applyExternalContent,
  live,
  onEditor,
}: RichEditorProps) {
  const liveRef = useRef(live)
  liveRef.current = live
  const externalContentRef = useRef(applyExternalContent)
  externalContentRef.current = applyExternalContent
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  const onAttachmentRef = useRef(onAttachment)
  onAttachmentRef.current = onAttachment
  const attachmentStoreRef = useRef(attachmentStore)
  attachmentStoreRef.current = attachmentStore

  const onFoldedChangeRef = useRef(onFoldedHeadingsChange)
  onFoldedChangeRef.current = onFoldedHeadingsChange

  // Folded set we last applied / emitted — guards against re-applying on every
  // doc update and against echoing changes the parent just told us about.
  const foldedRef = useRef<readonly string[]>(foldedHeadings ?? [])

  // The drop/paste handlers need the live Editor (for schema-aware
  // `insertContentAt`) but `useEditor`'s editorProps callbacks close over
  // the still-uninitialized `editor` const. A ref bridges that — it's set
  // imperatively below after `useEditor` returns, and read at event time.
  const editorRef = useRef<Editor | null>(null)

  // Freeze initial content so useEditor only uses it on creation.
  // We handle subsequent updates ourselves via the sync effect below.
  const initialContentRef = useRef(content)

  // Track whether we're in the middle of an external (prop-driven) sync so
  // the onUpdate handler can skip firing onChange, which would trigger a
  // debounced save that could overwrite the AI's DB write with stale content.
  const isSyncingRef = useRef(false)
  const prevContentRef = useRef(content)

  const linkHome = useEntityLinkHome()
  const thisHome = useOptionalHomeContext()?.home.id
  // The Home this text belongs to: a shared body's team, or the Home it's open in.
  const textHome = linkHome ?? thisHome
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      RiStarterKit.configure({
        heading: false,
        codeBlock: false,
        // Replaced with a patched Paragraph below — upstream's
        // renderMarkdown drops blank lines adjacent to headings.
        // See src/components/editor/paragraph.ts for the why.
        paragraph: false,
      }),
      Paragraph,
      CollapsibleHeading,
      Toggle,
      ToggleSummary,
      ToggleContent,
      Markdown,
      EntityLinkNode,
      FileLinkNode.configure({ getAttachmentUrl: (name) => attachmentStoreRef.current?.url(name) }),
      EntityLinkMenuExtension.configure({ teamId: linkHome }),
      Placeholder.configure({
        placeholder: ({ node, pos, editor }) => {
          if (node.type.name === 'collapsibleHeading') {
            return node.attrs.level === 1
              ? 'Heading 1'
              : node.attrs.level === 2
                ? 'Heading 2'
                : 'Heading 3'
          }
          if (node.type.name === 'toggleSummary') {
            return 'Toggle'
          }
          // The empty paragraph seeded inside a toggle body gets its own hint
          // instead of the generic body placeholder.
          if (node.type.name === 'paragraph') {
            try {
              if (editor.state.doc.resolve(pos).parent?.type.name === 'toggleContent') {
                return 'Empty toggle. Click to add content'
              }
            } catch {
              // pos may be out of range mid-transaction — fall through.
            }
          }
          return placeholder
        },
        showOnlyCurrent: true,
      }),
      Typography,
      TaskList,
      TaskItem.configure({ nested: true }),
      Highlight.configure({ multicolor: false }),
      Underline,
      Link.configure({
        openOnClick: false,
        HTMLAttributes: {
          class: 'text-primary underline underline-offset-2 cursor-pointer',
        },
      }),
      Image.configure({
        HTMLAttributes: {
          class: 'rounded-lg max-w-full',
        },
      }),
      CodeBlockLowlight.configure({
        lowlight,
      }),
      CharacterCount,
      SlashCommands.configure({
        getAttachmentHandler: () => onAttachmentRef.current,
        getAttachmentStore: () => attachmentStoreRef.current,
      }),
      ListKeymap,
      DragHandle.configure({
        // see ./drag-handle.ts. Empty paragraphs are skipped by the block
        // detector so the "+" gutter button stays the only UI on those.
      }),
      AutoJoiner,
    ],
    content: initialContentRef.current,
    ...(initialContentRef.current ? { contentType: 'markdown' as const } : {}),
    editorProps: {
      attributes: {
        class: 'rich-editor-body outline-none',
        spellcheck: 'true',
        // Disable Grammarly — it fights with ProseMirror's DOM and causes infinite loops
        'data-gramm': 'false',
        'data-gramm_editor': 'false',
        'data-enable-grammarly': 'false',
      },
      // Cmd/Ctrl+Enter is reserved as an app-level hotkey ("open full page").
      // StarterKit's HardBreak binds Mod-Enter to insert a line break, and
      // ProseMirror runs that keymap before the keydown bubbles up to the
      // slideout's navigation listener — so the break got inserted right as we
      // navigated. editorProps.handleKeyDown is checked ahead of the keymap
      // plugins, so returning true here swallows the break without calling
      // stopPropagation, letting the event still reach the document listener.
      // Shift+Enter remains the in-editor hard-break shortcut.
      handleKeyDown: (_view, event) => {
        if (
          event.key === 'Enter' &&
          (event.metaKey || event.ctrlKey) &&
          !event.shiftKey
        ) {
          return true
        }
        return false
      },
      // Drag-and-drop file uploads. Internal ProseMirror drags (node moves
      // within the doc) have `moved=true` and we ignore those — only external
      // file drops trigger the upload path.
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false
        const editor = editorRef.current
        if (!editor) return false
        const dt = (event as DragEvent).dataTransfer
        const files = Array.from(dt?.files ?? []).filter((f) => f.type.startsWith('image/'))
        if (files.length === 0) return false
        event.preventDefault()
        const coords = view.posAtCoords({
          left: (event as DragEvent).clientX,
          top: (event as DragEvent).clientY,
        })
        const pos = coords?.pos ?? view.state.selection.to
        void insertUploadedFiles(editor, files, pos, onAttachmentRef.current, attachmentStoreRef.current)
        return true
      },
      handlePaste: (view, event) => {
        const editor = editorRef.current
        if (!editor) return false
        const cb = (event as ClipboardEvent).clipboardData
        const files = Array.from(cb?.files ?? []).filter((f) => f.type.startsWith('image/'))
        if (files.length === 0) {
          // A task or note link becomes its chip now, not when the text is next opened.
          // Formatted text keeps its formatting, and code keeps what was pasted.
          if (cb?.getData('text/html') || editor.isActive('codeBlock') || editor.isActive('code')) return false
          const content = pastedEntityLinks(cb?.getData('text/plain') ?? '', textHome)
          if (!content) return false
          event.preventDefault()
          return editor.chain().focus().insertContent(content).run()
        }
        event.preventDefault()
        const pos = view.state.selection.to
        void insertUploadedFiles(editor, files, pos, onAttachmentRef.current, attachmentStoreRef.current)
        return true
      },
    },
    onUpdate: ({ editor }) => {
      // During external syncs, suppress onChange to avoid re-saving stale content
      if (isSyncingRef.current) return
      const md = editor.getMarkdown()
      prevContentRef.current = md
      onChangeRef.current?.(md)
    },
    autofocus: autoFocus ? autoFocus : false,
  })

  editorRef.current = editor

  const onEditorRef = useRef(onEditor)
  onEditorRef.current = onEditor
  useEffect(() => {
    if (!editor) return
    onEditorRef.current?.(editor)
    return () => onEditorRef.current?.(null)
  }, [editor])

  // Sync editable state at runtime (e.g. disable while AI is working).
  // Blur before disabling so the focus gate in the content-sync effect
  // releases and pending AI-driven body updates can apply. Pass emitUpdate=false
  // to prevent setEditable from firing onUpdate with stale content.
  useEffect(() => {
    if (editor && editor.isEditable !== editable) {
      if (!editable && editor.isFocused) editor.commands.blur()
      editor.setEditable(editable, false)
    }
  }, [editor, editable])

  // Sync external content changes (e.g. AI tool updates) into the editor.
  // Skip while the editor is focused — the user is typing, and the prop is
  // almost always a stale echo from a debounced save round-trip. Overwriting
  // here is what produced the "words delete and reappear" jerkiness. A `live`
  // editor is never handed a stale echo, so it takes new text either way.
  // Deferred via queueMicrotask because TipTap's setContent calls flushSync,
  // which can't run inside a React useEffect (commit phase).
  useEffect(() => {
    if (!editor || content === prevContentRef.current) return
    if (editor.isFocused && !liveRef.current) return
    let cancelled = false
    queueMicrotask(() => {
      // Focus or local text may have changed since React scheduled this sync.
      if (cancelled || editor.isDestroyed || (editor.isFocused && !liveRef.current)) return
      const markdownToSet = liveRef.current?.text() ?? content
      if (markdownToSet === prevContentRef.current) return
      const jsonContent = editor.markdown?.parse(markdownToSet)
      if (!jsonContent) return
      isSyncingRef.current = true
      try {
        const apply = () => {
          showDocument(editor, jsonContent)
          prevContentRef.current = markdownToSet
          applyFoldedHeadingIds(editor, foldedRef.current)
        }
        if (externalContentRef.current) externalContentRef.current(markdownToSet, apply)
        else if (editor.getMarkdown() !== markdownToSet) apply()
        else prevContentRef.current = markdownToSet
        liveRef.current?.took(markdownToSet, canonicalFor(editor))
      } finally {
        isSyncingRef.current = false
      }
    })
    return () => { cancelled = true }
  }, [editor, content])

  // The text it opened with is text it holds.
  useEffect(() => {
    if (editor) liveRef.current?.took(prevContentRef.current, canonicalFor(editor))
  }, [editor])

  // Apply initial folds once after the editor mounts. Keyed only on `editor`
  // (not on foldedHeadings) so the parent's saved-state echo doesn't keep
  // re-folding things the user just opened.
  useEffect(() => {
    if (!editor) return
    applyFoldedHeadingIds(editor, foldedRef.current)
  }, [editor])

  // Watch for fold toggles and report up. Diff against the last known set so we
  // only emit when the fold state actually changed (skipping plain text edits).
  useEffect(() => {
    if (!editor) return
    const handler = ({ editor: ed }: { editor: Editor }) => {
      const next = getFoldedHeadingIds(ed)
      const prev = foldedRef.current
      if (next.length === prev.length && next.every((id, i) => id === prev[i])) return
      foldedRef.current = next
      onFoldedChangeRef.current?.(next)
    }
    editor.on('update', handler)
    return () => {
      editor.off('update', handler)
    }
  }, [editor])

  // Notion-style: clicks anywhere in the editor wrapper that miss the
  // contenteditable still focus the editor and drop the cursor at the end.
  // ProseMirror handles in-body clicks natively; we only intercept the
  // surrounding bare area (and skip interactive UI like menu buttons).
  const handleWrapperMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!editor || !editor.isEditable) return
      const target = e.target as HTMLElement
      if (target.closest('.rich-editor-body')) return
      if (target.closest('button, a, input, label, [contenteditable="false"]')) return
      // The global drag handle lives in the gutter (sibling of the editor body,
      // not inside it). Bail out so its native HTML5 dragstart isn't cancelled.
      if (target.closest('.drag-handle, [data-drag-handle]')) return
      e.preventDefault()
      editor.commands.focus('end')
    },
    [editor]
  )

  if (!editor) {
    return (
      <div className={`rich-editor-skeleton animate-pulse ${className}`}>
        <div className="h-4 bg-muted rounded w-3/4 mb-3" />
        <div className="h-3 bg-muted rounded w-full mb-2" />
        <div className="h-3 bg-muted rounded w-5/6 mb-2" />
        <div className="h-3 bg-muted rounded w-2/3" />
      </div>
    )
  }

  return (
    <div
      className={`rich-editor relative cursor-text ${className}`}
      onMouseDown={handleWrapperMouseDown}
    >
      <EditorBubbleMenu editor={editor} />
      <EditorContent editor={editor} />
      {editor && !hideFooter && (
        <div className="flex items-center gap-3 mt-4 pt-3 border-t border-border text-xs text-muted-foreground">
          <span>{editor.storage.characterCount.words()} words</span>
          <span>{editor.storage.characterCount.characters()} characters</span>
        </div>
      )}
    </div>
  )
}

export interface NoteEditorProps {
  applyExternalContent?: RichEditorProps['applyExternalContent']
  live?: RichEditorProps['live']
  title?: string
  body?: string
  onTitleChange?: (title: string) => void
  onBodyChange?: (markdown: string) => void
  /** Focus the title field on mount instead of the body */
  autoFocusTitle?: boolean
  /** Hide the built-in word/character count footer (e.g. when shown elsewhere) */
  hideFooter?: boolean
  /** Disable editing (e.g. while AI is working) */
  disabled?: boolean
  /** Optional content rendered below the title */
  metadata?: React.ReactNode
  /** Forwarded to the inner RichEditor — see RichEditorProps.onAttachment. */
  onAttachment?: (attachment: Attachment) => void
  /** Forwarded to the inner RichEditor: where its files go. */
  attachmentStore?: AttachmentStore
  /** See RichEditorProps.foldedHeadings / onFoldedHeadingsChange. */
  foldedHeadings?: readonly string[]
  onFoldedHeadingsChange?: (folded: string[]) => void
}

export function NoteEditor({
  title = '',
  body = '',
  onTitleChange,
  onBodyChange,
  autoFocusTitle = false,
  hideFooter = false,
  disabled = false,
  metadata,
  onAttachment,
  attachmentStore,
  foldedHeadings,
  onFoldedHeadingsChange,
  applyExternalContent,
  live,
}: NoteEditorProps) {
  const { ref: attachTitle, element: titleRef, resize: resizeTitle } = useAutosizeTextarea()

  const handleTitleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key !== 'Enter') return
      // Swallow the keystroke so the title never gains a newline.
      e.preventDefault()
      // Cmd/Ctrl+Enter is the "open full page" hotkey, handled by a
      // document-level listener in the slideout. Don't jump focus into the
      // body — let the navigation listener take over.
      if (e.metaKey || e.ctrlKey) return
      // This note's own text. Other open tabs have theirs on the page too.
      e.currentTarget.closest('.note-editor')?.querySelector<HTMLElement>('.rich-editor-body')?.focus()
    },
    []
  )

  const handleTitleInput = useCallback(
    (e: React.FormEvent<HTMLTextAreaElement>) => {
      const target = e.currentTarget
      resizeTitle()
      onTitleChange?.(target.value)
    },
    [onTitleChange, resizeTitle]
  )

  const showTitle = useCallback(() => {
    if (!titleRef.current || titleRef.current.value === title) return
    titleRef.current.value = title
    resizeTitle()
  }, [title, titleRef, resizeTitle])

  // A title changed elsewhere waits while this one is being typed in, and
  // shows on leaving it. One clicked into in a window someone has since left
  // follows along.
  useEffect(() => {
    if (document.activeElement !== titleRef.current || !document.hasFocus()) showTitle()
  }, [showTitle, titleRef])

  return (
    <div className="note-editor w-full mx-auto pb-16">
      {/* Title */}
      <TextArea
        ref={attachTitle}
        className="w-full"
        placeholder="Note title"
        defaultValue={title}
        onInput={handleTitleInput}
        onKeyDown={handleTitleKeyDown}
        onBlur={showTitle}
        autoFocus={autoFocusTitle}
        rows={1}
        disabled={disabled}
        data-gramm="false"
        data-gramm_editor="false"
        data-enable-grammarly="false"
        purpose="title"
        titleSize="document"
        autoSize
        aria-label={'Note title'}
      />

      {metadata}

      {/* Body — the pl-10 reserves room for the drag-handle + plus gutter. */}
      <div className="mt-6">
        <RichEditor
          content={body}
          applyExternalContent={applyExternalContent}
          live={live}
          onChange={onBodyChange}
          editable={!disabled}
          autoFocus={autoFocusTitle ? false : 'start'}
          hideFooter={hideFooter}
          onAttachment={onAttachment}
          attachmentStore={attachmentStore}
          foldedHeadings={foldedHeadings}
          onFoldedHeadingsChange={onFoldedHeadingsChange}
        />
      </div>
    </div>
  )
}

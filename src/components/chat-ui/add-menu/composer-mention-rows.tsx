'use client';

import type { RefObject } from 'react';
import { Bot, CheckSquare, LayoutGrid, StickyNote } from 'lucide-react';
import type { ChatInputEditorHandle } from '@/components/chat/editor/chat-input-editor';
import { mentionKind } from '@/components/chat/editor/mention-menu/ranking';
import type { MentionFilter } from '@/components/chat/editor/mention-menu/types';
import { INTEGRATION_LABELS } from '@/constants/integrations';
import { AddMenuRow } from './composer-add-menu';

/**
 * The same context shortcuts before and after launch, using the editor's existing picker. Apps opens
 * `app:`, every app the chat can use, connected services like Gmail included.
 */
export function ComposerMentionRows({ editor, agents = false, apps = false }: {
  editor: RefObject<ChatInputEditorHandle | null>;
  agents?: boolean;
  apps?: boolean;
}) {
  const open = (kind: MentionFilter) => () => editor.current?.openMentionMenu(mentionKind(kind).prefix);
  return <>
    <AddMenuRow icon={CheckSquare} onSelect={open('task')}>Tasks</AddMenuRow>
    <AddMenuRow icon={StickyNote} onSelect={open('note')}>Notes</AddMenuRow>
    {agents && <AddMenuRow icon={Bot} onSelect={open('agent')}>Agents</AddMenuRow>}
    {apps && <AddMenuRow icon={LayoutGrid} onSelect={open('app')}>{INTEGRATION_LABELS.plural}</AddMenuRow>}
  </>;
}

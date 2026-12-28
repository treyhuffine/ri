'use client';

import { useHomeStorageScope } from '@/components/home/home-context';
import { Fragment, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { MessageSquare } from 'lucide-react';
import type { WorkspaceRecord } from '@/db/types';
import type { AgentTab } from '@/types/dashboard';
import { useAgentExecutions, useAgentPreviews } from '@/hooks/use-agent';
import { cn } from '@/lib/utils';
import {
  FloatingToolsBox,
  TerminalToolsMini,
  TerminalToolsRow,
  ToolsDivider,
  ToolsMini,
  ToolsRow,
  ToolsStripDivider,
} from '@/components/executions/workbench/tools-box';
import { HOTKEYS } from '@/constants/commands';
import { Kbd } from '@/components/ui/kbd';
import { useArtifactPreviewStore, useBesidePreview } from '@/components/chat-ui/artifacts/artifact-preview-provider';
import { PreviewIcon, previewName } from '@/components/chat-ui/artifacts/artifact-preview-parts';
import { agentToolTabs } from './agent-tools';
import { useStartedSummary } from '@/hooks/use-started-chats';
import { useBesideChatSummary } from './agent-beside-chat';

/**
 * The agent view's tools while its panel is closed: the execution view's
 * floating box (`FloatingToolsBox`), with this view's own tools. Without it
 * the only sign the tools exist is the panel toggle in the header.
 *
 * One row per tab, in the strip's order, with the terminal after Files as
 * in the execution's box, then the file and the chat open beside the main
 * chat when there are any. A row opens the panel on it, and the terminal's
 * shows or hides the drawer below. Status is text, as in the execution's
 * box: who needs you in Overview, how many previews are running.
 */
export function AgentToolsBox({
  workspace,
  onShow,
  terminal,
  file,
  chat,
  below,
}: {
  workspace: WorkspaceRecord;
  onShow: (tab: AgentTab) => void;
  /** The terminal drawer. Left out where there's no terminal (a phone or tablet). */
  terminal?: { open: boolean; onToggle: () => void };
  /** The file beside the main chat, and how to bring it forward. */
  file?: { host: string; onShow: () => void } | null;
  /** The chat beside the main chat, and how to bring it forward. */
  chat?: { id: string; onShow: () => void } | null;
  /** Under the full box, while there's room for it. */
  below?: ReactNode;
}) {
  const { needsYou, working } = useAgentExecutions(workspace.id);
  const { data } = useAgentPreviews(workspace.id);
  const running = (data?.previews ?? []).filter((p) => p.serverStatus === 'running').length;
  const started = useStartedSummary({ workspaceId: workspace.id });
  const tabs = agentToolTabs(started.count > 0, 'overview', !useHomeStorageScope());

  const status: Partial<Record<AgentTab, { text: string; tone: string; dot: string } | null>> = {
    overview: needsYou.length > 0
      ? { text: `${needsYou.length} ${needsYou.length === 1 ? 'needs' : 'need'} you`, tone: 'text-amber-600 dark:text-amber-400', dot: 'bg-amber-500' }
      : working.length > 0
        ? { text: `${working.length} working`, tone: '', dot: 'bg-emerald-500 animate-pulse' }
        : null,
    preview: running > 0 ? { text: `${running} running`, tone: '', dot: 'bg-emerald-500' } : null,
    // Read like Chats: who needs you, else how many are working, else how many are open.
    started: started.needs > 0
      ? { text: `${started.needs} ${started.needs === 1 ? 'needs' : 'need'} you`, tone: 'text-amber-600 dark:text-amber-400', dot: 'bg-amber-500' }
      : started.working > 0
        ? { text: `${started.working} working`, tone: '', dot: 'bg-emerald-500 animate-pulse' }
        : started.open > 0 ? { text: `${started.open} open`, tone: '', dot: '' } : null,
  };

  return (
    <FloatingToolsBox
      label={`${workspace.name} tools`}
      below={below}
      list={
        <div className="flex flex-col">
          {tabs.map(({ id, label, Icon }) => {
            const s = status[id];
            return (
              <Fragment key={id}>
                <ToolsRow
                  icon={<Icon size={15} />}
                  label={label}
                  right={s ? <span className={s.tone}>{s.text}</span> : id === 'files' ? <Kbd aria-hidden>{HOTKEYS.goToFile.label}</Kbd> : null}
                  onClick={() => onShow(id)}
                />
                {id === 'files' && terminal && <TerminalToolsRow {...terminal} />}
              </Fragment>
            );
          })}
          {(file || chat) && <ToolsDivider />}
          {file && <BesideFileRow host={file.host} onShow={file.onShow} />}
          {chat && <BesideChatRow chatId={chat.id} onShow={chat.onShow} />}
        </div>
      }
      strip={
        <>
          {tabs.map(({ id, label, Icon }) => {
            const s = status[id];
            return (
              <Fragment key={id}>
                <ToolsMini
                  icon={<Icon size={16} />}
                  label={s ? `${label} · ${s.text}` : label}
                  badge={s?.dot}
                  onClick={() => onShow(id)}
                />
                {id === 'files' && terminal && <TerminalToolsMini {...terminal} />}
              </Fragment>
            );
          })}
          {(file || chat) && <ToolsStripDivider />}
          {file && <BesideFileMini host={file.host} onShow={file.onShow} />}
          {chat && <BesideChatMini chatId={chat.id} onShow={chat.onShow} />}
        </>
      }
    />
  );
}

/** Brings the file forward with focus in it, as its card and its tab do, so its keys work at once (the box goes as the panel opens). */
function useShowFile(host: string, onShow: () => void) {
  const store = useArtifactPreviewStore();
  return () => {
    flushSync(onShow);
    store.focusBeside(host);
  };
}

function BesideFileRow({ host, onShow }: { host: string; onShow: () => void }) {
  const open = useBesidePreview(host);
  const show = useShowFile(host, onShow);
  if (!open) return null;
  return <ToolsRow icon={<PreviewIcon preview={open.preview} size={15} />} label={previewName(open.preview)} onClick={show} />;
}

function BesideFileMini({ host, onShow }: { host: string; onShow: () => void }) {
  const open = useBesidePreview(host);
  const show = useShowFile(host, onShow);
  if (!open) return null;
  return <ToolsMini icon={<PreviewIcon preview={open.preview} size={16} />} label={previewName(open.preview)} onClick={show} />;
}

function BesideChatRow({ chatId, onShow }: { chatId: string; onShow: () => void }) {
  const { title, dot } = useBesideChatSummary(chatId);
  return (
    <ToolsRow
      icon={<MessageSquare size={15} />}
      label={title}
      right={dot && <span aria-hidden className={cn('h-1.5 w-1.5 rounded-full', dot)} />}
      title="The chat open beside the agent"
      onClick={onShow}
    />
  );
}

function BesideChatMini({ chatId, onShow }: { chatId: string; onShow: () => void }) {
  const { title, dot } = useBesideChatSummary(chatId);
  return <ToolsMini icon={<MessageSquare size={16} />} label={title} badge={dot ?? undefined} onClick={onShow} />;
}

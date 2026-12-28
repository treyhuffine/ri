'use client';

import { Button } from '@/components/system/button';
import { Command } from 'cmdk';
import { Bot, ChevronDown, Search } from 'lucide-react';
import type { WorkspaceRecord } from '@/db/types';
import { cn } from '@/lib/utils';
import { AgentIcon } from '@/components/agents/agent-icon';
import { LauncherPicker } from './launcher/launcher-picker';

export function WorkspacePicker({
  workspaces,
  workspaceId,
  open,
  onOpenChange,
  onChange,
}: {
  workspaces: Pick<WorkspaceRecord, 'id' | 'name' | 'emoji' | 'attachments' | 'areaId'>[];
  workspaceId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (id: string) => void;
}) {
  const current = workspaces.find((w) => w.id === workspaceId);

  return (
    <LauncherPicker
      open={open}
      onOpenChange={onOpenChange}
      title="Choose an agent"
      align="start"
      className="w-64 p-0"
      trigger={
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="inline-flex items-center gap-1.5"
        >
          {current ? <AgentIcon workspace={current} size="xs" /> : <Bot size={12} className="text-primary/80" />}
          {current?.name ?? 'Pick an agent'}
          <ChevronDown size={11} className={current ? 'text-muted-foreground/60' : 'text-primary/70'} />
        </Button>
      }
    >
        <Command loop className="flex flex-col">
          <div className="flex items-center gap-1.5 border-b border-border px-2.5">
            <Search size={11} className="flex-shrink-0 text-muted-foreground/60" />
            <Command.Input
              placeholder="Find an agent…"
              aria-label="Find an agent"
              className="h-8 min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-muted-foreground/50 pointer-coarse:h-12 pointer-coarse:text-base"
            />
          </div>
          <Command.List className="min-h-0 max-h-64 flex-1 overflow-y-auto overscroll-contain p-1 max-md:max-h-none">
            <Command.Empty className="px-2 py-3 text-center text-[11px] text-muted-foreground">
              No agent by that name
            </Command.Empty>
            {workspaces.map((w) => (
              <Command.Item
                key={w.id}
                value={`${w.name} ${w.id}`}
                onSelect={() => {
                  onChange(w.id);
                  onOpenChange(false);
                }}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-[12px] text-foreground/90 pointer-coarse:py-2.5 pointer-coarse:text-[14px]',
                  'data-[selected=true]:bg-muted/70 data-[selected=true]:text-foreground',
                  w.id === workspaceId && 'font-medium text-foreground',
                )}
              >
                <AgentIcon workspace={w} size="xs" />
                <span className="truncate">{w.name}</span>
              </Command.Item>
            ))}
          </Command.List>
        </Command>
    </LauncherPicker>
  );
}


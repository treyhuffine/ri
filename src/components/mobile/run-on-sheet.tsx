'use client';
import { ChoiceRow } from '@/components/system/choice-row';

import { Button } from '@/components/system/button';
/**
 * Where a new execution starts, when it isn't the usual place (spec §3.3,
 * P3.1 on the phone). A plain + starts on the agent's default, the home
 * unless it was changed, with nothing to decide. "New chat on…" in the
 * agent's ⋯ menu opens this: each device that can take the agent's work,
 * the default marked, and Make this the default as its own action. Picking
 * one starts that one execution there and changes nothing else. A device
 * the agent isn't on yet sets it up there first, then starts
 * (docs/homes-model.md).
 */

import { useState } from 'react';
import { Check, Laptop, Loader2 } from 'lucide-react';
import { Sheet, SheetContent, SheetTitle } from '@/components/system/sheet';
import { SetupAgentDialog } from '@/components/agents/setup-agent-dialog';
import { START_RI } from '@/lib/executions/location';
import { useRunOn, useSetDefaultDevice } from '@/hooks/use-workspaces';

export function RunOnSheet({
  workspace,
  open,
  onOpenChange,
  onPick,
}: {
  workspace: { id: string; name: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (deviceId: string) => void;
}) {
  const { data: runOn, isLoading } = useRunOn(open ? workspace.id : null);
  const setDefault = useSetDefaultDevice(workspace.id);
  const [settingUp, setSettingUp] = useState<{ id: string; name: string } | null>(null);
  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="bottom" showCloseButton={false} padding="md" safeArea>
          <div className="mx-auto mb-4 h-1 w-8 rounded-full bg-muted-foreground/30" />
          <SheetTitle className="mb-2">New chat in {workspace.name}, on…</SheetTitle>
          {isLoading || !runOn ? (
            <p className="flex items-center gap-2 py-4 text-[13px] text-muted-foreground">
              <Loader2 size={14} className="animate-spin" /> Checking where it can run…
            </p>
          ) : (
            <ul className="space-y-1">
              {runOn.choices.map((choice) => {
                const isDefault = choice.deviceId === runOn.defaultId;
                const canSetUp = choice.needsSetup && choice.connected;
                return (
                  <li key={choice.deviceId} className="flex items-center gap-2">
                    <ChoiceRow selected={isDefault}
                      type="button"
                      disabled={!choice.ready && !canSetUp}
                      onClick={() => (canSetUp ? setSettingUp({ id: choice.deviceId, name: choice.name }) : onPick(choice.deviceId))}
                      className="flex flex-1 items-start gap-3 text-left"
                    >
                      <Laptop size={16} className="mt-0.5 flex-shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[14px] font-medium text-foreground">
                          {choice.name}
                          {isDefault && (
                            <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">
                              {runOn.defaultReason === 'new_chats' ? 'default for new chats' : 'default'}
                            </span>
                          )}
                        </span>
                        <span className="block text-[12px] text-muted-foreground">
                          {choice.needsSetup
                            ? canSetUp
                              ? `${workspace.name} isn't here yet. Set it up, once.`
                              : `Isn't running Ri right now. Start it there with ${START_RI}.`
                            : !choice.ready
                            ? choice.problem ?? "Can't take this work yet."
                            : !choice.connected
                              ? "Not connected: it'll start when it's back."
                              : choice.isHome
                                ? 'Where Ri runs'
                                : 'Ready'}
                        </span>
                      </span>
                      {isDefault && <Check size={15} className="mt-0.5 text-foreground/70" />}
                    </ChoiceRow>
                    {!isDefault && choice.ready && (
                      <Button
                        type="button"
                        disabled={setDefault.isPending}
                        onClick={() => setDefault.mutate(choice.deviceId)}
                        variant="ghost"
                        size="touch"
                        className="flex-shrink-0"
                      >
                        Make default
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </SheetContent>
      </Sheet>
      {settingUp && (
        <SetupAgentDialog
          workspaceId={workspace.id}
          agentName={workspace.name}
          device={settingUp}
          open={!!settingUp}
          onOpenChange={(next) => !next && setSettingUp(null)}
          onReady={() => {
            const id = settingUp.id;
            setSettingUp(null);
            onPick(id);
          }}
        />
      )}
    </>
  );
}

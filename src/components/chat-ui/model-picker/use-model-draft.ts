'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import type { EffortLevel } from '@/db/types';
import { apiErrorText } from '@/lib/api/client';
import type { ModelOption, ProviderId } from '@/lib/harness/options';
import type { PickerRow } from './picker-sections';

/** A model with the settings it runs at. */
export interface ModelChoice {
  harness: ProviderId;
  model: ModelOption;
  variant: string | null;
  effort: EffortLevel | null;
  serviceTier: string | null;
}

/** Settings picked by hand, as opposed to ones that came along with a model. */
export type PickedSettings = Partial<Pick<ModelChoice, 'effort' | 'serviceTier'>>;

interface Draft { choice: ModelChoice; picked: PickedSettings; listed: boolean }

const sameModel = (a: ModelChoice, b: ModelChoice) => a.harness === b.harness && a.model.id === b.model.id;
const same = (a: ModelChoice, b: ModelChoice) => sameModel(a, b)
  && a.variant === b.variant && a.effort === b.effort && a.serviceTier === b.serviceTier;

/**
 * What the open model menu is set to. Picks collect here and go out once, when
 * the menu closes, however it closes. A pick that needs a new chat waits for
 * Start new chat instead, and leaving drops it.
 */
export function useModelDraft({ saved, settingsFor, newChatReason, showModel, onApply, open, onOpenChange }: {
  /** What the chat or launch runs on now. */
  saved: ModelChoice;
  /** What another model starts with until something else is picked. */
  settingsFor: (harness: ProviderId, model: ModelOption) => Omit<ModelChoice, 'harness' | 'model'>;
  /** Why the open chat can't take this. Null when it can. */
  newChatReason?: (choice: ModelChoice) => string | null;
  /** Adds a model Settings keeps out of the menu to Visible models, before anything runs on it. */
  showModel?: (harness: ProviderId, model: string) => Promise<unknown>;
  onApply: (choice: ModelChoice, picked: PickedSettings) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  // The last pick the chat can take. A pick can close the menu in the same
  // click, before React renders it, so closing reads this and not the state.
  const ready = useRef<Draft | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  // Cleared on the way in, so the pick stays on screen while the menu fades out.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setDraft(null);
  }
  const choice = draft?.choice ?? saved;
  const reason = draft && !same(draft.choice, saved) ? newChatReason?.(draft.choice) ?? null : null;

  /** True when this pick has to ask before anything changes. */
  const hold = (next: Draft): boolean => {
    const asks = !same(next.choice, saved) && Boolean(newChatReason?.(next.choice));
    if (!asks) ready.current = next;
    setDraft(next);
    return asks;
  };
  const apply = async (next: Draft) => {
    if (same(next.choice, saved)) return;
    const { harness, model } = next.choice;
    if (showModel && !next.listed && !sameModel(next.choice, saved)) {
      try { await showModel(harness, model.id); }
      catch (error) {
        toast.error(`Could not switch to ${model.label}`, { description: apiErrorText(error) });
        return;
      }
    }
    onApply(next.choice, next.picked);
  };
  const setOpen = (next: boolean) => {
    const picked = ready.current;
    ready.current = null;
    if (!next && picked) void apply(picked);
    onOpenChange(next);
  };
  const change = (settings: Partial<Omit<ModelChoice, 'harness' | 'model'>>, picked: PickedSettings = {}) =>
    hold({ choice: { ...choice, ...settings }, picked: { ...draft?.picked, ...picked }, listed: draft?.listed ?? true });

  const choiceFor = (row: PickerRow): ModelChoice => row.harness === saved.harness && row.model.id === saved.model.id ? saved
    : { harness: row.harness, model: row.model, ...settingsFor(row.harness, row.model) };

  return {
    choice,
    changed: !same(choice, saved),
    /** Set while the pick shown needs a new chat. */
    reason,
    setOpen,
    startsNewChat: (row: PickerRow) => {
      const next = choiceFor(row);
      return !same(next, saved) && Boolean(newChatReason?.(next));
    },
    onPick: (row: PickerRow) => hold({ choice: choiceFor(row), picked: {}, listed: row.listed }),
    onEffort: (effort: EffortLevel) => change({ effort }, { effort }),
    onSpeed: (serviceTier: string) => { change({ serviceTier }, { serviceTier }); },
    onVariant: (variant: string) => change({ variant }),
    /** Start new chat, with what's on screen. */
    startNewChat: () => {
      ready.current = null;
      if (draft) void apply(draft);
      onOpenChange(false);
    },
    /** Back to the last pick this chat can take. */
    cancelNewChat: () => setDraft(ready.current),
  };
}

export type ModelDraft = ReturnType<typeof useModelDraft>;

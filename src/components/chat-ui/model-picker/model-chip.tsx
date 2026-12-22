'use client';

import { ChevronDown, Zap } from 'lucide-react';
import { dismissOpenSuggestions } from '@/components/chat/editor/suggestion/escape-guard';
import { TOUCH_FIRST_QUERY } from '@/hooks/use-touch-first';
import { serviceTierLabel } from '@/lib/harness/service-tiers';

/** What the button that opens the picker says. */
export function ModelChipLabel({ model, effort, variant, speed }: {
  model: string;
  effort?: string | null;
  /** A chosen variant's name. Its default shows nothing, like an unset effort. */
  variant?: string | null;
  speed?: string | null;
}) {
  return (
    <>
      <span data-model-name className="min-w-0 max-w-40 truncate">{model}</span>
      {effort && <span className="text-muted-foreground/70">{effort}</span>}
      {variant && <span className="text-muted-foreground/70">{variant}</span>}
      {speed && speed !== 'default' && <Zap size={11} className="text-amber-500" aria-label={serviceTierLabel(speed)} />}
      <ChevronDown size={11} className="shrink-0 text-muted-foreground/60" />
    </>
  );
}

/** A keyboard starts in search. A finger doesn't, so the on-screen keyboard stays down until search is tapped. */
export function focusModelPickerOnOpen(event: Event) {
  dismissOpenSuggestions();
  if (!(event.currentTarget instanceof HTMLElement)) return;
  const target = window.matchMedia(TOUCH_FIRST_QUERY).matches
    ? event.currentTarget : event.currentTarget.querySelector<HTMLElement>('[cmdk-input]');
  if (target) { event.preventDefault(); target.focus({ preventScroll: true }); }
}

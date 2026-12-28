'use client';

import { createContext, useContext, type ComponentProps, type MouseEvent } from 'react';
import { HomeLink } from '@/components/home/home-link';
import { openResultsModal, type ResultsTarget } from '@/lib/client/results-modal';

/**
 * Where a link to a handoff opens on this surface: a chat's side panel, or
 * the Results view it's already in. Without one, the Results window.
 */
const ResultOpener = createContext<((target: ResultsTarget) => void) | null>(null);

export const ResultOpenerProvider = ResultOpener.Provider;

/**
 * A link to a saved handoff, or to a list of them. It opens in place (the
 * chat's side panel, else the Results window), and stays a real link: its
 * address opens in a new tab with ⌘ or a middle click, and it's where a page
 * without either goes.
 */
export function ResultLink({ resultId, taskId, onClick, ...props }: ResultsTarget & Omit<ComponentProps<typeof HomeLink>, 'href'>) {
  const opener = useContext(ResultOpener);
  const href = resultId ? `/results/${encodeURIComponent(resultId)}` : taskId ? `/results?taskId=${encodeURIComponent(taskId)}` : '/results';
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = { resultId, taskId };
    if (opener) opener(target);
    else if (!openResultsModal(target)) return;
    event.preventDefault();
  };
  return <HomeLink {...props} href={href} onClick={handleClick} />;
}

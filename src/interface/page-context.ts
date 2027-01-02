import type { HomeContext } from '@/lib/home/context';
import type { SpacePage } from '@/lib/spaces/page';

/** What the Home writes into the page beside the interface (`src/lib/home/document-context.ts`). */
export interface PageContext {
  team: boolean;
  space: SpacePage | null;
  initialHomeContext?: HomeContext;
  /** Why the version this browser chose isn't the one on screen. */
  notice?: string;
  /** What this page alone needs from the Home (`page-data.ts`). */
  data?: unknown;
}

/** The script element that holds it, as JSON. */
export const PAGE_CONTEXT_ID = 'ri-page';
/** Set on `<html>` once the interface has drawn. */
export const STARTED_ATTRIBUTE = 'data-ri-started';
/** Set on `<html>` when a file it needs didn't load, so drawing without it doesn't count as working. */
export const FAILED_ATTRIBUTE = 'data-ri-load-failed';
/** The page's own message for when the interface can't draw. It lives outside React. */
export const START_HELP_ID = 'ri-start-help';

export function readPageContext(): PageContext {
  return JSON.parse(document.getElementById(PAGE_CONTEXT_ID)!.textContent!) as PageContext;
}

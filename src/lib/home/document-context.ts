import { getHome, getTeamConnection } from '@/lib/db/queries';
import type { SpacePage } from '@/lib/spaces/page';
import { initialHomeContextForRequest, type HomeContext } from './context';

/** A team's space as this home knows it: by name once it's connected. */
export function spacePageFor(id: string): SpacePage {
  const connection = getTeamConnection(id);
  return { id, name: connection?.name ?? null, status: connection?.status ?? null };
}

/** What the Home already knows when it answers a page: whose data it shows, and who is looking. */
export interface DocumentContext {
  /** Seeds the browser's cache, so a signed-in page draws without asking again. */
  initialHomeContext: HomeContext | undefined;
  /** On `<html>`, where the page's requests and drafts read whose they are. */
  attributes: {
    'data-ri-authority': 'personal' | 'team' | 'space';
    'data-ri-home': string | undefined;
    'data-ri-viewer': string | undefined;
    'data-ri-space'?: string;
  };
}

/** The same answer for both interfaces: Next's layout, and the page the Home writes for Vite's. */
export async function documentContext(
  headers: Pick<Headers, 'get'>,
  { team, space }: { team: boolean; space: SpacePage | null },
): Promise<DocumentContext> {
  // A connected Team authenticates at its own server. Never seed it with this
  // personal server's context. Other signed-in documents can render immediately.
  const initialHomeContext = space ? undefined : await initialHomeContextForRequest(headers);
  return {
    initialHomeContext,
    attributes: {
      'data-ri-authority': team ? 'team' : space ? 'space' : 'personal',
      'data-ri-home': space?.id ?? initialHomeContext?.home.id ?? getHome()?.id,
      'data-ri-viewer': space ? getTeamConnection(space.id)?.memberId : initialHomeContext?.viewer.id ?? 'local',
      ...(space ? { 'data-ri-space': space.id } : {}),
    },
  };
}

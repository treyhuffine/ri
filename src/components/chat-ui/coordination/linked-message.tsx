'use client';
import { Card } from '@/components/system/card';

import { useChatCapabilities } from '@/components/chat-ui/chat-capabilities';
import { useSearchParams } from '@/lib/navigation';
import { useQuery } from '@tanstack/react-query';
import { trpcClient } from '@/lib/trpc/client';
import { ExecutionEvent } from '@/components/chat-ui/activity/execution-event';

/** A PK lookup keeps exact links usable even far outside the loaded transcript page. */
export function LinkedCoordinationMessage({ sessionId }: { sessionId: string }) {
  const enabled = useChatCapabilities().coordination !== false;
  return enabled ? <AvailableLinkedCoordinationMessage {...{ sessionId }} /> : null;
}
function AvailableLinkedCoordinationMessage({ sessionId }: { sessionId: string }) {
  const params = useSearchParams();
  // The chat on screen is `session` in its own view, or `chat` beside an agent's main chat.
  const onScreen = params.get('session') === sessionId || params.get('chat') === sessionId;
  const eventId = onScreen ? params.get('message') : null;
  const { data, isLoading } = useQuery({ queryKey: ['coordination-linked-message', sessionId, eventId], queryFn: () => trpcClient.coordination.message.query({ sessionId, eventId: eventId! }), enabled: !!eventId });
  if (!eventId) return null;
  return <Card as="section" padding="md" surface="track"  aria-label="Linked message"><p className="mb-3 text-xs font-medium text-muted-foreground">Linked message</p>{isLoading ? <p className="text-xs">Loading message…</p> : data ? <ExecutionEvent event={data} sessionId={sessionId} /> : <p className="text-xs text-muted-foreground">This source message is no longer available.</p>}</Card>;
}

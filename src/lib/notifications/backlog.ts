import type { NotificationChannelRecord } from '@/db/types';
import { pruneNotificationBacklog } from '@/lib/db/queries';
import { yieldToRequests } from '@/lib/utils/yield-to-requests';
import { notificationBacklogSince, NOTIFICATION_MAX_PENDING, NOTIFICATION_CLEANUP_BATCH } from './backlog-policy';

/** Only ids and timestamps cross into JS. Yield between bounded writes when upgrading a Home
 * with thousands of pending alerts, including desktop clients no longer used. */
export async function trimNotificationBacklog(channel: NotificationChannelRecord): Promise<void> {
  const since = notificationBacklogSince(channel);
  while (pruneNotificationBacklog(channel.id, since, channel.enabled ? NOTIFICATION_MAX_PENDING : 0, NOTIFICATION_CLEANUP_BATCH) === NOTIFICATION_CLEANUP_BATCH) {
    await yieldToRequests();
  }
}

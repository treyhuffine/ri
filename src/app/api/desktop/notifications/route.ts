import { isDesktopRequest } from '@/lib/integrations/desktop-oauth';
import { isInstallationOwner } from '@/lib/service/owner-auth';
import { servicePaths } from '@/lib/service/paths';
import { desktopNotificationAction, desktopNotificationStatus } from '@/lib/notifications/desktop-api';

const channelId = () => `desktop:${servicePaths().id}`;
const allowed = (request: Request) => isDesktopRequest(request) && isInstallationOwner(request);
const denied = () => Response.json({ error: 'Use the local owner desktop to manage native notifications.' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
export function GET(request: Request) { return allowed(request) ? desktopNotificationStatus(channelId()) : denied(); }
export async function POST(request: Request) { return allowed(request) ? desktopNotificationAction(request, channelId(), () => allowed(request)) : denied(); }

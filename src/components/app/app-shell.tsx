import type { ReactNode } from 'react';
import { HomeEnvironmentMarker } from '@/components/app/home-environment-marker';
import { HomeReachabilityBanner } from '@/components/app/home-reachability-banner';
import { PairingBootstrap } from '@/components/auth/pairing-bootstrap';
import { ArtifactPreviewProvider } from '@/components/chat-ui/artifacts/artifact-preview-provider';
import { QuickCaptureHost } from '@/components/dashboard/quick-capture-host';
import { DesktopChrome } from '@/components/desktop/desktop-chrome';
import { ServiceConnection } from '@/components/desktop/service-connection';
import { WebAppBootstrap } from '@/components/settings/phone-install';
import { SpaceRoot } from '@/components/spaces/space-root';
import { ConfirmProvider } from '@/components/system/confirm-dialog';
import { Toaster } from '@/components/system/toast';
import { LifecycleGuardProvider } from '@/components/tasks/lifecycle-guard';
import { TeamRoot } from '@/components/team/team-root';
import { TipProvider } from '@/components/ui/tip';
import { ClientAppearance } from '@/lib/client/theme';
import type { HomeContext } from '@/lib/home/context';
import type { SpacePage } from '@/lib/spaces/page';
import { QueryProvider } from '@/providers/query-provider';

/**
 * Everything around a page, in Next's interface (`src/app/layout.tsx`) and in
 * Vite's (`src/interface/interface.tsx`). One tree, so the two can't drift.
 *
 * A team space is the same app with a different shell: no pairing, service
 * controls, capture or personal banners, which all reach personal routes
 * (docs/homes-spec.md §3.2, §9.2). A team's space inside My Ri
 * (`/space/<team>`, P7.1) is the team's own app, its API reached through this
 * home, so nothing personal mounts in it either.
 */
export function AppShell({ team, space, initialHomeContext, children }: {
  team: boolean;
  space: SpacePage | null;
  initialHomeContext?: HomeContext;
  children: ReactNode;
}) {
  return (
    <>
      <ClientAppearance />
      <QueryProvider initialHomeContext={initialHomeContext}>
        {team ? (
          <TipProvider>
            <DesktopChrome />
            <ConfirmProvider>
              <ArtifactPreviewProvider>
                <TeamRoot>{children}</TeamRoot>
              </ArtifactPreviewProvider>
            </ConfirmProvider>
          </TipProvider>
        ) : space ? (
          <TipProvider>
            <DesktopChrome />
            <ConfirmProvider>
              <ArtifactPreviewProvider>
                <SpaceRoot space={space}>{children}</SpaceRoot>
              </ArtifactPreviewProvider>
            </ConfirmProvider>
          </TipProvider>
        ) : (
          <>
            {/* First, so a pairing link's token is stored before anything else asks. */}
            <PairingBootstrap />
            <TipProvider>
              <DesktopChrome />
              <ServiceConnection />
              <QuickCaptureHost />
              <WebAppBootstrap />
              <HomeReachabilityBanner />
              <HomeEnvironmentMarker />
              <ConfirmProvider>
                <ArtifactPreviewProvider>
                  <LifecycleGuardProvider>{children}</LifecycleGuardProvider>
                </ArtifactPreviewProvider>
              </ConfirmProvider>
            </TipProvider>
          </>
        )}
        <Toaster position="bottom-left" richColors closeButton />
      </QueryProvider>
    </>
  );
}

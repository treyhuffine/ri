'use client';

import { useEffect, useState } from 'react';
import { Dialog } from '@/components/system/dialog';
import { SettingsPanel } from './settings-panel';
import { SettingsNav } from './settings-nav';
import {
  useSettingsStore,
  openSettings,
  closeSettings,
  setSettingsSection,
  consumeAutoLand,
} from './settings-store';
import { getSection, DEFAULT_SECTION, type SectionId, sectionFromParam } from './settings-sections';
import { useSetupChecklist, type SetupChecklist } from './use-setup-checklist';

import { GetStartedSection } from './sections/get-started-section';
import { ProfileSection } from './sections/profile-section';
import { GeneralSection } from './sections/general-section';
import { HeartbeatSection } from './sections/heartbeat-section';
import { ModelsSection } from './sections/models-section';
import { VoiceSection } from './sections/voice-section';
import { SearchSection } from './sections/search-section';
import { BrowserSection } from './sections/browser-section';
import { PluginsSection } from './sections/plugins-section';
import { NotificationsSection } from './sections/notifications-section';
import { DevicesSettingsSection } from './sections/devices-section';
import { ExternalAiSection } from './sections/external-ai-section';
import { ConversationsSection } from './sections/conversations-section';
import { TeamsSection } from './sections/teams-section';
import { RemotePreviewSection } from './sections/remote-preview-section';
import { UpdatesSection } from './sections/updates-section';
import { BackupsSection } from './sections/backups-section';
import { ThisComputerSection } from './sections/this-computer-section';
import { ImportsSection } from './sections/imports-section';

function SectionBody({ id, checklist }: { id: SectionId; checklist: SetupChecklist }) {
  // Only the active pane mounts — the Notifications pane in particular fires a
  // batch of fetches on mount, so we never pay for panes the user isn't viewing.
  switch (id) {
    case 'get-started':
      return <GetStartedSection checklist={checklist} />;
    case 'profile':
      return <ProfileSection />;
    case 'general':
      return <GeneralSection />;
    case 'heartbeat':
      return <HeartbeatSection />;
    case 'models':
      return <ModelsSection />;
    case 'voice':
      return <VoiceSection />;
    case 'search':
      return <SearchSection />;
    case 'browser':
      return <BrowserSection />;
    case 'plugins':
      return <PluginsSection />;
    case 'notifications':
      return <NotificationsSection />;
    case 'imports':
      return <ImportsSection />;
    case 'backups':
      return <BackupsSection />;
    case 'updates':
      return <UpdatesSection />;
    case 'this-computer':
      return <ThisComputerSection />;
    case 'devices':
      return <DevicesSettingsSection />;
    case 'external-ai':
      return <ExternalAiSection />;
    case 'conversations':
      return <ConversationsSection />;
    case 'teams':
      return <TeamsSection />;
    case 'remote-preview':
      return <RemotePreviewSection />;
    default:
      return null;
  }
}

/**
 * The one settings surface. Mounted once in the dashboard shell; opened from
 * anywhere via `openSettings(section?)`. Centered dialog with a left side-nav
 * and a single scrollable content pane (the Claude/OpenAI pattern).
 */
export function SettingsModal() {
  const { open, section, autoLand, anchor } = useSettingsStore();
  const def = getSection(section);
  useEffect(() => window.riDesktop?.onOpenSettings?.(() => openSettings('this-computer')), []);

  // Single source for setup state: drives the Get-started tab + count. Only
  // fetches while open.
  const checklist = useSetupChecklist(open);

  // The Get-started tab's visibility is decided ONCE per open (after data loads)
  // and stays sticky until close — so skipping the last item doesn't yank the
  // tab out from under you mid-session. `null` = not yet decided this session.
  const [showGetStarted, setShowGetStarted] = useState<boolean | null>(null);
  if (!open && showGetStarted !== null) setShowGetStarted(null);
  if (open && showGetStarted === null && checklist.ready) setShowGetStarted(checklist.showGetStarted);
  useEffect(() => {
    if (!open || showGetStarted === null || !checklist.ready) return;
    const shouldShow = showGetStarted;
    // Generic open (gear/palette/mobile) → land on Get started while incomplete;
    // an explicit-section open (CTA/deep link) keeps its target.
    if (autoLand) {
      if (shouldShow) setSettingsSection('get-started');
      else consumeAutoLand();
    }
    // Reopened onto a now-hidden Get-started (everything got done/skipped last
    // session) → move off it. Only at decide-time, so it's never mid-session.
    if (!shouldShow && section === 'get-started') {
      setSettingsSection(DEFAULT_SECTION);
    }
  }, [open, showGetStarted, checklist.ready, checklist.showGetStarted, autoLand, section]);

  // Open from a `?settings=<id>` deep link on first mount.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const section = sectionFromParam(params.get('settings'));
    if (section) openSettings(section, { anchor: section === 'plugins' ? params.get('plugin') ?? undefined : undefined });
  }, []);

  // Reflect open state + active section in the URL so the modal is linkable
  // and survives a refresh, without a router round-trip. An app's query never
  // holds `settings` or `plugin` (`active-view.ts`), so a link or reload that
  // opens Settings over an app doesn't hand them to the app.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (open) params.set('settings', section);
    else params.delete('settings');
    if (open && section === 'plugins' && anchor) params.set('plugin', anchor);
    else params.delete('plugin');
    const qs = params.toString();
    const url = window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash;
    window.history.replaceState(window.history.state, '', url);
  }, [open, section, anchor]);

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? openSettings() : closeSettings())}>
      <SettingsPanel
        onOpenAutoFocus={section === 'models' && anchor ? (event) => event.preventDefault() : undefined}
        title={def.title}
        description={def.description}
        bodyClassName={section === 'plugins' ? 'pt-0' : undefined}
        navigation={<SettingsNav
          active={section}
          onSelect={setSettingsSection}
          getStarted={showGetStarted ? { done: checklist.doneCount, total: checklist.total } : null}
        />}
      >
        <SectionBody id={section} checklist={checklist} />
      </SettingsPanel>
    </Dialog>
  );
}

'use client';

import { lazy, Suspense, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/system/button';
import { Switch } from '@/components/ui/switch';
import type { RiDesktop } from '@/lib/client/desktop';
import type { DesktopDeviceSettingsAction } from '@/lib/client/desktop-device-settings';
import { DesktopPreferenceControls } from './desktop-settings';
import { openSettings } from '../settings-store';
import { useThisDevice } from '@/hooks/use-devices';

// Loaded when opened: it plans through the Home, which this section otherwise never calls.
const SetUpAgentsDialog = lazy(() => import('@/components/settings/set-up-agents-dialog').then((m) => ({ default: m.SetUpAgentsDialog })));

/** Talks to this window's local shell, never the Home's HTTP service. */
export function DesktopDeviceSettings({ desktop }: { desktop: RiDesktop }) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [settingUp, setSettingUp] = useState(false);
  const thisDevice = useThisDevice();
  const query = useQuery({ queryKey: ['desktop-device-settings'], queryFn: () => desktop.deviceSettings!({ type: 'status' }), refetchInterval: 5000, retry: false });
  const change = async (action: DesktopDeviceSettingsAction) => {
    setBusy(true); setError('');
    try {
      client.setQueryData(['desktop-device-settings'], await desktop.deviceSettings!(action));
      void client.invalidateQueries({ queryKey: ['devices'] });
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The desktop setting could not be changed. Try again.'); }
    finally { setBusy(false); }
  };
  const state = query.data;
  if (!state) return <div className="space-y-3 text-sm">
    <p role={query.error ? 'alert' : 'status'}>{query.error ? 'Could not read this computer’s desktop settings.' : 'Reading this computer’s desktop settings…'}</p>
    {query.error && <Button
      onClick={() => void query.refetch()}
      variant="secondary"
      size="sm"
    >Retry</Button>}
  </div>;
  const remote = state.role === 'worker' || state.role === 'viewer';
  const blocked = busy || !!query.error;
  const worker = state.worker;
  const update = state.update;
  const workerText = state.role === 'home' ? 'Your agents run on this computer.' : state.role === 'viewer' ? 'Local execution is off.' : worker?.state === 'connected' ? 'Connected. This computer can run agents.' : worker?.state === 'update-required' ? 'Update required before agents can run here.' : worker?.enabled === false ? 'Local execution is stopped.' : worker ? `Local execution: ${worker.state}` : 'Checking local execution…';

  return <div className="space-y-5">
    <div className="space-y-1 text-sm">
      <p className="font-medium">Desktop {state.appVersion}{state.runtimeVersion ? ` · Runtime ${state.runtimeVersion}` : ''}</p>
      <p className="text-xs text-muted-foreground">These settings apply to the computer showing this window.</p>
    </div>
    {(error || query.error) && <p role="alert" className="text-xs text-destructive">{error || 'Desktop settings could not refresh. Try again.'} <Button
      type="button"
      onClick={() => void query.refetch()}
      variant="link"
      size="sm"
    >Refresh status</Button></p>}
    <section aria-label="Agents on this computer" className="ri-desktop-device-settings-frame space-y-3 rounded-lg border border-border p-3">
      <h3 className="text-sm font-medium">Agents on this computer</h3>
      <p role="status" className="text-sm">{workerText}</p>
      {(worker?.error || worker?.reason) && <p className="text-xs text-muted-foreground">{worker.error || worker.reason}</p>}
      <p className="text-xs text-muted-foreground">Local agents use the project folders, tools, and sign-ins on this computer.</p>
      {remote && <Button
        disabled={blocked || !state.serviceAvailable}
        onClick={() => void change({ type: state.role === 'viewer' ? 'enable-worker' : worker?.enabled === false ? 'resume-worker' : 'stop-worker' })}
        variant="secondary"
        size="sm"
      >
        {state.role === 'viewer' ? 'Enable local execution' : worker?.enabled === false ? 'Resume local execution' : 'Stop local execution'}
      </Button>}
      {/* Turning agents on here ends with them set up here (docs/multi-device-spec.md, item 3). */}
      {state.role === 'worker' && worker?.state === 'connected' && thisDevice && <Button
        onClick={() => setSettingUp(true)}
        variant="secondary"
        size="sm"
      >Set up agents</Button>}
      {settingUp && thisDevice && <Suspense fallback={null}><SetUpAgentsDialog device={thisDevice} open={settingUp} onOpenChange={setSettingUp} /></Suspense>}
    </section>
    {state.preferences && <DesktopPreferenceControls status={state.preferences} busy={blocked} save={value => change({ type: 'preferences', value })} />}
    {desktop.platform === 'win32' ? <p className="text-sm text-muted-foreground">This Windows preview runs while Ri is open. Start at login and running after the app closes are not available.</p> : <section aria-label="Background service" className="ri-desktop-device-settings-frame space-y-3 rounded-lg border border-border p-3">
      <div className="flex items-center justify-between gap-3">
        <div><h3 className="text-sm font-medium">Keep Ri running when I log in</h3><p className="text-xs text-muted-foreground">Start this computer’s background service at login, even when the desktop window is closed.</p></div>
        <Switch aria-label="Start this computer’s service at login" checked={state.startsAtLogin} disabled={blocked || !state.serviceAvailable} onCheckedChange={enabled => void change({ type: 'login', enabled })} />
      </div>
    </section>}
    {state.defaultBrowser && <section aria-label="Default browser" className="ri-desktop-device-settings-frame space-y-3 rounded-lg border border-border p-3">
      <h3 className="text-sm font-medium">Default browser</h3>
      <p role="status" className="text-sm">{state.defaultBrowser === 'yes' ? 'Links you click in other apps open in Ri.' : 'Links you click in other apps open in another browser.'}</p>
      {state.defaultBrowser === 'yes' ? <p className="text-xs text-muted-foreground">To change it, choose another browser in your system settings.</p> : <>
        <p className="text-xs text-muted-foreground">Ri can open them in your own Browser here, signed in to the same sites. {desktop.platform === 'darwin' ? 'Your Mac asks you to confirm.' : desktop.platform === 'win32' ? 'You choose Ri in Windows settings.' : ''}</p>
        <Button
          disabled={blocked}
          onClick={() => void change({ type: 'default-browser' })}
          variant="secondary"
          size="sm"
        >{desktop.platform === 'win32' ? 'Open Windows settings' : 'Make Ri the default'}</Button>
      </>}
    </section>}
    <section aria-label="Updates on this computer" className="ri-desktop-device-settings-frame space-y-3 rounded-lg border border-border p-3">
      <h3 className="text-sm font-medium">Updates on this computer</h3>
      {desktop.platform === 'win32' ? <p className="text-xs text-muted-foreground">Close Ri before installing a newer Windows installer. Your tasks, notes and chats stay on this computer. Automatic updates are not available in this preview.</p> : !update?.configured ? <div className="space-y-2 text-xs text-muted-foreground"><p>This build updates manually. The desktop app and background runtime update separately.</p><p>Update the runtime from a Ri checkout with <code>ri update --from &lt;checkout&gt;</code>. Rebuild and install Ri.app to update the desktop app. Your saved connection and local agent setup are kept.</p></div> : <>
        <p role="status" className="text-xs text-muted-foreground">{update.error || update.reason || `Update ${update.phase}`}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={blocked}
            onClick={() => void change({ type: 'update-check' })}
            variant="secondary"
            size="sm"
          >Check for updates</Button>
          {update.phase === 'available' && <Button
            disabled={blocked}
            onClick={() => void change({ type: 'update-download' })}
            variant="primary"
            size="md"
          >Download update</Button>}
          {['ready', 'waiting'].includes(update.phase) && <Button
            disabled={blocked}
            onClick={() => void change({ type: 'update-apply' })}
            variant="primary"
            size="md"
          >Update when idle</Button>}
          {!['idle', 'committed'].includes(update.phase) && <Button
            disabled={blocked}
            onClick={() => void change({ type: 'update-later' })}
            variant="ghost"
            size="sm"
          >Later</Button>}
        </div>
      </>}
    </section>
    <section aria-label="This computer’s connection" className="ri-desktop-device-settings-frame space-y-3 rounded-lg border border-border p-3">
      <h3 className="text-sm font-medium">Connection</h3>
      <p className="text-xs text-muted-foreground">{remote ? `Connected to ${state.home?.name ?? 'your Ri'}${state.home?.hostName ? ` on ${state.home.hostName}` : ''}. Your data stays there.` : 'Your Ri lives on this computer.'}</p>
      <div className="flex flex-wrap gap-2">
        {remote && <Button
          disabled={blocked}
          onClick={() => void change({ type: 'connection' })}
          variant="secondary"
          size="sm"
        >Change connection</Button>}
        <Button
          onClick={() => openSettings('notifications')}
          variant="secondary"
          size="sm"
        >Notification settings</Button>
        <Button
          disabled={blocked}
          onClick={() => void change({ type: 'recovery' })}
          variant="ghost"
          size="sm"
        >Installation and recovery</Button>
      </div>
    </section>
  </div>;
}

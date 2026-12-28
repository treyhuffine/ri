'use client';
import { OverlaySurface } from '@/components/system/overlay';
import { api } from '@/lib/api/client';
import { reportNetworkFailure } from '@/lib/api/connectivity';
import { getApiCompatibilityIssue, reportApiCompatibility, subscribeApiCompatibility } from '@/lib/client/api-compatibility';
import { documentSaves } from '@/lib/client/document-saves';
import { reloadVersion } from '@/lib/client/version-reload';
import { countUnsavedMutations } from '@/lib/query/mutation-meta';
import { API_PROTOCOL, apiCompatibilityIssue } from '@/lib/releases/api-contract';
import { trpcClient } from '@/lib/trpc/client';
import { rpcOptions } from '@/lib/trpc/request-options';
import { CancelledError, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { SERVICE_STATUS_KEY, serviceStatusQuery, useRunningWork, useServiceStatus, useUpdateChange, whileGettingReady } from '@/hooks/use-service-status';
import { CircleAlert, CircleArrowUp, CircleCheck, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/system/button';
import { openSettings, useSettingsStore } from '@/components/settings/settings-store';
import { askedUpdateNotice, endsWorkText, readyUpdateNotice } from '@/lib/service/update-presentation';

/** At most this often, a window says a person is using it (docs/always-on-spec.md 7.2). */
const USE_EVERY_MS = 30_000;

/** Browser, phone and remote Electron all serve the Home's UI. Installation
 * identity comes from that Home, independently of the local shell/worker. */
export function ServiceConnection() {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState('');
  /** A new version is serving. A tab being looked at offers a refresh instead of
   * reloading under whoever is reading it (section 4.3). */
  const [refresh, setRefresh] = useState<'' | 'updated' | 'required'>('');
  const [reloading, setReloading] = useState(false);
  /** The release this window's answer was for. After Update now the card stays to
   * say what happens next, until it's hidden. A failure shows even then. */
  const [asked, setAsked] = useState<{ release: string; hidden?: boolean } | null>(null);
  const { data: status } = useServiceStatus(asked ? whileGettingReady : false);
  const { answer } = useUpdateChange();
  /** Update now was pressed with work running, which it would end. */
  const [confirming, setConfirming] = useState(false);
  const settings = useSettingsStore();
  const update = status && 'update' in status ? status.update : undefined;
  const readyUpdate = status ? readyUpdateNotice({ canUseUpdates: status.canUseUpdates, update }) : null;
  const running = useRunningWork(update?.reason, !!readyUpdate);
  // What it asked about finished by itself. The next chat to start mustn't bring the question back.
  if (confirming && !(readyUpdate && running.work.length)) setConfirming(false);
  useEffect(() => {
    let disposed = false;
    let checking = false;
    let knownBuild: string | undefined;
    let updated = false;
    const showIssue = () => {
      const issue = getApiCompatibilityIssue();
      if (!issue || disposed) return false;
      setMessage(issue.message);
      setRefresh(issue.update === 'client' ? 'required' : '');
      return true;
    };
    /** A tab in the background saves its drafts and reloads by itself. If it
     * can't yet, the next check tries again. */
    const reloadIfHidden = async () => {
      if (!updated || disposed || document.visibilityState !== 'hidden') return;
      try { await reloadVersion(() => countUnsavedMutations(queryClient), false, () => { if (!disposed) window.location.reload(); }); }
      catch { /* Active input or a save in flight. Tried again at the next check. */ }
    };
    const check = async () => {
      if (checking || disposed) return;
      checking = true;
      try {
        const version = await api.get<{ release: { build: string }; apiProtocols: number[] }>('/version', { timeoutMs: 3000 });
        const mismatch = apiCompatibilityIssue(String(API_PROTOCOL), version.apiProtocols);
        reportApiCompatibility(mismatch);
        if (showIssue()) return;
        // Unlike /service, this works for source and unmanaged Homes too.
        const build = version.release.build;
        if (knownBuild === undefined) knownBuild = build;
        if (knownBuild !== build) {
          updated = true;
          setMessage('Ri was updated.');
          setRefresh('updated');
          // The new server answers for the rail and Settings, not the old one's last word.
          void queryClient.invalidateQueries({ queryKey: SERVICE_STATUS_KEY });
          await reloadIfHidden();
          return;
        }
        // One poll per window: the rail's update row and Settings read this answer.
        const status = await queryClient.fetchQuery({ ...serviceStatusQuery(false), staleTime: 0 });
        setMessage(''); setRefresh('');
        if ('update' in status && status.update?.phase === 'draining') await documentSaves.flushAll();
      } catch (error) {
        // Someone answered the update meanwhile, which asks again by itself.
        if (error instanceof CancelledError) return;
        // Connection loss has one shared, delayed notice. A slow version or
        // service request alone must not interrupt an otherwise usable app.
        if (!showIssue() && !disposed) void reportNetworkFailure();
      } finally { checking = false; }
    };
    const timer = setInterval(() => void check(), 5000);
    const unsubscribe = subscribeApiCompatibility(() => { showIssue(); });
    void check();
    const onVisibility = () => void reloadIfHidden();
    // Typing and clicking are what keep an update away. Polling never does.
    let lastUse = 0;
    const onUse = () => {
      const now = Date.now();
      if (now - lastUse < USE_EVERY_MS) return;
      lastUse = now;
      void trpcClient.service.touchPost.mutate({}, rpcOptions({ timeoutMs: 3000 })).catch(() => {});
    };
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pointerdown', onUse, { capture: true, passive: true });
    window.addEventListener('keydown', onUse, { capture: true, passive: true });
    return () => {
      disposed = true; clearInterval(timer); unsubscribe();
      window.removeEventListener('online', check);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pointerdown', onUse, { capture: true });
      window.removeEventListener('keydown', onUse, { capture: true });
    };
  }, [queryClient]);
  const reload = async () => {
    setReloading(true);
    try { await reloadVersion(() => countUnsavedMutations(queryClient), true); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Keep this view open until your drafts can be saved.'); setReloading(false); }
  };
  const respond = async (action: 'apply' | 'apply-now' | 'when-idle') => {
    setConfirming(false);
    setAsked({ release: update!.release!.runtime.id, hidden: action === 'when-idle' });
    // Refused: the card is back to asking, with the reason in a toast.
    if (!await answer({ action })) setAsked(null);
  };
  const viewUpdate = () => openSettings('updates');
  const whatsNew = <Button variant="link" className="align-baseline" onClick={viewUpdate}>{update?.release?.notes?.trim() ? 'What’s new' : 'View update'}</Button>;
  const viewing = settings.open && settings.section === 'updates';
  if (refresh === 'updated' && viewing) return null;
  if (message) {
    return <UpdateNotice title={refresh === 'updated' ? 'Ri was updated' : refresh === 'required' ? 'Refresh Ri' : 'Ri update'} icon={refresh === 'updated' ? CircleCheck : CircleArrowUp} actions={<>
      {refresh && <Button size="sm" variant="primary" disabled={reloading} onClick={() => void reload()}>{reloading ? 'Saving drafts…' : 'Refresh'}</Button>}
    </>}>
      <p>{message === 'Ri was updated.' ? 'Refresh to use the latest version. Your drafts will be saved before reloading.' : message}{refresh === 'updated' && <> {whatsNew}</>}</p>
    </UpdateNotice>;
  }
  if (!status) return null;
  const underWay = update?.phase === 'draining' ? 'Preparing an update. Saving your changes.' : status.phase === 'updating' ? 'Updating Ri. Your drafts are retained on this device.' : '';
  if (underWay) return <UpdateNotice title="Ri update"><p>{underWay}</p></UpdateNotice>;
  if (!update || viewing) return null;
  const next = asked && asked.release === update.release?.runtime.id ? askedUpdateNotice(update) : null;
  if (next && (next.failed || !asked?.hidden)) {
    return <UpdateNotice title={next.title} icon={next.failed ? CircleAlert : CircleArrowUp} actions={<>
      {next.endsWork && <EndAndUpdate onClick={() => void answer({ action: 'apply-now' })} />}
      <Button key="hide" size="sm" variant="secondary" className="min-w-24" onClick={() => setAsked(next.failed ? null : { ...asked!, hidden: true })}>Hide</Button>
    </>}>
      <p>{next.detail} {whatsNew}</p>
    </UpdateNotice>;
  }
  if (!readyUpdate) return null;
  if (confirming) return <UpdateNotice title="End running work and update?" actions={<>
    <EndAndUpdate onClick={() => void respond('apply-now')} />
    <Button key="hide" size="sm" variant="secondary" className="min-w-24" onClick={() => setConfirming(false)}>Cancel</Button>
  </>}>
    <p>{endsWorkText(running)}</p>
  </UpdateNotice>;
  return <UpdateNotice title={`Ri ${readyUpdate.label} is ready to update`} actions={<>
    <Button size="sm" variant="secondary" onClick={() => void respond('when-idle')}>Update when idle</Button>
    <Button size="sm" variant="primary" onClick={() => { if (running.work.length) setConfirming(true); else void respond('apply'); }}>Update now</Button>
  </>}>
    <p>Ri will install it by itself when things are quiet. Running chats finish first. {whatsNew}</p>
    {readyUpdate.notes.trim() && <p className="mt-3 line-clamp-3 whitespace-pre-line border-t border-border/60 pt-3 text-foreground/80">{readyUpdate.notes}</p>}
  </UpdateNotice>;
}

/** Kept to the left, with a wide button at the right where Update now was, so
 * pressing there again and again never ends a chat. */
function EndAndUpdate({ onClick }: { onClick: () => void }) {
  return <Button size="sm" variant="ghost" tone="danger" className="-ml-2.5 mr-auto" onClick={onClick}>End them and update</Button>;
}

function UpdateNotice({ title, children, actions, icon: Icon = CircleArrowUp }: { title: string; children: ReactNode; actions?: ReactNode; icon?: LucideIcon }) {
  return <OverlaySurface as="section" kind="toast" padding="xl" role="status" data-corner-card aria-label={title} className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] right-4 z-[100] w-[calc(100vw-2rem)] max-w-sm">
    <div className="flex items-start gap-3">
      <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted"><Icon size={19} aria-hidden /></div>
      <div className="min-w-0 flex-1"><p className="font-semibold leading-snug">{title}</p><div className="mt-2 text-xs leading-relaxed text-muted-foreground">{children}</div></div>
    </div>
    {actions && <div className="mt-4 flex flex-wrap justify-end gap-2">{actions}</div>}
  </OverlaySurface>;
}

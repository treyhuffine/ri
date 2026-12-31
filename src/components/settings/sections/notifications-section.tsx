'use client';
import { MenuAction } from '@/components/system/menu-action';

import { Callout } from '@/components/system/callout';
import { Card } from '@/components/system/card';
import { ChoiceRow } from '@/components/system/choice-row';
import { StatusBadge } from '@/components/system/status-badge';

import { Checkbox } from '@/components/ui/checkbox';
import { SelectField } from '@/components/system/select-field';
import { Field } from '@/components/system/field';

import { IconButton } from '@/components/system/icon-button';
import { trpcClient } from '@/lib/trpc/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { rpcQuery } from '@/lib/trpc/request-options';
/**
 * Notifications settings (docs/integrations-email-and-notifier-spec.md §2.6/§2.11).
 *
 * Organized as a guided flow rather than a wall of cards:
 *   1. Status     — one line telling you whether you're set up + what to fix.
 *   2. Add        — the two ways to start (browser push, Telegram), up top.
 *   3. Channels   — compact list of where alerts go (test / enable / remove).
 *   4. Routing    — an events × channels matrix to review/edit what fires where.
 *   5. Advanced   — scheduled digests + deep-link base URL, collapsed by default.
 *
 * A `web_push` channel is "all this user's browsers" (one per user, auto-created on
 * first subscribe); per-browser subscription is separate state shown on its row.
 * Telegram channels are one per chat. The remote/tunnel URL is edited in Devices;
 * here it is shown read-only with a jump to that section.
 */
import { IntegrationLogo } from '@/components/integrations/integration-logo';
import { SettingsSkeleton } from '@/components/settings/settings-skeleton';
import { setSettingsSection } from '@/components/settings/settings-store';
import { StatusBadge as Badge } from '@/components/system/status-badge';
import { Button } from '@/components/system/button';

import { Select, SelectContent, SelectItem, SelectValue } from '@/components/system/select';
import type { NotificationChannelRecord } from '@/db/types';
import { desktopNeedsSignedBuild, isDesktopNotificationChannel, type DesktopNotificationAction } from '@/lib/notifications/desktop-contract';
import { EVENT_CATALOG } from '@/lib/notifications/events';
import { removeDesktopWebPushSubscription } from '@/lib/notifications/web-push-client';
import { cn } from '@/lib/utils';
import {
	AlertCircle,
	Bell,
	Calendar,
	CheckCircle2,
	ChevronDown,
	Globe,
	Info, Link2,
	Loader2,
	Monitor,
	Plus,
	Send,
	ShieldCheck,
	Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { BrowserNotifications } from './browser-notifications';
import { DesktopNotifications } from './desktop-notifications';
import { NotificationHistory } from './notification-history';
import { Tip } from '@/components/ui/tip';

interface Connection {
  id: string;
  providerId: string;
  accountId: string;
  email?: string | null;
  label?: string | null;
}
interface Digest {
  id: string;
  name: string;
  enabled: boolean;
  deliverResultTo: string[];
}

const MATRIX = EVENT_CATALOG.filter((e) => e.routing === 'matrix');

/** Prefer the API error body's reason ("API 400 …" hides it) so failures are actually readable. */
function errMsg(e: unknown): string {
  const body = (e as { body?: { error?: string } }).body;
  if (body?.error) return body.error;
  return e instanceof Error ? e.message : String(e);
}

export function NotificationsSection() {
  const [channels, setChannels] = useState<NotificationChannelRecord[]>([]);
  const [telegramConns, setTelegramConns] = useState<Connection[]>([]);
  const [digests, setDigests] = useState<Digest[]>([]);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [desktopViewer, setDesktopViewer] = useState(false);
  const queryClient = useQueryClient();
  const desktopQuery = useQuery({
    queryKey: ['desktop-notifications'],
    queryFn: () => window.riDesktop?.notificationStatus?.() ?? window.riDesktop?.notifications?.('status') ?? null,
    enabled: desktopViewer,
    staleTime: 0,
    refetchInterval: 5000,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const desktopStatus = desktopQuery.data ?? null;
  const refreshDesktopStatus = desktopQuery.refetch;

  useEffect(() => {
    if (!desktopViewer) return;
    const check = () => { void refreshDesktopStatus(); };
    // The local settings view preserves the Home renderer. Recheck as soon
    // as focus returns so an enable/disable is visible without waiting on a poll.
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, [desktopViewer, refreshDesktopStatus]);

  const desktopAction = async (action: DesktopNotificationAction) => {
    await queryClient.cancelQueries({ queryKey: ['desktop-notifications'] });
    const status = await window.riDesktop!.notifications!(action);
    queryClient.setQueryData(['desktop-notifications'], status);
    return status;
  };

  // Telegram add flow
  const [addTgOpen, setAddTgOpen] = useState(false);
  const telegramButton = useRef<HTMLButtonElement>(null);
  const [newConnId, setNewConnId] = useState('');
  const [newChatId, setNewChatId] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [discoveredChats, setDiscoveredChats] = useState<{ chatId: string; name: string }[]>([]);
  const [botUsername, setBotUsername] = useState<string | null>(null);
  const [linkToken, setLinkToken] = useState('');
  const [linking, setLinking] = useState(false);
  const [showManual, setShowManual] = useState(false);

  const [testResults, setTestResults] = useState<Record<string, { status: string; error?: string }>>({});
  const [testing, setTesting] = useState<string | null>(null);

  const [baseUrls, setBaseUrls] = useState<{ tunnel: string | null; lan: string | null; local: string }>({
    tunnel: null,
    lan: null,
    local: '',
  });

  const refresh = useCallback(async () => {
    const [ch, cn, dg, bu] = await Promise.all([
      trpcClient.notifications.channelsGet.query({}),
      trpcClient.integrations.connectionsGet.query({}),
      trpcClient.notifications.digestsGet.query({}),
      trpcClient.settings.baseUrlGet.query({}),
    ]);
    setChannels(ch.channels);
    setTelegramConns(cn.connections.filter((c) => c.providerId === 'telegram'));
    setDigests(dg.digests);
    setBaseUrls(bu);
    setHistoryRefresh(value => value + 1);
  }, []);

  useEffect(() => {
    setDesktopViewer(!!window.riDesktop);
    refresh()
      .catch((e) => setError(errMsg(e)))
      .finally(() => setIsLoading(false));
  }, [refresh]);

  const run = useCallback(
    async (fn: () => Promise<void>) => {
      setBusy(true);
      setError(null);
      try {
        await fn();
        await refresh();
      } catch (e) {
        setError(errMsg(e));
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  // --- Channels ------------------------------------------------------------

  const toggleEvent = (channel: NotificationChannelRecord, type: string) =>
    run(async () => {
      const current = channel.events ?? [];
      const events = current.includes(type) ? current.filter((e) => e !== type) : [...current, type];
      await trpcClient.notifications.channelsPatch.mutate({params: {id: channel.id}, body: { events }});
    });

  const toggleEnabled = (channel: NotificationChannelRecord) =>
    run(async () => {
      if (isDesktopNotificationChannel(channel) && window.riDesktop?.notifications && channel.id === desktopStatus?.channelId) {
        if (!channel.enabled) await removeDesktopWebPushSubscription();
        await desktopAction(channel.enabled ? 'disable' : 'enable');
      } else await trpcClient.notifications.channelsPatch.mutate({params: {id: channel.id}, body: { enabled: !channel.enabled }});
    });

  const removeChannel = (id: string) => run(() => trpcClient.notifications.channelsDelete.mutate({params: {id: id}}).then(() => {}));

  const renameChannel = (id: string, label: string) =>
    run(() => trpcClient.notifications.channelsPatch.mutate({params: {id: id}, body: { label }}).then(() => {}));

  const sendTest = async (id: string) => {
    setTesting(id);
    setError(null);
    try {
      if (id === desktopStatus?.channelId && window.riDesktop?.notifications) {
        const status = await desktopAction('test');
        setTestResults(p => ({ ...p, [id]: status.error ? { status: 'error', error: status.error } : { status: 'queued' } }));
        return;
      }
      const r = await trpcClient.notifications.channelsTestPost.mutate({params: {id: id}, body: {}});
      setTestResults((p) => ({ ...p, [id]: r }));
    } catch (e) {
      setTestResults((p) => ({ ...p, [id]: { status: 'error', error: errMsg(e) } }));
    } finally {
      setTesting(null);
      setHistoryRefresh(value => value + 1);
    }
  };

  // --- Telegram add --------------------------------------------------------

  const addTelegram = () =>
    run(async () => {
      await trpcClient.notifications.channelsPost.mutate({body: {
        kind: 'integration',
        providerId: 'telegram',
        connectionId: newConnId,
        ...(newLabel.trim() ? { label: newLabel.trim() } : {}),
        config: { chatId: newChatId.trim() },
      }});
      setNewConnId('');
      setNewChatId('');
      setNewLabel('');
      setDiscoveredChats([]);
      setAddTgOpen(false);
    });

  const discoverChats = () =>
    run(async () => {
      if (!newConnId) return;
      const r = await trpcClient.notifications.telegramChatsGet.query({query: rpcQuery({"connectionId": newConnId})});
      setDiscoveredChats(r.chats);
      if (r.chats.length === 1) {
        setNewChatId(r.chats[0]!.chatId);
        if (!newLabel.trim()) setNewLabel(r.chats[0]!.name);
      }
    });

  // When a bot connection is selected, fetch its username + mint a one-time link token so the
  // tap-to-link anchor is ready for a real-gesture click (avoids popup blocking).
  useEffect(() => {
    setBotUsername(null);
    if (!newConnId) return;
    setLinkToken(crypto.randomUUID().replace(/-/g, '').slice(0, 24));
    let cancelled = false;
    trpcClient.notifications.telegramBotGet.query({query: rpcQuery({"connectionId": newConnId})})
      .then((r) => {
        if (!cancelled) setBotUsername(r.username ?? null);
      })
      .catch(() => {
        if (!cancelled) setBotUsername(null);
      });
    return () => {
      cancelled = true;
    };
  }, [newConnId]);

  // After the user taps the t.me link + presses Start, poll the claim endpoint until the bot
  // receives the `/start <token>` and the channel auto-links.
  const startLinking = useCallback(() => {
    if (!newConnId || !linkToken || linking) return;
    setLinking(true);
    setError(null);
    void (async () => {
      try {
        for (let i = 0; i < 25; i += 1) {
          await new Promise((r) => setTimeout(r, 2000));
          try {
            const res = await trpcClient.notifications.telegramClaimPost.mutate({body: { connectionId: newConnId, token: linkToken }});
            if ('channel' in res && res.channel) {
              await refresh();
              setNewConnId('');
              setAddTgOpen(false);
              return;
            }
          } catch {
            // Transient (e.g. a Telegram getUpdates conflict) — keep polling, don't abort the flow.
          }
        }
        setError('Timed out waiting for Telegram. Tap “Start” in the chat, then try again.');
      } finally {
        setLinking(false);
      }
    })();
  }, [newConnId, linkToken, linking, refresh]);

  // --- Advanced: digests ---------------------------------------------------

  const setDigestChannels = (digestId: string, channelId: string, on: boolean) =>
    run(async () => {
      const digest = digests.find((d) => d.id === digestId);
      if (!digest) return;
      const deliverResultTo = on
        ? [...digest.deliverResultTo, channelId]
        : digest.deliverResultTo.filter((c) => c !== channelId);
      await trpcClient.notifications.digestsPatch.mutate({params: {id: digestId}, body: { deliverResultTo }});
    });

  // --- Display helpers -----------------------------------------------------

  const channelType = (c: NotificationChannelRecord): string => {
    if (isDesktopNotificationChannel(c)) return 'Desktop';
    if (c.kind === 'web_push') return 'Web push';
    if (c.kind === 'integration' && c.providerId) return c.providerId.charAt(0).toUpperCase() + c.providerId.slice(1);
    return c.kind;
  };
  const channelDetail = (c: NotificationChannelRecord): string | null => {
    if (c.label) return c.label;
    if (c.kind === 'integration' && c.providerId === 'telegram') {
      return String((c.config as { chatId?: unknown }).chatId ?? '') || null;
    }
    return null;
  };
  const channelLabel = (c: NotificationChannelRecord): string => {
    const detail = channelDetail(c);
    return detail ? `${channelType(c)} · ${detail}` : channelType(c);
  };
  const channelShort = (c: NotificationChannelRecord): string => channelDetail(c) ?? channelType(c);
  // Real brand logo for integration channels (Telegram, …); a Globe tile for web push.
  const channelVisual = (c: NotificationChannelRecord, size = 36) => {
    if (c.kind === 'integration' && c.providerId) {
      return <IntegrationLogo providerId={c.providerId} name={channelType(c)} size={size} />;
    }
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center rounded-xl bg-muted/50 text-muted-foreground ring-1 ring-inset ring-border/50"
        style={{ width: size, height: size }}
      >
        {isDesktopNotificationChannel(c) ? <Monitor size={Math.round(size * 0.5)} /> : <Globe size={Math.round(size * 0.5)} />}
      </span>
    );
  };

  // --- Derived status ------------------------------------------------------

  const enabledChannels = channels.filter((c) => c.enabled);
  const routedEventCount = MATRIX.filter((e) =>
    channels.some((c) => c.enabled && (c.events ?? []).includes(e.type)),
  ).length;
  const hasExternalChannel = channels.some((c) => c.kind === 'integration');
  const externalLinksUnreachable = hasExternalChannel && !baseUrls.tunnel;

  if (isLoading) {
    return <SettingsSkeleton rows={4} />;
  }

  return (
    <div className="space-y-6">
      {busy && (
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <Loader2 size={12} className="animate-spin" /> Saving…
        </div>
      )}

      {error && (
        <Callout padding="lg" tone={"error"} className="flex items-start gap-3">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <div className="space-y-1">
            <h5 className="font-semibold">Action Failed</h5>
            <p className="opacity-90">{error}</p>
          </div>
        </Callout>
      )}

      {desktopViewer && (
        <DesktopNotifications
          status={desktopStatus}
          checking={desktopQuery.isPending && desktopQuery.isFetching}
          error={desktopQuery.error ? errMsg(desktopQuery.error) : null}
          busy={busy}
          localControls={!!window.riDesktop?.notifications}
          canOpenSettings={!!window.riDesktop?.connection}
          needsSignedBuild={desktopNeedsSignedBuild(window.riDesktop?.platform, desktopStatus)}
          telegramReady={channels.some((c) => c.enabled && c.kind === 'integration' && c.providerId === 'telegram')}
          canOpenSystemSettings={!!window.riDesktop?.openNotificationSettings}
          onOpenSystemSettings={() => void run(async () => { await window.riDesktop!.openNotificationSettings!(); })}
          onUseTelegram={() => {
            setAddTgOpen(true);
            telegramButton.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
            telegramButton.current?.focus({ preventScroll: true });
          }}
          onToggle={() => void run(async () => {
            if (!desktopStatus?.enabled) await removeDesktopWebPushSubscription();
            await desktopAction(desktopStatus?.enabled ? 'disable' : 'enable');
          })}
          onOpenSettings={() => void run(async () => {
            // Older shells can still open device settings. New shells focus
            // the notification controls without granting the Home consent.
            await window.riDesktop!.connection!(window.riDesktop?.notificationStatus ? 'notifications' : 'settings');
            await desktopQuery.refetch();
          })}
          onCheck={() => void desktopQuery.refetch()}
        />
      )}

      {/* 1. Shared channel status, not this computer's permission */}
      {channels.length === 0 ? (
        <Card padding="lg" className="flex items-start gap-3">
          <div className="rounded-lg bg-muted/70 p-2 text-muted-foreground">
            <Bell size={16} />
          </div>
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold text-foreground">No notifications set up yet</h3>
            <p className="text-[12px] text-muted-foreground">
              Add a channel below to start getting alerts when an agent needs you or finishes a run.
            </p>
          </div>
        </Card>
      ) : (
        <div className="space-y-2">
          <Callout padding="md" tone={(enabledChannels.length > 0 ? "success" : "warning")}
            className="flex items-center gap-2.5"
          >
            <CheckCircle2 size={16} className="shrink-0" />
            <span className="font-medium">
              {enabledChannels.length > 0 ? (
                <>
                  {enabledChannels.length} {enabledChannels.length === 1 ? 'channel enabled' : 'channels enabled'} · routing{' '}
                  {routedEventCount} of {MATRIX.length} event types
                </>
              ) : (
                <>All channels are turned off. You won&apos;t receive anything until you enable one.</>
              )}
            </span>
          </Callout>
          {externalLinksUnreachable && (
            <ChoiceRow
              type="button"
              onClick={() => setSettingsSection('devices')}
              className="flex w-full items-start gap-2 text-left"
            >
              <Info size={13} className="mt-0.5 shrink-0" />
              <span>
                Telegram links use your LAN address and won&apos;t open off your network.{' '}
                <span className="font-semibold underline">Set a public URL in Devices.</span>
              </span>
            </ChoiceRow>
          )}
        </div>
      )}

      {/* 2. Add a channel */}
      <div className="space-y-3">
        <h2 className="text-[10px] font-semibold text-muted-foreground">Add a channel</h2>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {/* Web push */}
          {desktopViewer ? (
            <div className="ri-notifications-section-frame rounded-xl border border-border p-3">
              <div className="text-xs font-semibold">Phone notifications</div>
              <p className="mt-1 text-[11px] text-muted-foreground">Open Ri on your phone to enable browser push there.</p>
            </div>
          ) : (
            <BrowserNotifications channel={channels.find(channel => channel.kind === 'web_push') ?? null} onChanged={refresh} />
          )}

          {/* Telegram */}
          <ChoiceRow
            ref={telegramButton}
            type="button"
            onClick={() => setAddTgOpen((v) => !v)}
            aria-expanded={addTgOpen}
            className="flex items-center gap-2.5 text-left"
          >
            <IntegrationLogo providerId="telegram" name="Telegram" size={36} />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-foreground">Connect Telegram</div>
              <div className="text-[11px] text-muted-foreground">Alerts in a Telegram chat</div>
            </div>
            <ChevronDown size={14} className={cn('text-muted-foreground transition-transform', addTgOpen && 'rotate-180')} />
          </ChoiceRow>
        </div>

        {/* Telegram add panel */}
        {addTgOpen && (
          <Card padding="lg" >
            {telegramConns.length === 0 ? (
              <div className="space-y-3">
                <p className="text-xs leading-normal text-muted-foreground">
                  First connect a Telegram bot in Apps, then come back here to pick a chat.
                </p>
                <Button
                  onClick={() => setSettingsSection('plugins')}
                  variant="secondary"
                  size="sm"
                  className="w-full justify-center"
                >
                  Go to Apps
                </Button>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <Select value={newConnId} onValueChange={setNewConnId}>
                    <SelectField className="w-full" aria-label={'Label'}>
                      <SelectValue placeholder="Select a connected bot..." />
                    </SelectField>
                    <SelectContent>
                      {telegramConns.map((c) => (
                        <SelectItem key={c.id} value={c.id} className="">
                          {c.label ?? c.accountId}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Primary: tap-to-link */}
                {newConnId && (
                  <div className="space-y-2">
                    {botUsername ? (
                      <>
                        <Button asChild variant="primary" size="md"><a href={`https://t.me/${botUsername}?start=${linkToken}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={startLinking}>
                          {linking ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                          {linking ? 'Waiting for Telegram…' : 'Link with Telegram'}
                        </a></Button>
                        <p className="text-[10px] leading-normal text-muted-foreground">
                          Opens a chat with <span className="font-medium">@{botUsername}</span>. Tap{' '}
                          <span className="font-medium">Start</span> and this channel links itself. No chat id needed.
                        </p>
                      </>
                    ) : (
                      <p className="text-[10px] text-muted-foreground">Loading bot…</p>
                    )}
                  </div>
                )}

                {/* Fallback: manual */}
                {newConnId && (
                  <>
                    <Button
                      type="button"
                      onClick={() => setShowManual((v) => !v)}
                      variant="ghost"
                      size="sm"
                    >
                      {showManual ? '− Hide manual entry' : '+ Enter a chat id manually'}
                    </Button>

                    {showManual && (
                      <div className="space-y-4 border-t border-border/40 pt-4">
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <label className="text-[10px] font-semibold text-muted-foreground">
                              Chat ID
                            </label>
                            <Button
                              type="button"
                              onClick={discoverChats}
                              disabled={busy || !newConnId}
                              variant="link"
                              size="sm"
                            >
                              Discover chats
                            </Button>
                          </div>
                          <Field
                            value={newChatId}
                            onChange={(e) => setNewChatId(e.target.value)}
                            placeholder="e.g. -100123456789 or 987654321"
                            purpose="code"
                            aria-label={'Chat ID'}
                          />
                          {discoveredChats.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              {discoveredChats.map((ch) => (
                                <Button
                                  aria-pressed={newChatId === ch.chatId}
                                  type="button"
                                  key={ch.chatId}
                                  onClick={() => {
                                    setNewChatId(ch.chatId);
                                    if (!newLabel.trim()) setNewLabel(ch.name);
                                  }}
                                  variant="secondary"
                                  size="sm"
                                >
                                  {ch.name} <span className="font-mono opacity-60">({ch.chatId})</span>
                                </Button>
                              ))}
                            </div>
                          )}
                        </div>

                        <Field
                          value={newLabel}
                          onChange={(e) => setNewLabel(e.target.value)}
                          placeholder="e.g. My phone"
                          label={
                            <>
                              Label <span className="opacity-60">(optional)</span>
                            </>
                          }
                        />

                        <Button
                          onClick={addTelegram}
                          disabled={busy || !newConnId || !newChatId.trim()}
                          variant="primary"
                          size="md"
                          className="w-full justify-center"
                        >
                          <Plus size={14} /> Add Telegram channel
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </Card>
        )}
      </div>

      {/* 3. Channels */}
      {channels.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[10px] font-semibold text-muted-foreground">Channels</h2>
            <Badge appearance="soft" >
              {channels.length} total
            </Badge>
          </div>
          <div className="space-y-2">
            {channels.map((c) => {
              const tr = testResults[c.id];
              const isWebPush = c.kind === 'web_push';
              const isDesktop = isDesktopNotificationChannel(c);
              return (
                <Card padding="md" key={c.id} >
                  <div className="flex items-center gap-3">
                    <div className={cn('shrink-0', !c.enabled && 'opacity-50')}>{channelVisual(c, 36)}</div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-foreground">{channelLabel(c)}</span>
                        {!c.enabled && (
                          <StatusBadge className="shrink-0">
                            Off
                          </StatusBadge>
                        )}
                      </div>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {isDesktop ? (c.id === desktopStatus?.channelId ? 'This desktop app' : 'Another installation’s desktop destination') : isWebPush
                          ? 'All your subscribed browsers'
                          : `Chat ${String((c.config as { chatId?: unknown }).chatId ?? '-')}`}
                        {(c.events ?? []).length > 0 && ` · ${(c.events ?? []).length} events`}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        onClick={() => sendTest(c.id)}
                        disabled={busy || testing === c.id || (isDesktop && (c.id !== desktopStatus?.channelId || !c.enabled))}
                        variant="secondary"
                        size="xs"
                      >
                        {testing === c.id ? <Loader2 size={12} className="animate-spin" /> : <ShieldCheck size={12} />}
                        Test
                      </Button>
                      <Button
                        onClick={() => toggleEnabled(c)}
                        disabled={busy || (isDesktop && c.id !== desktopStatus?.channelId && !c.enabled)}
                        variant="secondary"
                        size="xs"
                        tone={c.enabled ? "success" : "neutral"}
                        pressed={c.enabled}
                      >
                        {c.enabled ? 'On' : 'Off'}
                      </Button>

                        <IconButton
                          onClick={() => removeChannel(c.id)}
                          disabled={busy}
                          label={`Remove ${channelLabel(c)} and its delivery history`}
                          tooltip="Remove channel and its delivery history"
                          variant="ghost" tone="danger"
                          size="xs"
                        >
                          <Trash2 size={12} />
                        </IconButton>

                    </div>
                  </div>

                  {tr && (
                    <div
                      className={cn(
                        'mt-2 text-[11px] font-medium',
                        tr.status === 'queued' ? 'text-muted-foreground' : tr.status === 'sent' ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive',
                      )}
                    >
                      {tr.status === 'queued' ? 'Test queued. Check your computer’s notifications. Any delivery error will appear above.' : tr.status === 'sent'
                        ? (isWebPush ? 'Test accepted by the push service. Check your subscribed devices.' : 'Test accepted by the notification provider.')
                        : `✗ Test ${tr.status}${tr.error ? `: ${tr.error}` : ''}`}
                    </div>
                  )}

                  {/* Inline rename */}
                  <div className="mt-2.5 flex items-center gap-2 border-t border-border/40 pt-2.5">
                    <span className="w-10 shrink-0 text-[10px] font-semibold text-muted-foreground">
                      Name
                    </span>
                    <Field
                      defaultValue={c.label ?? ''}
                      placeholder={isWebPush ? 'e.g. My browsers' : 'e.g. My phone'}
                      disabled={busy}
                      onBlur={(e) => {
                        const v = e.target.value.trim();
                        if (v !== (c.label ?? '')) renameChannel(c.id, v);
                      }}
                      className="max-w-[220px]"
                      aria-label={'Label'}
                    />
                  </div>
                </Card>
              );
            })}
          </div>
        </div>
      )}

      <NotificationHistory refreshKey={historyRefresh} />

      {/* 4. Routing matrix */}
      {channels.length > 0 && (
        <div className="space-y-3">
          <div>
            <h2 className="text-[10px] font-semibold text-muted-foreground">Routing</h2>
            <p className="text-[11px] text-muted-foreground">Pick which events each channel delivers.</p>
          </div>
          <Card padding="none" className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr>
                  <th className="p-3 text-[10px] font-semibold text-muted-foreground">Event</th>
                  {channels.map((c) => (
                    <Tip key={c.id} label={channelLabel(c)}>
                      <th className={cn('p-2 align-bottom', !c.enabled && 'opacity-50')}>
                        <div className="flex flex-col items-center gap-1">
                          {channelVisual(c, 18)}
                          <span className="max-w-[68px] truncate text-[10px] font-medium text-foreground">
                            {channelShort(c)}
                          </span>
                        </div>
                      </th>
                    </Tip>
                  ))}
                </tr>
              </thead>
              <tbody>
                {MATRIX.map((e) => (
                  <tr key={e.type} className="border-t border-border/40">
                    <td className="max-w-[230px] p-3 align-top">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-medium text-foreground">{e.label}</span>
                        {e.type === 'deck.surfaced' && (
                          <StatusBadge >
                            Soon
                          </StatusBadge>
                        )}
                      </div>
                      <div className="mt-0.5 text-[10px] leading-snug text-muted-foreground">{e.description}</div>
                    </td>
                    {channels.map((c) => (
                      <td key={c.id} className={cn('p-2 text-center align-middle', !c.enabled && 'opacity-50')}>
                        <Checkbox
                          checked={(c.events ?? []).includes(e.type)}
                          disabled={busy}
                          onCheckedChange={() => toggleEvent(c, e.type)}
                          aria-label={`${e.label} to ${channelLabel(c)}`}
                          className="mx-auto"

                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          {channels.some((c) => !c.enabled) && (
            <p className="text-[10px] text-muted-foreground">
              Dimmed channels are turned off and won&apos;t deliver until re-enabled.
            </p>
          )}
        </div>
      )}

      {/* 5. Advanced */}
      <CollapsibleSection title="Scheduled digests" icon={<Calendar size={15} className="text-muted-foreground" />}>
        <p className="mb-3 text-[11px] leading-normal text-muted-foreground">
          Route outcomes from automated agent triggers directly to your channels.
        </p>
        {digests.length === 0 ? (
          <div className="ri-notifications-section-frame rounded-xl border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
            No scheduled digests yet.
          </div>
        ) : (
          <div className="space-y-3">
            {digests.map((d) => (
              <Card padding="md" key={d.id} className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-foreground">{d.name}</span>
                  <Badge tone={d.enabled ? 'success' : 'neutral'} >
                    {d.enabled ? 'Active' : 'Disabled'}
                  </Badge>
                </div>
                <div className="space-y-2 border-t border-border/30 pt-3">
                  <div className="text-[10px] font-semibold text-muted-foreground">Deliver to</div>
                  {channels.length === 0 ? (
                    <p className="text-xs italic text-muted-foreground">Add a channel to route reports.</p>
                  ) : (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {channels.map((c) => {
                        const isChecked = d.deliverResultTo.includes(c.id);
                        return (
                          <ChoiceRow key={c.id} asChild density="list" selected={isChecked}><label
                            className="flex cursor-pointer items-center gap-2"
                          >
                            <Checkbox
                              disabled={busy}
                              checked={isChecked}
                              onCheckedChange={(checked) => setDigestChannels(d.id, c.id, (checked === true))}

                            />
                            <span className="truncate font-medium text-foreground/90">{channelLabel(c)}</span>
                          </label></ChoiceRow>
                        );
                      })}
                    </div>
                  )}
                </div>
              </Card>
            ))}
          </div>
        )}
      </CollapsibleSection>

      <CollapsibleSection
        title="Delivery links"
        icon={<Link2 size={15} className="text-muted-foreground" />}
        defaultOpen={externalLinksUnreachable}
      >
        <p className="mb-3 text-[11px] leading-normal text-muted-foreground">
          The base URL deep links use. External channels (Telegram) need a publicly reachable URL. Set your tunnel
          (e.g. beamd) in Devices so links open on your phone.
        </p>
        <div className="space-y-3">
          <Card padding="md" className="space-y-1">
            <span className="text-muted-foreground">External links currently use </span>
            {baseUrls.tunnel ? (
              <span className="break-all font-mono text-emerald-600 dark:text-emerald-400">{baseUrls.tunnel}</span>
            ) : baseUrls.lan ? (
              <span className="break-all font-mono text-amber-600 dark:text-amber-400">{baseUrls.lan}</span>
            ) : (
              <span className="break-all font-mono">{baseUrls.local} (omitted in external messages)</span>
            )}
            {!baseUrls.tunnel && (
              <p className="text-[10px] leading-normal text-amber-600 dark:text-amber-400">
                No remote URL set. Links use your LAN address, which won&apos;t open off your network.
              </p>
            )}
          </Card>
          <Button
            onClick={() => setSettingsSection('devices')}
            variant="secondary"
            size="sm"
            className="w-full justify-center"
          >
            <Link2 size={13} />
            {baseUrls.tunnel ? 'Change remote URL in Devices' : 'Set remote URL in Devices'}
          </Button>
        </div>
      </CollapsibleSection>
    </div>
  );
}

/** A titled section that collapses its body behind a chevron. */
function CollapsibleSection({
  title,
  icon,
  defaultOpen = false,
  children,
}: {
  title: string;
  icon?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Card padding="none" >
      <MenuAction
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
          {icon}
          {title}
        </span>
        <ChevronDown size={16} className={cn('text-muted-foreground transition-transform', open && 'rotate-180')} />
      </MenuAction>
      {open && <div className="border-t border-border/50 px-4 py-4">{children}</div>}
    </Card>
  );
}

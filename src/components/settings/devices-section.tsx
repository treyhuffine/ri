'use client';
import { Card } from '@/components/system/card';
import { StatusBadge } from '@/components/system/status-badge';

import { Field } from '@/components/system/field';
import { NativeSelect } from '@/components/system/native-select';

import { SegmentedRoot, SegmentedList, SegmentedPanel } from '@/components/system/segmented-control';

import { IconButton } from '@/components/system/icon-button';
import { useCallback, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, Link2, Pencil, Plus, Trash2, Check, Loader2, ChevronDown } from 'lucide-react';
import { computerLine, computersThatRunAgents, deviceStatus, lastActiveLabel } from '@/lib/devices/availability';
import { AvailabilityDot } from '@/components/devices/availability-dot';
import { FoldDeviceDialog, holdingsPhrase } from '@/components/settings/fold-device-dialog';
import { cn } from '@/lib/utils';
import { devicesApi, type DeviceKeyView, type DeviceView, type PairDeviceResponse, type UpdateDeviceBody } from '@/lib/api/devices';
import { settingsApi } from '@/lib/api/settings';
import { useDevices } from '@/hooks/use-devices';
import { useUpdateUserState } from '@/hooks/use-user-state';
import { useWorkspaces } from '@/hooks/use-workspaces';
import { SetUpAgentsDialog } from '@/components/settings/set-up-agents-dialog';
import { PAIRING_TOKEN_FRAGMENT_KEY, APP_NAME, APP_SHORT_ID } from '@/constants/app';
import type { DeviceKind } from '@/db/types';
import { tokenDisplay } from '@/lib/auth/token-display';
import { Button } from '@/components/system/button';
import { useConfirm } from '@/components/system/confirm-dialog';
import { QrCode } from '@/components/settings/qr-code';
import { SettingsSkeleton } from '@/components/settings/settings-skeleton';

import { Tip } from '@/components/ui/tip';

const DEVICE_KINDS: { value: DeviceKind; label: string }[] = [
  { value: 'computer', label: 'Computer' },
  { value: 'phone', label: 'Phone' },
  { value: 'tablet', label: 'Tablet' },
  { value: 'service', label: 'Service' },
  { value: 'other', label: 'Other' },
];

const kindLabel = (kind: DeviceKind) => DEVICE_KINDS.find((k) => k.value === kind)?.label ?? kind;

function formatDate(value: string | null | undefined): string {
  if (!value) return 'never';
  try {
    return new Date(value).toLocaleString();
  } catch {
    return value;
  }
}

/** The most recent of a device's own report and its keys' use. */
function lastActive(device: DeviceView): string | null {
  const times = [device.lastSeenAt, ...device.keys.map((k) => k.lastUsedAt)].filter((t): t is string => !!t);
  return times.sort().at(-1) ?? null;
}

/**
 * Settings, Devices: everything that reaches this Ri, each device once
 * (docs/homes-spec.md §5.1), in two lists. Computers run agents, so each
 * has a dot for whether it can take work, read the same way as the space
 * menu's Computers: the Home first, marked Home. Other devices (phones,
 * browsers, a computer that only signs in) are windows, so they say when
 * they were last active instead. Each row is one line under its name. The
 * keys a device signs in with and the build it runs fold under Details.
 * Pairing adds a device with its first key, and a device already here can
 * get another pairing link.
 */
export function DevicesSection() {
  const queryClient = useQueryClient();
  const { data: devices, isLoading } = useDevices();
  // How many agents there are, for each computer's "12 of 20 agents set up".
  const { data: agents } = useWorkspaces({ status: 'active' });
  const agentCount = agents?.length ?? null;
  const { data: baseUrls } = useQuery({
    queryKey: ['settings', 'base-url'],
    queryFn: () => settingsApi.getBaseUrls(),
  });

  const [formOpen, setFormOpen] = useState(false);
  // A new device's link shows by the form it came from. Another link for a
  // device already here shows in that device's card.
  const [pairing, setPairing] = useState<{ res: PairDeviceResponse; inCard: boolean } | null>(null);
  const refresh = useCallback(() => queryClient.invalidateQueries({ queryKey: ['devices'] }), [queryClient]);

  const addKeyMutation = useMutation({
    mutationFn: (id: string) => devicesApi.addKey(id),
    onSuccess: (res) => {
      setPairing({ res, inCard: true });
      setFormOpen(false);
      void refresh();
    },
  });

  // Where an entry nothing signs in with can fold into: a computer that runs agents, not the one running Ri.
  const foldTargets = useMemo(() => computersThatRunAgents(devices ?? []).filter((d) => !d.isHome), [devices]);
  // Computers that run agents (the Home first), then every other device, each as they were added.
  const groups = useMemo(() => {
    const all = devices ?? [];
    const computers = computersThatRunAgents(all);
    const ids = new Set(computers.map((d) => d.id));
    return [
      { title: 'Computers', computers: true, devices: computers },
      { title: 'Other devices', computers: false, devices: all.filter((d) => !ids.has(d.id)) },
    ];
  }, [devices]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <KeyRound size={14} className="text-muted-foreground" />
          <h3 className="text-sm font-medium text-foreground">Devices</h3>
        </div>
        <Button
          onClick={() => {
            setFormOpen((v) => !v);
            setPairing(null);
          }}
          variant="secondary"
          size="xs"
        >
          <Plus size={12} />
          Add device
        </Button>
      </div>

      {formOpen && (
        <PairDeviceForm
          onPaired={(res) => {
            setPairing({ res, inCard: false });
            setFormOpen(false);
          }}
          onCancel={() => setFormOpen(false)}
        />
      )}

      {pairing && !pairing.inCard && <PairingPanel pairing={pairing.res} baseUrls={baseUrls} onDone={() => setPairing(null)} />}

      {isLoading && <SettingsSkeleton rows={2} />}
      {!isLoading && (devices ?? []).length === 0 && (
        <p className="text-[11px] text-muted-foreground/60">No devices yet.</p>
      )}
      {groups.map((group) =>
        group.devices.length === 0 ? null : (
          <section key={group.title} className="space-y-2" aria-label={group.title}>
            <h4 className="text-[12px] font-medium text-muted-foreground">{group.title}</h4>
            <Card as="ul" padding="none" className="divide-y">
              {group.devices.map((d) => (
                <DeviceRow
                  key={d.id}
                  device={d}
                  computer={group.computers}
                  foldTargets={foldTargets}
                  agentCount={agentCount}
                  onChanged={refresh}
                  onPairAgain={() => addKeyMutation.mutate(d.id)}
                  pairingAgain={addKeyMutation.isPending && addKeyMutation.variables === d.id}
                  pairing={
                    pairing?.inCard && pairing.res.device.id === d.id ? (
                      <PairingPanel pairing={pairing.res} baseUrls={baseUrls} onDone={() => setPairing(null)} />
                    ) : null
                  }
                />
              ))}
            </Card>
            {group.computers && group.devices.length > 1 && <NewChatsComputer computers={group.devices} />}
          </section>
        ),
      )}
    </div>
  );
}

/**
 * Name a new device and make its pairing link: Settings' Add device, and the
 * phone offer at the end of first-run setup (which names it a phone).
 */
export function PairDeviceForm({
  initialName = '',
  kind: fixedKind,
  onPaired,
  onCancel,
}: {
  initialName?: string;
  /** Pair this kind without asking. Otherwise the form asks, phone first. */
  kind?: DeviceKind;
  onPaired: (pairing: PairDeviceResponse) => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(initialName);
  const [kind, setKind] = useState<DeviceKind>(fixedKind ?? 'phone');
  const pairMutation = useMutation({
    mutationFn: (input: { name: string; kind: DeviceKind }) => devicesApi.pair(input),
    onSuccess: (res) => {
      setName('');
      onPaired(res);
      void queryClient.invalidateQueries({ queryKey: ['devices'] });
    },
  });
  const handlePair = () => {
    const trimmed = name.trim();
    if (!trimmed || pairMutation.isPending) return;
    pairMutation.mutate({ name: trimmed, kind });
  };

  return (
    <Card padding="md" className="space-y-2">
      <Field
        autoFocus
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="iPhone 15"
        controlClassName="mt-1 w-full"
        onKeyDown={(e) => {
          if (e.key === 'Enter') handlePair();
        }}
        label="Name"
      />
      {!fixedKind && <KindSelect value={kind} onChange={setKind} />}
      <div className="flex items-center gap-2 pt-1">
        <Button
          onClick={handlePair}
          disabled={!name.trim() || pairMutation.isPending}
          variant="primary"
          size="md"
        >
          {pairMutation.isPending ? <Loader2 size={12} className="animate-spin" /> : null}
          Create pairing link
        </Button>
        <Button
          onClick={onCancel}
          variant="ghost"
          size="sm"
        >
          Cancel
        </Button>
      </div>
      {pairMutation.isError && (
        <p className="text-[11px] text-destructive">Couldn&apos;t add the device. Try again.</p>
      )}
    </Card>
  );
}

/**
 * The default computer for new chats (docs/multi-device-spec.md, item 4):
 * where an agent with no computer of its own starts a new chat, when it's set
 * up there. The computer running Ri is the default until someone picks
 * another, and choosing it again clears the preference.
 */
function NewChatsComputer({ computers }: { computers: DeviceView[] }) {
  const queryClient = useQueryClient();
  const update = useUpdateUserState();
  const home = computers.find((c) => c.isHome) ?? null;
  const current = computers.find((c) => c.newChatsDefault)?.id ?? home?.id ?? computers[0]!.id;
  return (
    <NativeSelect
      value={current}
      onChange={(e) => {
        const id = e.target.value;
        update.mutate(
          { defaultDeviceId: id === home?.id ? null : id },
          {
            // Every list that marks it, and every agent's Run on, read it again.
            onSettled: () => {
              void queryClient.invalidateQueries({ queryKey: ['devices'] });
              void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'workspaces' && q.queryKey[2] === 'run-on' });
            },
          },
        );
      }}
      label="New chats start on"
      description="When the agent is set up there and doesn't have a computer of its own. Run on can still pick another."
      controlClassName="mt-1 w-full sm:w-64"
      data-new-chats-computer
    >
      {computers.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </NativeSelect>
  );
}

function KindSelect({ value, onChange }: { value: DeviceKind; onChange: (kind: DeviceKind) => void }) {
  return (
    <NativeSelect
      value={value}
      onChange={(e) => onChange(e.target.value as DeviceKind)}
      controlClassName="mt-1 w-full"
      label="Type"
    >
      {DEVICE_KINDS.map((k) => (
        <option key={k.value} value={k.value}>
          {k.label}
        </option>
      ))}
    </NativeSelect>
  );
}

/** The pairing link for a device's new key, at each address the home knows. Shown once. */
export function PairingPanel({
  pairing,
  baseUrls,
  onDone,
}: {
  pairing: PairDeviceResponse;
  baseUrls: { tunnel?: string | null; lan?: string | null } | undefined;
  onDone: () => void;
}) {
  const [copiedLabel, setCopiedLabel] = useState<string | null>(null);

  const handleCopy = useCallback(async (label: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLabel(label);
      setTimeout(() => setCopiedLabel(null), 1500);
    } catch {
      // ignore
    }
  }, []);

  // Tabs from the base URLs the server knows, deduped (e.g. a browser already
  // on the LAN address). Remote first when there is one, else this address.
  const pairingTabs = useMemo(() => {
    const token = pairing.plaintext;
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const norm = (u: string) => u.replace(/\/+$/, '');

    const candidates: Array<{ id: string; label: string; base: string; hint: string }> = [];
    if (baseUrls?.tunnel) {
      candidates.push({ id: 'remote', label: 'Remote', base: baseUrls.tunnel, hint: 'Off-network: anywhere with internet' });
    }
    if (origin) {
      candidates.push({ id: 'current', label: 'This address', base: origin, hint: 'The address this browser is using' });
    }
    if (baseUrls?.lan) {
      candidates.push({ id: 'lan', label: 'Same network', base: baseUrls.lan, hint: 'Any device on the same Wi-Fi or LAN' });
    }

    const seen = new Set<string>();
    const tabs = candidates
      .filter((c) => {
        const key = norm(c.base);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((c) => ({ ...c, url: `${norm(c.base)}/#${PAIRING_TOKEN_FRAGMENT_KEY}=${token}` }));

    const defaultValue =
      tabs.find((t) => t.id === 'remote')?.id ?? tabs.find((t) => t.id === 'current')?.id ?? tabs[0]?.id ?? '';
    return { tabs, defaultValue };
  }, [pairing, baseUrls]);

  const [pairingTab, setPairingTab] = useState<string | null>(null);
  if (pairingTabs.tabs.length === 0) return null;

  return (
    <Card padding="md" className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs font-medium text-foreground">Pairing link for {pairing.device.name}</p>
          <p className="text-[11px] text-muted-foreground/70">Shown once. Scan or copy it on that device.</p>
          <p className="text-[11px] text-muted-foreground/70">
            A phone or computer reaches {APP_NAME} at the address in the link. It works while the computer
            running {APP_NAME} is awake and that address is reachable. On a computer, paste the link into{' '}
            <code className="font-mono text-foreground/80">{APP_SHORT_ID} connect</code> to use this{' '}
            {APP_NAME} there.
          </p>
        </div>
        <Button onClick={onDone} variant="ghost" size="xs">
          Done
        </Button>
      </div>
      <SegmentedRoot
        mode="tabs"
        value={pairingTab ?? pairingTabs.defaultValue}
        onChange={setPairingTab}
        className="flex flex-col gap-2"
      >
        <SegmentedList
          ariaLabel="Device connection address"
          options={pairingTabs.tabs.map((t) => ({ value: t.id, label: t.label }))}
        />
        {pairingTabs.tabs.map((t) => (
          <SegmentedPanel key={t.id} value={t.id} className="mt-3">
            <p className="text-[11px] text-muted-foreground/70 mb-2">{t.hint}</p>
            <div className="flex gap-3 items-start">
              <QrCode value={t.url} size={140} />
              <div className="flex-1 min-w-0 space-y-2">
                <Field
                  readOnly
                  value={t.url}
                  className="w-full"
                  onFocus={(e) => e.currentTarget.select()}
                  purpose="code"
                  aria-label={'Pairing link'}
                />
                <Button onClick={() => handleCopy(t.id, t.url)} variant="secondary" size="sm">
                  {copiedLabel === t.id ? <Check size={12} /> : <Copy size={12} />}
                  {copiedLabel === t.id ? 'Copied' : 'Copy URL'}
                </Button>
              </div>
            </div>
          </SegmentedPanel>
        ))}
      </SegmentedRoot>

      {/* The raw token, the same for every URL above: for a device that
          already has Ri open, or a paste target that drops the fragment. */}
      <div className="pt-3 border-t border-primary/20 space-y-1.5">
        <p className="text-[11px] text-muted-foreground/70">
          Or paste just the token into any base URL as{' '}
          <code className="font-mono text-foreground/80">/#{PAIRING_TOKEN_FRAGMENT_KEY}=&lt;token&gt;</code>.
        </p>
        <div className="flex items-center gap-2">
          <Field
            readOnly
            value={pairing.plaintext}
            className="flex-1 min-w-0"
            onFocus={(e) => e.currentTarget.select()}
            purpose="code"
            aria-label={'Pairing token'}
          />
          <Button onClick={() => handleCopy('token', pairing.plaintext)} variant="secondary" size="sm">
            {copiedLabel === 'token' ? <Check size={12} /> : <Copy size={12} />}
            {copiedLabel === 'token' ? 'Copied' : 'Copy token'}
          </Button>
        </div>
      </div>
    </Card>
  );
}

/** A key's role, or This browser. */
function Marker({ children }: { children: React.ReactNode }) {
  return <StatusBadge tone="neutral">{children}</StatusBadge>;
}

/**
 * An entry nothing signs in with that still holds agents or chats: an import
 * of a computer's earlier Ri, or the old entry of a computer that paired
 * again. It can be folded into the computer it is (docs/multi-device-spec.md, item 2).
 */
function holdsWorkWithoutKeys(device: DeviceView): boolean {
  return !device.isHome && device.keys.length === 0 && (device.holdings.agents > 0 || device.holdings.openChats > 0);
}

/** The line under a phone's or browser's name: what it is, when it was last active, and whether it's this one. */
function otherDeviceLine(device: DeviceView): string {
  if (holdsWorkWithoutKeys(device)) {
    return [kindLabel(device.kind), 'No longer signs in', holdingsPhrase(device.holdings)].filter(Boolean).join(' · ');
  }
  return [kindLabel(device.kind), lastActiveLabel(lastActive(device)), device.isThisDevice ? 'This device' : null]
    .filter(Boolean)
    .join(' · ');
}

function DeviceRow({
  device,
  computer,
  foldTargets,
  agentCount,
  onChanged,
  onPairAgain,
  pairingAgain,
  pairing,
}: {
  device: DeviceView;
  /** Listed under Computers: it runs agents, so it gets a dot. */
  computer: boolean;
  /** Computers it could be the same as, for "Same computer as…". */
  foldTargets: DeviceView[];
  /** How many agents there are, or null while unknown. */
  agentCount: number | null;
  onChanged: () => void;
  onPairAgain: () => void;
  pairingAgain: boolean;
  /** Its new pairing link, while it's shown. */
  pairing: React.ReactNode;
}) {
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [folding, setFolding] = useState(false);
  const [settingUp, setSettingUp] = useState(false);
  // A computer that runs agents, other than the one running Ri: how many of
  // the agents are set up there, and setting up the rest in one go
  // (docs/multi-device-spec.md, item 3).
  const setUpCount = computer && !device.isHome && agentCount !== null ? { done: Math.min(device.holdings.agents, agentCount), of: agentCount } : null;
  const foldable = !computer && holdsWorkWithoutKeys(device) && foldTargets.length > 0;
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(device.name);
  const [draftKind, setDraftKind] = useState<DeviceKind>(device.kind);
  const [error, setError] = useState<string | null>(null);

  const updateMutation = useMutation({
    mutationFn: (input: UpdateDeviceBody) => devicesApi.update(device.id, input),
    onSuccess: () => {
      setEditing(false);
      onChanged();
    },
    onError: () => setError("Couldn't save. Try again."),
  });
  const removeMutation = useMutation({
    mutationFn: () => devicesApi.remove(device.id),
    onSuccess: onChanged,
  });
  const revokeMutation = useMutation({
    mutationFn: (keyId: string) => devicesApi.revokeKey(device.id, keyId),
    onSuccess: onChanged,
  });

  const beginEdit = () => {
    setDraftName(device.name);
    setDraftKind(device.kind);
    setError(null);
    setEditing(true);
  };

  const commitEdit = () => {
    const trimmed = draftName.trim();
    if (!trimmed) {
      setError('Name cannot be empty.');
      return;
    }
    const patch: UpdateDeviceBody = {};
    if (trimmed !== device.name) patch.name = trimmed;
    if (draftKind !== device.kind) patch.kind = draftKind;
    if (Object.keys(patch).length === 0) {
      setEditing(false);
      return;
    }
    setError(null);
    updateMutation.mutate(patch);
  };

  const remove = async () => {
    const yes = await confirm({
      title: `Remove ${device.name}?`,
      description: device.runsAgents
        ? 'Its keys stop working and it stops running agents. Work under way there ends. To use it again, pair it again.'
        : 'Its keys stop working. Whatever signed in with them has to pair again.',
      confirmLabel: 'Remove',
      tone: 'destructive',
    });
    if (yes) removeMutation.mutate();
  };

  const revoke = async (key: DeviceKeyView) => {
    const yes = await confirm(
      key.role === 'worker'
        ? {
            title: `Stop running agents on ${device.name}?`,
            description: `Its worker stops, and work under way there ends. To turn it on again, run ${APP_SHORT_ID} worker enroll there.`,
            confirmLabel: 'Stop running agents',
            tone: 'destructive',
          }
        : {
            title: `Revoke ${key.name}?`,
            description: key.current
              ? 'This browser signs in with it, so it signs out right away.'
              : 'Whatever signs in with it stops reaching your Ri: a browser, the phone app or the CLI.',
            confirmLabel: 'Revoke',
            tone: 'destructive',
          },
    );
    if (yes) revokeMutation.mutate(key.id);
  };

  const availability = computer ? (deviceStatus(device)?.availability ?? 'offline') : null;
  const line = computer ? computerLine(device) : otherDeviceLine(device);

  return (
    <li className="space-y-2.5 px-3 py-3" data-device={device.id}>
      {editing ? (
        <div className="space-y-2">
          <Field
            autoFocus
            type="text"
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            controlClassName="mt-1 w-full"
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitEdit();
              if (e.key === 'Escape') setEditing(false);
            }}
            label="Name"
          />
          <KindSelect value={draftKind} onChange={setDraftKind} />
          <div className="flex items-center gap-2 pt-1">
            <Button
              onClick={commitEdit}
              disabled={updateMutation.isPending || !draftName.trim()}
              variant="primary"
              size="md"
            >
              {updateMutation.isPending ? <Loader2 size={12} className="animate-spin" /> : null}
              Save
            </Button>
            <Button
              onClick={() => setEditing(false)}
              disabled={updateMutation.isPending}
              variant="ghost"
              size="sm"
            >
              Cancel
            </Button>
          </div>
          {error && <p className="text-[11px] text-destructive">{error}</p>}
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {availability && <AvailabilityDot availability={availability} />}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground">{device.name}</p>
              <p className="text-xs text-muted-foreground" data-device-line>{line}</p>
              {device.isHome && device.portable && (
                <p className="text-xs text-muted-foreground">A laptop, so schedules run while it&apos;s awake.</p>
              )}
              <DeviceWaiting device={device} />
              {setUpCount && setUpCount.of > 0 && (
                <p className="text-xs text-muted-foreground" data-device-agents>
                  {setUpCount.done} of {setUpCount.of} agents set up here
                </p>
              )}
              {setUpCount && setUpCount.done < setUpCount.of && (
                <Button type="button" variant="secondary" size="xs" className="mt-1.5" onClick={() => setSettingUp(true)}>
                  Set up agents
                </Button>
              )}
              {foldable && (
                <Button type="button" variant="secondary" size="xs" className="mt-1.5" onClick={() => setFolding(true)}>
                  Same computer as…
                </Button>
              )}
            </div>
          </div>
          <div className="flex flex-shrink-0 items-center gap-1">

              <IconButton
                onClick={onPairAgain}
                disabled={pairingAgain}
                label={`New pairing link for ${device.name}`}
                tooltip="New pairing link"
                variant="ghost"
                size="xs"
              >
                {pairingAgain ? <Loader2 size={12} className="animate-spin" /> : <Link2 size={12} />}
              </IconButton>

              <IconButton
                onClick={beginEdit}
                label={`Edit ${device.name}`}
                tooltip="Edit"
                variant="ghost"
                size="xs"
              >
                <Pencil size={12} />
              </IconButton>

            {!device.isHome && (
                <IconButton
                  onClick={remove}
                  disabled={removeMutation.isPending}
                  label={`Remove ${device.name}`}
                  tooltip="Remove"
                  variant="ghost"
                  size="xs"
                >
                  {removeMutation.isPending ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                </IconButton>
            )}

            <IconButton
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              label={`${open ? 'Hide' : 'Show'} keys and details for ${device.name}`}
              tooltip={open ? 'Hide details' : 'Keys and details'}
              variant="ghost"
              size="xs"
            >
              <ChevronDown size={12} className={cn('transition-transform', open && 'rotate-180')} />
            </IconButton>
          </div>
        </div>
      )}

      {pairing}

      {settingUp && <SetUpAgentsDialog device={device} open={settingUp} onOpenChange={setSettingUp} />}

      {foldable && folding && (
        <FoldDeviceDialog device={device} targets={foldTargets} open={folding} onOpenChange={setFolding} onDone={onChanged} />
      )}

      {open && (
        <div className={cn('space-y-2 border-t border-border/60 pt-2', availability && 'pl-[18px]')} data-device-details>
          <DeviceRelease device={device} />
          {device.keys.length === 0 ? (
            <p className="text-[11px] text-muted-foreground/60">No keys. A new pairing link signs it in again.</p>
          ) : (
            <ul className="space-y-1">
              {device.keys.map((k) => (
                <KeyRow
                  key={k.id}
                  keyView={k}
                  onRevoke={() => revoke(k)}
                  revoking={revokeMutation.isPending && revokeMutation.variables === k.id}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

const ROLE_LABEL: Record<DeviceKeyView['role'], string | null> = {
  home: "Ri's own",
  worker: 'Worker',
  sign_in: null,
  // Only a team issues these (docs/homes-spec.md §9.8).
  ai_client: 'AI client',
  // Made by an app for its outside clients, and managed there.
  app_client: 'App client',
};

function KeyRow({ keyView, onRevoke, revoking }: { keyView: DeviceKeyView; onRevoke: () => void; revoking: boolean }) {
  const role = ROLE_LABEL[keyView.role];
  return (
    <li className="flex items-center justify-between gap-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[12px] text-foreground/90 truncate">{keyView.name}</span>
          {role && <Marker>{role}</Marker>}
          {keyView.current && <Marker>This browser</Marker>}
        </div>
        <p className="text-[11px] text-muted-foreground/60 font-mono truncate">
          {tokenDisplay(keyView.prefix, keyView.suffix, keyView.env)}
          <span className="font-sans"> · last used {formatDate(keyView.lastUsedAt)}</span>
        </p>
      </div>
      {keyView.role !== 'home' && (
          <IconButton
            onClick={onRevoke}
            disabled={revoking}
            label={`Revoke ${keyView.name}`}
            tooltip="Revoke"
            variant="ghost"
            size="xs"
          >
            {revoking ? <Loader2 size={10} className="animate-spin" /> : <Trash2 size={12} />}
          </IconButton>
      )}
    </li>
  );
}

/** Read-only build facts, under Details. Updating another computer always uses its local owner. */
function DeviceRelease({ device }: { device: DeviceView }) {
  const compatibility = device.worker?.compatibility;
  const release = device.release ?? compatibility?.release;
  if (!release && !device.worker?.enrolled) return null;
  return (
    <div className="space-y-0.5 text-[11px] text-muted-foreground/70">
      {release && (
        <Tip label={`Build ${release.build}`}>
          <p>Ri {release.version} · {release.source === 'source' ? 'Source build' : release.build.slice(0, 12)}</p>
        </Tip>
      )}
      {compatibility?.state === 'compatible' && <p>Compatible{device.worker?.connected ? '' : ' at last contact'}</p>}
      {compatibility?.state === 'unknown' && <p>Waiting for this device to report its version.</p>}
    </div>
  );
}

/** What's still on its way, shown on the row while it lasts: an update held for running work, or results not yet at your Ri. */
function DeviceWaiting({ device }: { device: DeviceView }) {
  const compatibility = device.worker?.compatibility;
  const pending = (compatibility?.pendingEvents ?? 0) + (compatibility?.pendingCommands ?? 0);
  if (!compatibility?.openTurns && pending === 0) return null;
  return (
    <div className="text-xs text-muted-foreground">
      {!!compatibility?.openTurns && <p>Waiting for {compatibility.openTurns} execution{compatibility.openTurns === 1 ? '' : 's'} to finish before updating.</p>}
      {pending > 0 && <p>{pending} result{pending === 1 ? '' : 's'} waiting to reach your Ri.</p>}
    </div>
  );
}

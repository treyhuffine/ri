'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Loader2, Smartphone } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { QrCode } from '@/components/settings/qr-code';
import { PHONE_SETUP_ANCHOR } from '@/components/settings/remote-base-url';
import { openSettings } from '@/components/settings/settings-store';
import { Button } from '@/components/system/button';
import { Field } from '@/components/system/field';
import { APP_NAME, PAIRING_TOKEN_FRAGMENT_KEY } from '@/constants/app';
import { useDevices } from '@/hooks/use-devices';
import { useConnectDevice, usePreviewSettings } from '@/hooks/use-preview';
import { useTouchFirst } from '@/hooks/use-touch-first';
import { beamdErrorCode, beamdErrorMessage } from '@/lib/api/beamd-error';
import { apiErrorText } from '@/lib/api/client';
import { devicesApi, type PairDeviceResponse } from '@/lib/api/devices';
import { settingsApi, type PairBaseUrls } from '@/lib/api/settings';
import { promptWebAppInstall, useWebAppInstall } from '@/lib/client/web-app-install';
import { hasPairedPhone, isPairedPhone, securePhoneAddress } from '@/lib/devices/phone';
import { isValidPreviewLabel, MAX_LABEL_LENGTH } from '@/lib/preview/preview-name';
import { SetupRow, Small, Waiting } from './setup-row';
import { getSetup, setSetup, useSetup } from './setup-store';

/** How often a code on screen checks whether its phone has opened it. */
const PAIRING_POLL_MS = 3_000;
const BASE_URL_KEY = ['settings', 'base-url'];

/** Ri on a phone. Seen on a phone, it's already there, so it's about keeping it on the home screen. */
export function PhoneRow() {
  return useTouchFirst() ? <HomeScreenRow /> : <PairPhoneRow />;
}

// ─── From a computer: bring a phone in ────────────────────────

function PairPhoneRow() {
  const { open, pairing } = useSetup();
  const { data: devices } = useDevices({ refetchInterval: pairing ? PAIRING_POLL_MS : false });
  const paired = hasPairedPhone(devices ?? []);

  // The phone opened the code: say so, and put the code away.
  useEffect(() => {
    if (paired && getSetup().pairing) setSetup({ pairing: null, ...(getSetup().open === 'phone' ? { open: null } : {}) });
  }, [paired]);

  // Closed without using the code: it's a key nobody has, so it goes away.
  const wasOpen = useRef(open === 'phone');
  useEffect(() => {
    if (wasOpen.current && open !== 'phone') void dropUnusedPairing();
    wasOpen.current = open === 'phone';
  }, [open]);

  if (paired) {
    return <SetupRow id="phone" label="Phone" mark="done" hint={`Paired. Add ${APP_NAME} to its home screen to open it like an app.`} />;
  }
  return (
    <SetupRow
      id="phone"
      label="Phone"
      mark={Smartphone}
      hint={open === 'phone' && pairing ? 'Scan this with your phone’s camera' : `Reach ${APP_NAME} from anywhere`}
      action="Set up"
      body={() => <PairPhone />}
    />
  );
}

/**
 * Remove a sign-in link that was never opened. Looked at again first: the
 * phone may have opened it a moment ago, and removing it then would sign it
 * out.
 */
export async function dropUnusedPairing(): Promise<void> {
  const { pairing } = getSetup();
  if (!pairing) return;
  setSetup({ pairing: null });
  try {
    const device = (await devicesApi.list()).find((entry) => entry.id === pairing.device.id);
    if (device && !isPairedPhone(device)) await devicesApi.remove(device.id);
  } catch { /* It stays in Settings, Devices, where it can be removed. */ }
}

function PairPhone() {
  const { data: urls, isError, refetch } = useQuery({ queryKey: BASE_URL_KEY, queryFn: () => settingsApi.getBaseUrls() });
  const [sameWifi, setSameWifi] = useState(false);
  if (isError) return <Small>Couldn’t look up this computer’s address. <Button type="button" variant="link" size="sm" onClick={() => void refetch()}>Try again</Button></Small>;
  if (!urls) return <Waiting>One moment</Waiting>;
  const address = securePhoneAddress(urls.tunnel);
  if (address) return <PairCode base={address} />;
  if (sameWifi && urls.lan) return <PairCode base={urls.lan} onWifiOnly onBack={() => { setSameWifi(false); void dropUnusedPairing(); }} />;
  return <TurnOnAddress urls={urls} onSameWifi={urls.lan ? () => setSameWifi(true) : undefined} />;
}

/** The link that opens Ri on the phone, already signed in. */
export function phoneLink(base: string, pairing: PairDeviceResponse): string {
  return `${base.replace(/\/+$/, '')}/#${PAIRING_TOKEN_FRAGMENT_KEY}=${pairing.plaintext}`;
}

function PairCode({ base, onWifiOnly = false, onBack }: { base: string; onWifiOnly?: boolean; onBack?: () => void }) {
  const { pairing } = useSetup();
  const pair = useMutation({
    mutationFn: () => devicesApi.pair({ name: 'My phone', kind: 'phone' }),
    onSuccess: (next) => setSetup({ pairing: next }),
  });
  const { mutate } = pair;
  const asked = useRef(false);
  useEffect(() => {
    if (pairing || asked.current) return;
    asked.current = true;
    mutate();
  }, [pairing, mutate]);

  if (pair.isError) {
    return <Small>Couldn’t make a code: {apiErrorText(pair.error)}. <Button type="button" variant="link" size="sm" onClick={() => mutate()}>Try again</Button></Small>;
  }
  if (!pairing) return <Waiting>Making a code for your phone</Waiting>;
  const link = phoneLink(base, pairing);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success('Link copied');
    } catch {
      toast.error('Couldn’t copy the link');
    }
  };
  return (
    <div className="flex flex-col items-start gap-x-4 gap-y-3 @min-[380px]:flex-row @min-[380px]:items-center">
      <QrCode value={link} size={112} className="shrink-0 rounded-[14px]" />
      <div className="flex min-w-0 flex-col gap-1.5">
        <p className="text-[12.5px] text-foreground">It opens {APP_NAME}, already signed in.</p>
        <Small>
          {onWifiOnly
            ? 'It works while your phone is on the same Wi-Fi as this computer. The microphone and notifications need a private address.'
            : 'It works away from home too, and the microphone works on your phone.'}
        </Small>
        <Waiting>Waiting for your phone</Waiting>
        <div className="flex flex-wrap gap-x-3.5 text-[11.5px] text-muted-foreground">
          <Button type="button" variant="link" size="sm" onClick={() => void copy()}>Copy the link</Button>
          {onBack && <Button type="button" variant="link" size="sm" onClick={onBack}>Use a private address</Button>}
        </div>
      </div>
    </div>
  );
}

/**
 * No secure address yet. One button: sign in to Beamd if this computer
 * isn't, then open an address and keep it on. The code comes up by itself.
 */
function TurnOnAddress({ urls, onSameWifi }: { urls: PairBaseUrls; onSameWifi?: () => void }) {
  const qc = useQueryClient();
  const { data: preview, isPending: checking } = usePreviewSettings();
  const device = useConnectDevice();
  const [name, setName] = useState('');
  const keep = (next: PairBaseUrls) => qc.setQueryData<PairBaseUrls>(BASE_URL_KEY, next);

  const turnOn = useMutation({
    mutationFn: async (named: string | null) => {
      if (named) await settingsApi.setTunnelName(named);
      const opened = await settingsApi.useBeamdTunnelUrl();
      // On from now on, so the phone still reaches it after a restart. The
      // address works either way, and Settings can turn this on later.
      return settingsApi.setAutoTunnel(true).catch(() => opened);
    },
    onSuccess: keep,
  });
  const nameTaken = turnOn.isError && beamdErrorCode(turnOn.error) === 'beamd_name_taken';

  // Signed in just now: carry on to the address they asked for.
  const { mutate } = turnOn;
  const carriedOn = useRef(false);
  useEffect(() => {
    if (device.status !== 'connected' || carriedOn.current) return;
    carriedOn.current = true;
    mutate(null);
  }, [device.status, mutate]);

  const connected = !!preview?.beamd.connected || device.status === 'connected';
  const settings = () => openSettings('devices', { anchor: PHONE_SETUP_ANCHOR });

  if (device.status === 'pending') {
    return (
      <div className="flex flex-col gap-2.5">
        <p className="text-[12.5px] text-foreground">
          Approve this computer in your browser
          {device.pending?.userCode && <>, with the code <span className="font-mono font-semibold tracking-wider">{device.pending.userCode}</span></>}.
        </p>
        <div className="flex items-center gap-1.5">
          <Button asChild variant="primary" size="sm">
            <a href={device.pending?.verificationUriComplete || device.pending?.verificationUri || '#'} target="_blank" rel="noreferrer">
              <ExternalLink size={12} /> Approve in your browser
            </a>
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={device.cancel}>Cancel</Button>
        </div>
        <Waiting>Waiting for you to approve it</Waiting>
      </div>
    );
  }
  if (turnOn.isPending) return <Waiting>Opening your private address</Waiting>;

  if (nameTaken) {
    const normalized = name.trim().toLowerCase();
    const ok = normalized !== '' && isValidPreviewLabel(normalized);
    return (
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (ok) turnOn.mutate(normalized);
        }}
      >
        <Small>
          Another computer of yours already uses the name {urls.effectiveTunnelName ?? urls.defaultTunnelName}. Give this one its own.
        </Small>
        <div className="flex items-center gap-1.5">
          <Field
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={`${urls.defaultTunnelName}-2`}
            aria-label="Name for this computer’s address"
            maxLength={MAX_LABEL_LENGTH}
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
            purpose="code"
            className="w-full max-w-[220px]"
          />
          <Button type="submit" variant="primary" size="sm" disabled={!ok}>Use it</Button>
        </div>
        {normalized !== '' && !ok && <Small className="text-destructive">Letters, numbers and hyphens only.</Small>}
      </form>
    );
  }

  const problem = turnOn.isError ? beamdErrorMessage(turnOn.error) : device.status === 'error' || device.status === 'unsupported' ? device.error : preview?.beamd.error?.message ?? null;
  return (
    <div className="flex flex-col gap-2.5">
      <Small>
        Your phone needs a private address for this computer, one that starts with https. Beamd gives it one, and only devices you pair can open it.
      </Small>
      {problem && <p role="alert" className="text-[11.5px] text-amber-600 dark:text-amber-500">{problem}</p>}
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={checking || device.status === 'starting'}
          onClick={() => {
            if (connected) return turnOn.mutate(null);
            carriedOn.current = false;
            void device.start();
          }}
        >
          {(checking || device.status === 'starting') && <Loader2 size={12} className="animate-spin" />}
          {connected ? 'Turn on my address' : 'Sign in to Beamd'}
        </Button>
        <span className="flex flex-wrap gap-x-3.5 text-[11.5px] text-muted-foreground">
          {onSameWifi && <Button type="button" variant="link" size="sm" onClick={onSameWifi}>Only on this Wi-Fi</Button>}
          <Button type="button" variant="link" size="sm" onClick={settings}>Use my own address</Button>
        </span>
      </div>
    </div>
  );
}

// ─── On the phone itself ──────────────────────────────────────

function HomeScreenRow() {
  const install = useWebAppInstall();
  if (install.installed) return <SetupRow id="phone" label="Phone" mark="done" hint="On your home screen" />;
  // Android offers it with one tap. An iPhone only does it from its own menu.
  if (install.canPrompt) {
    return (
      <SetupRow
        id="phone"
        label="Phone"
        mark={Smartphone}
        hint="Add to Home Screen"
        action="Add"
        onAction={() => void promptWebAppInstall().catch(() => toast.error('Your browser couldn’t add it. Use its menu instead.'))}
      />
    );
  }
  return <SetupRow id="phone" label="Phone" mark={Smartphone} hint="Add to Home Screen" action="Show how" body={() => <HomeScreenSteps secure={install.secure} />} />;
}

function HomeScreenSteps({ secure }: { secure: boolean }) {
  const apple = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-[12.5px] leading-relaxed text-foreground">
        {apple
          ? 'In Safari, tap Share, then Add to Home Screen. Keep Open as Web App on if it’s there.'
          : 'In Chrome, open the menu, then tap Install app or Add to Home screen.'}
      </p>
      <Small>
        {secure
          ? 'It opens like an app after that, and can send you notifications.'
          : 'Open Ri at its https address first, so the microphone and notifications work too.'}
      </Small>
    </div>
  );
}

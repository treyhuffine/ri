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
import { APP_NAME } from '@/constants/app';
import { useDevices, type DeviceView } from '@/hooks/use-devices';
import { makePairingLink, usePairingLink, type LinkPairing } from '@/hooks/use-pairing-link';
import { useConnectDevice, usePreviewSettings } from '@/hooks/use-preview';
import { useTouchFirst } from '@/hooks/use-touch-first';
import { beamdErrorCode, beamdErrorMessage } from '@/lib/api/beamd-error';
import { apiErrorText } from '@/lib/api/client';
import { settingsApi, type PairBaseUrls } from '@/lib/api/settings';
import { promptWebAppInstall, useWebAppInstall } from '@/lib/client/web-app-install';
import { pairingLink } from '@/lib/devices/pairing-link';
import { pairedPhone, securePhoneAddress } from '@/lib/devices/phone';
import { isValidPreviewLabel, MAX_LABEL_LENGTH } from '@/lib/preview/preview-name';
import { SetupRow, Small, Waiting } from './setup-row';
import { getSetup, setSetup, useSetup } from './setup-store';

const BASE_URL_KEY = ['settings', 'base-url'];
/** A phone this Ri hasn't met. It's in the list once it has signed in. */
const NEW_PHONE: LinkPairing['device'] = { id: null, name: 'My phone', kind: 'phone' };

/** Ri on a phone. Seen on a phone, it's already there, so it's about keeping it on the home screen. */
export function PhoneRow() {
  return useTouchFirst() ? <HomeScreenRow /> : <PairPhoneRow />;
}

// ─── From a computer: bring a phone in ────────────────────────

function PairPhoneRow() {
  const { open, pairing, phoneIn } = useSetup();
  const { data: devices = [], isPending: checking } = useDevices();
  const { paired, expired } = usePairingLink(pairing);
  const latest = paired ? { id: paired.id, app: !!pairing?.device.id } : phoneIn;
  const phone = devices.find((device) => device.id === latest?.id && isIn(device)) ?? pairedPhone(devices);
  const isOpen = open === 'phone';
  const waiting = !!pairing && !paired && !expired;

  // Used, so it's put away for good. If that phone is removed later, the way back in is a new one.
  const usedBy = paired?.id ?? null;
  useEffect(() => {
    if (usedBy) setSetup({ pairing: null, phoneIn: { id: usedBy, app: !!getSetup().pairing?.device.id } });
  }, [usedBy]);

  // It ran out with the line closed. The next one is made when it's opened.
  useEffect(() => {
    if (expired && !isOpen) setSetup({ pairing: null });
  }, [expired, isOpen]);

  return (
    <SetupRow
      id="phone"
      label="Phone"
      mark={phone ? 'done' : Smartphone}
      hint={
        isOpen && waiting
          ? pairing.device.id ? 'A code for its home screen app' : 'Scan this with your phone’s camera'
          : phone
            ? isOpen ? 'Paired' : `Paired. Add ${APP_NAME} to its home screen to open it like an app.`
            : `Reach ${APP_NAME} from anywhere`
      }
      action={phone ? 'Show how' : 'Set up'}
      body={() => {
        if (checking) return <Waiting>One moment</Waiting>;
        if (pairing && expired) return <CodeExpired device={pairing.device} />;
        if (phone && !waiting) return <PhoneIsIn phone={phone} again={phone.id === latest?.id && latest.app} />;
        return <PairPhone again={!!phone} />;
      }}
    />
  );
}

/** Still allowed in: not removed, and with a key that works. */
const isIn = (device: DeviceView) => device.status === 'active' && device.keys.some((key) => !key.revokedAt);

/** Where the code opens Ri: the private address, or this Wi-Fi if that's what they chose. */
function PairPhone({ again }: { again: boolean }) {
  const { data: urls, isError, refetch } = useQuery({ queryKey: BASE_URL_KEY, queryFn: () => settingsApi.getBaseUrls() });
  // A phone that's already in without a private address came in over Wi-Fi.
  const [sameWifi, setSameWifi] = useState(again);
  if (isError) return <Small>Couldn’t look up this computer’s address. <Button type="button" variant="link" size="sm" onClick={() => void refetch()}>Try again</Button></Small>;
  if (!urls) return <Waiting>One moment</Waiting>;
  const address = securePhoneAddress(urls.tunnel);
  if (address) return <PairCode base={address} />;
  if (sameWifi && urls.lan) return <PairCode base={urls.lan} onWifiOnly onBack={() => setSameWifi(false)} />;
  return <TurnOnAddress urls={urls} onSameWifi={urls.lan ? () => setSameWifi(true) : undefined} />;
}

/** Make a phone's code. The card shows it, and it's kept while the card is redrawn or closed. */
function useNewCode() {
  return useMutation({
    mutationFn: makePairingLink,
    onSuccess: (next) => {
      if (next.type === 'link') setSetup({ pairing: next });
    },
  });
}

function PairCode({ base, onWifiOnly = false, onBack }: { base: string; onWifiOnly?: boolean; onBack?: () => void }) {
  const { pairing } = useSetup();
  const make = useNewCode();
  const { mutate } = make;
  const asked = useRef(false);
  useEffect(() => {
    if (pairing || asked.current) return;
    asked.current = true;
    mutate(NEW_PHONE);
  }, [pairing, mutate]);

  if (make.isError) {
    return <Small>Couldn’t make a code: {apiErrorText(make.error)}. <Button type="button" variant="link" size="sm" onClick={() => mutate(NEW_PHONE)}>Try again</Button></Small>;
  }
  if (!pairing) return <Waiting>Making a code for your phone</Waiting>;
  const link = pairingLink(base, pairing.code);
  const until = new Date(pairing.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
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
        <p className="text-[12.5px] text-foreground">
          {!pairing.device.id
            ? `It opens ${APP_NAME}, already signed in.`
            : `Open ${APP_NAME} from your phone’s home screen, then ${onWifiOnly ? 'paste the link there' : 'scan this there or paste the link'}.`}
        </p>
        <Small>
          {onWifiOnly
            ? 'Your phone has to be on the same Wi-Fi as this computer. The microphone and notifications need a private address.'
            : !pairing.device.id && 'You can use it away from home too, and talk to it with the microphone.'}
          {' '}The code works once, until {until}.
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

function CodeExpired({ device }: { device: LinkPairing['device'] }) {
  return (
    <div className="flex flex-col items-start gap-2.5">
      <p role="status" className="text-[12.5px] text-foreground">That code has expired. A code works for 30 minutes, and your phone didn’t use this one.</p>
      <NewCode device={device}>Make a new code</NewCode>
    </div>
  );
}

/**
 * The phone signed in, so its code is spent and comes down. What's next is
 * the home screen, where an iPhone's app keeps a sign-in of its own, apart
 * from Safari's, and so needs one more link.
 */
function PhoneIsIn({ phone, again }: { phone: DeviceView; again: boolean }) {
  return (
    <div className="flex flex-col items-start gap-2.5">
      <p role="status" className="text-[12.5px] leading-relaxed text-foreground">
        {again
          ? 'The app on your home screen is signed in too.'
          : `Your phone is in. To open ${APP_NAME} like an app, add it to the home screen. In Safari, tap Share, then Add to Home Screen. In Chrome, it’s in the menu.`}
      </p>
      {!again && <Small>If it asks for a pairing link when you open it there, make another one here.</Small>}
      <NewCode device={phone}>Make another link</NewCode>
    </div>
  );
}

function NewCode({ device: { id, name, kind }, children }: { device: LinkPairing['device']; children: string }) {
  const make = useNewCode();
  return (
    <>
      <Button type="button" variant="secondary" size="sm" disabled={make.isPending} onClick={() => make.mutate({ id, name, kind })}>
        {make.isPending && <Loader2 size={12} className="animate-spin" />}
        {children}
      </Button>
      {make.isError && <Small className="text-destructive">Couldn’t make it: {apiErrorText(make.error)}. Try again.</Small>}
    </>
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

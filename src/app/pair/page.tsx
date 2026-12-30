'use client';
import { Callout } from '@/components/system/callout';

import { Field } from '@/components/system/field';
import { useViewportTier } from '@/hooks/use-viewport-tier';

import { Button } from '@/components/system/button';
import { createAppTRPCClient } from '@/lib/trpc/client';

import { QrScannerModal } from '@/components/auth/qr-scanner-modal';
import { APP_NAME, APP_SHORT_ID } from '@/constants/app';
import { ApiClient, apiErrorStatus, apiErrorText, getAuthToken, setAuthToken, syncSessionCookie } from '@/lib/api/client';
import { redeemPairingCode } from '@/lib/auth/pair-browser';
import { pairingFromFragment, pairingLink, readPairing, withFingerprint, type PairingSecret } from '@/lib/devices/pairing-link';
import { AlertCircle, Check, ChevronRight, KeyRound, Loader2, MonitorSmartphone, QrCode, Terminal } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Open Ri signed in, as a fresh load: requests this page's shell made before
 * it had a key end with the page, so none of their refusals reach the app.
 */
function openRi() {
  window.location.replace('/');
}

/** Throws unless Ri accepts this key. A refusal is the answer here, so it doesn't sign the browser out. */
async function checkKey(token: string) {
  const client = createAppTRPCClient({ transport: new ApiClient({ getToken: () => token, onUnauthorized: () => {} }) });
  await client.userState.list.query({});
}

const isRefusal = (error: unknown) => [400, 401, 403, 410].includes(apiErrorStatus(error) ?? 0);

/** Whether this browser is signed in already. Throws when Ri can't be asked. */
async function signedInAlready(): Promise<boolean> {
  const token = getAuthToken();
  if (!token) return false;
  try {
    await checkKey(token);
    return true;
  } catch (error) {
    if (isRefusal(error)) return false;
    throw error;
  }
}

/**
 * Where a browser signs in. A pairing link opens it with the link's code,
 * which it exchanges for this browser's key at once. Without one, a person
 * scans a link's QR code or pastes the link. A key itself is still taken,
 * after checking that Ri accepts it.
 *
 * A link works once, for the device it was made for. So opening one in a
 * browser that's already signed in only opens Ri, and the link stays unused:
 * that's someone trying the link on the computer that made it, or opening
 * one this browser already used.
 */
export default function PairPage() {
  const phone = useViewportTier() === 'phone';
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [value, setValue] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [status, setStatus] = useState<
    | { kind: 'idle' }
    | { kind: 'validating' }
    | { kind: 'ok' }
    | { kind: 'error'; source: 'value' | 'connection' | 'scan'; message: string }
  >({ kind: 'idle' });

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const signIn = useCallback(async (secret: PairingSecret, opened = false) => {
    setStatus({ kind: 'validating' });
    try {
      if (opened && (await signedInAlready())) {
        openRi();
        return;
      }
      let token: string;
      if ('code' in secret) {
        token = await redeemPairingCode(secret.code);
      } else {
        token = secret.token;
        await checkKey(token);
      }
      setAuthToken(token);
      // The cookie signs in what the browser loads on its own (<img>,
      // <audio>). It never rejects, and Ri works without it until the next load.
      await syncSessionCookie(token);
      setStatus({ kind: 'ok' });
      openRi();
    } catch (error) {
      const refused = isRefusal(error);
      setStatus({
        kind: 'error',
        source: refused ? 'value' : 'connection',
        message: !refused
          ? `Couldn't reach ${APP_NAME}. Check your connection and try again.`
          : 'code' in secret
            ? apiErrorText(error)
            : 'That key was rejected. It may have been removed or mistyped.',
      });
    }
  }, []);

  // A pairing link opened here, now or in a tab already on this page. The code
  // leaves the address at once. The link stays in the box in case Ri wasn't reached.
  useEffect(() => {
    const open = () => {
      const secret = pairingFromFragment(window.location.hash);
      if (!secret || !('code' in secret)) return;
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      setValue(pairingLink(window.location.origin, secret.fingerprint ? withFingerprint(secret.code, secret.fingerprint) : secret.code));
      void signIn(secret, true);
    };
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, [signIn]);

  const submit = useCallback(() => {
    if (!value.trim()) return;
    const secret = readPairing(value);
    if (!secret) {
      setStatus({ kind: 'error', source: 'value', message: "That isn't a pairing link." });
      return;
    }
    void signIn(secret);
  }, [value, signIn]);

  const handleQrDecoded = useCallback(
    (raw: string) => {
      setScannerOpen(false);
      const secret = readPairing(raw);
      if (!secret) {
        setStatus({
          kind: 'error',
          source: 'scan',
          message: `That QR code doesn't look like a ${APP_NAME} pairing code.`,
        });
        return;
      }
      setValue(raw);
      void signIn(secret);
    },
    [signIn],
  );

  const validating = status.kind === 'validating';

  return (
    <div data-slot="pairing" className="relative flex min-h-screen items-center justify-center bg-background px-6 py-10 overflow-hidden">
      <div className="relative z-10 w-full max-w-md space-y-8">
        <div className="flex flex-col items-center text-center space-y-3 animate-in fade-in slide-in-from-bottom-4 duration-700">
          <div data-slot="pairing-mark" className="mb-2 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-primary/20 to-primary/5 text-primary shadow-inner border border-primary/20 backdrop-blur-md">
            <MonitorSmartphone className="h-7 w-7" />
          </div>
          <p className="text-[11px] font-semibold text-primary/80">
            {APP_NAME}
          </p>
          <h1 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
            Device pairing
          </h1>
          <p className="text-sm text-muted-foreground/90 max-w-[280px] mx-auto leading-relaxed">
            Sign this browser in to your {APP_NAME} with a pairing link.
          </p>
        </div>

        <Callout padding="xl" shadow  className="animate-in fade-in slide-in-from-bottom-6 delay-150">
          <div className="space-y-6">
            <div className="space-y-3">
              <Field
                id="pairing-link"
                label={
                  <>
                    <KeyRound />
                    Pairing link
                  </>
                }
                error={
                  status.kind === 'error' && status.source === 'value' ? status.message : undefined
                }
                trailing={
                  <Button
                    type="button"
                    onClick={submit}
                    disabled={!value.trim() || validating}
                    variant="primary"
                    size={phone ? 'touch' : 'sm'}
                    className="inline-flex shrink-0 items-center gap-2"
                  >
                    {validating ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : status.kind === 'ok' ? (
                      <Check size={16} />
                    ) : (
                      'Connect'
                    )}
                  </Button>
                }
                size={phone ? 'touch' : 'md'}
                ref={inputRef}
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  if (status.kind !== 'idle') setStatus({ kind: 'idle' });
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submit();
                }}
                placeholder="Paste the link"
                disabled={validating}
                className="w-full"
                purpose="code"
              />

              {status.kind === 'error' && status.source !== 'value' && (
                <div role="alert" className="flex items-start gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive animate-in fade-in duration-300">
                  <AlertCircle size={16} className="mt-0.5 shrink-0" />
                  <p>{status.message}</p>
                </div>
              )}

              <Button
                type="button"
                onClick={() => {
                  if (status.kind !== 'idle') setStatus({ kind: 'idle' });
                  setScannerOpen(true);
                }}
                disabled={validating}
                variant="secondary"
                size={phone ? 'touch' : 'md'}
                className="w-full inline-flex items-center justify-center gap-2"
              >
                <QrCode size={16} />
                Scan QR code
              </Button>
            </div>

            <div data-slot="separator" className="h-px w-full bg-gradient-to-r from-transparent via-border to-transparent" />

            <div className="space-y-4 pt-2">
              <h2 className="text-sm font-medium text-foreground">Need a link?</h2>
              <Callout padding="lg"  >
                <p>
                  On a device where you use {APP_NAME}, open <strong className="text-foreground font-medium">Settings</strong>, then <strong className="text-foreground font-medium">Devices</strong>, and click <strong className="text-foreground font-medium">Add device</strong>. The link it makes works once, within 30 minutes.
                </p>
              </Callout>

              <details className="group [&_summary::-webkit-details-marker]:hidden">
                <summary data-native-action="ri-pairing-summary"  className="flex cursor-pointer select-none items-center justify-between rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground">
                  <span className="flex items-center gap-2">
                    <Terminal size={14} />
                    Use the host CLI instead
                  </span>
                  <ChevronRight size={14} className="transition-transform duration-200 group-open:rotate-90" />
                </summary>
                <div className="mt-2 space-y-3 px-2 text-xs text-muted-foreground animate-in slide-in-from-top-2 fade-in duration-300">
                  <div>
                    <p className="mb-1.5">On the host machine, run:</p>
                    <Callout as="span" padding="sm" purpose="code"  className="block">
                      {APP_SHORT_ID} pair
                    </Callout>
                  </div>
                  <div className="pt-1">
                    <p className="mb-1 text-[11px] text-muted-foreground/70">If pairing off-network for the first time, first set your URL:</p>
                    <Callout as="span" padding="xs" density="compact" purpose="code"  className="block">
                      {APP_SHORT_ID} pair --set-url &lt;url&gt;
                    </Callout>
                  </div>
                </div>
              </details>
            </div>
          </div>
        </Callout>
      </div>

      <QrScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDecoded={handleQrDecoded}
      />
    </div>
  );
}

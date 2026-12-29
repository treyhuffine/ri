'use client';
import { Field } from '@/components/system/field';

import { Button } from '@/components/system/button';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { apiErrorStatus, apiErrorText, getAuthToken, setAuthToken } from '@/lib/api/client';
import { redeemPairingCode } from '@/lib/auth/pair-browser';
import { readPairing } from '@/lib/devices/pairing-link';

/** Remembers a cookie sync tried in this tab, so a cookie the browser refuses can't loop the page. */
const TRIED_KEY = 'ri.oauth.cookie-sync';

async function signInWith(token: string): Promise<boolean> {
  const response = await fetch('/api/session', { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  return response.ok;
}

/**
 * Signs this browser in to Ri where the app's sign-in opened it, so the app's
 * request survives. A browser that already has Ri's token only needs its
 * cookie. Otherwise the owner pastes a pairing link from Add device, as on /pair.
 */
export function SignInToContinue({ client }: { client: string | null }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [pasted, setPasted] = useState('');
  const [state, setState] = useState<'checking' | 'idle' | 'busy'>('checking');
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const existing = getAuthToken();
    let tried = false;
    try { tried = sessionStorage.getItem(TRIED_KEY) === existing; } catch { /* storage off: try once */ }
    if (existing && !tried) {
      try { sessionStorage.setItem(TRIED_KEY, existing); } catch { /* ignore */ }
    }
    const attempt = existing && !tried ? signInWith(existing) : Promise.resolve(false);
    void attempt.then(ok => (ok ? router.refresh() : setState('idle')), () => setState('idle'));
  }, [router]);

  useEffect(() => { if (state === 'idle') inputRef.current?.focus(); }, [state]);

  if (state === 'checking') {
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 size={14} className="animate-spin" aria-hidden /> Checking this browser’s sign-in
      </p>
    );
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const secret = readPairing(pasted);
    if (!secret) { setProblem('That isn’t a pairing link or code.'); return; }
    setState('busy');
    const refuse = (why: string) => { setProblem(why); setState('idle'); };
    let token: string;
    if ('code' in secret) {
      try {
        token = await redeemPairingCode(secret.code);
      } catch (error) {
        refuse(apiErrorStatus(error) ? apiErrorText(error) : 'Couldn’t reach Ri. Check your connection and try again.');
        return;
      }
      // Kept before the cookie is tried: the code can't be used again, and the page signs in from this on its next load.
      setAuthToken(token);
    } else {
      token = secret.token;
    }
    const ok = await signInWith(token).catch(() => false);
    if (!ok) { refuse('That didn’t work. Make a new link with Add device.'); return; }
    setAuthToken(token);
    router.refresh();
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-1.5">
        <h1 className="text-lg font-semibold text-foreground">Sign in to Ri</h1>
        <p className="text-sm text-muted-foreground">
          {client ? `${client} wants to connect to your Ri.` : 'An app wants to connect to your Ri.'} This browser isn’t one of your Ri devices yet.
        </p>
      </div>
      <Field
        ref={inputRef}
        description={
          <>
            {' '}
            On a device where you use Ri, open Settings → Devices, choose Add device and create its
            pairing link. Copy the link and paste it here. It works once, and this browser then stays
            signed in to Ri.{' '}
          </>
        }
        messagePosition="before-control"
        errorPosition="after-control"
        value={pasted}
        onChange={(event) => {
          setPasted(event.target.value);
          setProblem(null);
        }}
        autoComplete="off"
        spellCheck={false}
        placeholder="Paste the link or its code"
        aria-label="Pairing link or code"
        error={problem ?? undefined}
        className="w-full"
        purpose="code"
      />
      <Button
        type="submit"
        disabled={!pasted.trim() || state === 'busy'}
        variant="primary"
        size="md"
        className="inline-flex w-full items-center justify-center gap-2"
      >
        {state === 'busy' && <Loader2 size={14} className="animate-spin" aria-hidden />} Continue
      </Button>
    </form>
  );
}

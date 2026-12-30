'use client';
import { useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/system/button';
import type { HarnessId } from '@/lib/harness/registry';

const never = () => () => {};

/** Whether the desktop app can install and sign in to this tool itself. */
export function useDesktopToolSetup(harness: HarnessId): boolean {
  const available = useSyncExternalStore(never, () => !!window.riDesktop?.setupHarness, () => false);
  return available && (harness === 'claude' || harness === 'codex');
}

/** Install and Sign in buttons, so nobody needs a terminal to get a coding tool. */
export function HarnessToolSetup({ harness, installed, onComplete }: { harness: HarnessId; installed: boolean; onComplete(): void }) {
  const available = useDesktopToolSetup(harness);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!available || (harness !== 'claude' && harness !== 'codex')) return null;
  const name = harness === 'claude' ? 'Claude Code' : 'Codex';
  return <div className="mt-3 space-y-2">
    <Button
      disabled={busy}
      onClick={async () => {
      setBusy(true); setError('');
      try { await window.riDesktop!.setupHarness!({ harness, action: installed ? 'login' : 'install' }); onComplete(); }
      catch (failure) { setError(failure instanceof Error ? failure.message : 'Setup did not finish. Try again.'); }
      finally { setBusy(false); }
    }}
      variant="secondary"
      size="md"
    >{busy ? (installed ? 'Finish signing in in your browser' : `Installing ${name}…`) : installed ? `Sign in to ${name}` : `Install ${name}`}</Button>
    <p className="text-xs text-muted-foreground">{installed ? 'Your browser opens to finish signing in. Keep Ri open until it finishes.' : 'Ri installs the coding tool for your account on this computer.'}</p>
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
  </div>;
}

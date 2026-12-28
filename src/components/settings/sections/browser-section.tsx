'use client';
import { Callout } from '@/components/system/callout';
import { Card } from '@/components/system/card';
import { ChoiceRow } from '@/components/system/choice-row';
import { StatusBadge } from '@/components/system/status-badge';

import { Field } from '@/components/system/field';

import { IconButton } from '@/components/system/icon-button';
import { Button } from '@/components/system/button';
import { Switch } from '@/components/ui/switch';
import { openBrowser } from '@/components/browser/show-browser';
import { useClientLocation } from '@/hooks/use-client-location';
import { HERE, hasNativeBrowser } from '@/hooks/use-native-browser';
import { apiErrorText } from '@/lib/api/client';
import { trpcClient } from '@/lib/trpc/client';
import { AlertCircle, CheckCircle2, Globe, LogIn, Power, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

interface DetectedBrowser {
  flavor: string;
  label: string;
  executablePath: string;
}

interface AuditEntry {
  ts: string;
  action: string;
  url?: string;
  kind?: string;
  detail?: string;
  blocked?: string;
}

interface BrowserStatus {
  enabled: boolean;
  open: boolean;
  config: {
    enabled: boolean;
    headlessDefault: boolean;
    chromiumPath: string | null;
    defaultProfile: string;
    detected: DetectedBrowser[];
  };
  audit: AuditEntry[];
}

/**
 * Agent browser settings: enable the capability, pick which installed browser
 * to drive, go to the Browser to sign in to sites, and see recent activity.
 * Config persists to the machine-local AuthConfig via `/api/browser`.
 */
export function BrowserSection() {
  const [status, setStatus] = useState<BrowserStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await trpcClient.browser.list.query({}));
      setError(null);
    } catch (e) {
      setError(apiErrorText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const patch = useCallback(
    async (body: { enabled?: boolean; chromiumPath?: string | null; defaultProfile?: string | null }) => {
      setBusy('patch');
      setError(null);
      try {
        setStatus(await trpcClient.browser.update.mutate({body: body}));
      } catch (e) {
        setError(apiErrorText(e));
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  const [profileInput, setProfileInput] = useState('');
  const configDefaultProfile = status?.config.defaultProfile;
  useEffect(() => {
    if (configDefaultProfile) setProfileInput(configDefaultProfile);
  }, [configDefaultProfile]);

  const saveProfile = useCallback(() => {
    const next = profileInput.trim();
    if (status && next && next !== status.config.defaultProfile && /^[a-zA-Z0-9_-]{1,64}$/.test(next)) {
      void patch({ defaultProfile: next });
    }
  }, [profileInput, status, patch]);

  const stop = useCallback(async () => {
    setBusy('stop');
    setError(null);
    try {
      await trpcClient.browser.create.mutate({body: { action: 'stop' }});
      await load();
    } catch (e) {
      setError(apiErrorText(e));
    } finally {
      setBusy(null);
    }
  }, [load]);
  // The app's own browser shares sign-ins only with agents on its computer.
  const atHome = useClientLocation().kind === 'host';

  if (loading) {
    return <p className="text-sm text-muted-foreground/60">Loading browser settings…</p>;
  }
  if (!status) {
    return (
      <p className="text-sm text-red-500">{error ?? 'Could not load browser settings.'}</p>
    );
  }

  const { config, enabled, open } = status;
  const detected = config.detected;
  const resolvedPath = config.chromiumPath ?? detected[0]?.executablePath ?? null;

  return (
    <div className="space-y-4">
      {error && (
        <Callout padding="sm" tone={"error"} className="flex items-center gap-2">
          <AlertCircle size={14} />
          {error}
        </Callout>
      )}

      {/* Master toggle */}
      <Card as="label" padding="md" className="flex cursor-pointer items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
            <Globe size={16} className="text-primary" />
          </div>
          <div>
            <p className="text-sm font-medium text-foreground">Agent browser</p>
            <p className="text-[11px] text-muted-foreground/60">
              Let your agents read and act on web pages. Sign in to a site once, and they&apos;re all signed in.
            </p>
          </div>
        </div>
        <Switch
          checked={enabled}
          disabled={busy !== null}
          onCheckedChange={(next) => patch({ enabled: next })}
          aria-label="Enable the agent browser"
        />
      </Card>

      {enabled && (
        <>
          {/* Browser picker */}
          <Card padding="md" >
            <p className="text-[11px] text-muted-foreground/60">Browser</p>
            {detected.length === 0 ? (
              <p className="mt-2 text-[12px] text-amber-500">
                No Chromium-family browser found. Install Chrome, Brave, Edge, or Chromium.
              </p>
            ) : (
              <div className="mt-2 space-y-1.5">
                {detected.map((b) => {
                  const active = b.executablePath === resolvedPath;
                  const isDefault = config.chromiumPath === null && detected[0]?.executablePath === b.executablePath;
                  return (
                    <ChoiceRow
                      key={b.executablePath}
                      onClick={() => patch({ chromiumPath: b.executablePath })}
                      disabled={busy !== null}

                      aria-pressed={active}
                      className={`flex w-full items-center justify-between text-left ${""}`}
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-foreground">
                          {b.label}
                          {isDefault && (
                            <StatusBadge className="ml-2">
                              Default
                            </StatusBadge>
                          )}
                        </p>
                        <p className="truncate text-[11px] text-muted-foreground/50">{b.executablePath}</p>
                      </div>
                      {active && <CheckCircle2 size={14} className="shrink-0 text-primary" />}
                    </ChoiceRow>
                  );
                })}
              </div>
            )}
          </Card>

          {/* Default profile */}
          <Card padding="md" >
            <p className="text-[11px] text-muted-foreground/60">Default profile</p>
            <p className="mt-1 text-[11px] text-muted-foreground/60">
              The browser you and your agents share. With another name, you all start signed out of everything. Letters, digits, underscore, or hyphen.
            </p>
            <Field
              value={profileInput}
              disabled={busy !== null}
              onChange={(e) => setProfileInput(e.target.value)}
              onBlur={saveProfile}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="mt-2 w-full"
              placeholder="agent"
              aria-label="Default browser profile name"
            />
          </Card>

          {/* Login + status */}
          <Card padding="md" >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span
                  className={`inline-block h-2 w-2 rounded-full ${open ? 'bg-emerald-500' : 'bg-muted-foreground/30'}`}
                />
                <p className="text-sm font-medium text-foreground">
                  {open ? 'Running' : 'Not running'}
                </p>
              </div>
              <IconButton
                onClick={() => void load()}
                label="Refresh status"
                variant="ghost"
                size="sm"
                focus="inside"
              >
                <RefreshCw size={13} />
              </IconButton>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground/60">
              Sign in to a site once, and all your agents are signed in. This browser is separate from
              the one you use every day.
            </p>
            <div className="mt-2.5 flex gap-2">
              <Button
                onClick={() => openBrowser(atHome && hasNativeBrowser() ? HERE : config.defaultProfile)}
                disabled={busy !== null || detected.length === 0}
                variant="primary"
                size="md"
                className="flex items-center gap-1.5"
              >
                <LogIn size={13} />
                Open Browser to sign in
              </Button>
              {open && (
                <Button
                  onClick={() => void stop()}
                  disabled={busy !== null}
                  variant="secondary"
                  size="md"
                  className="flex items-center gap-1.5"
                >
                  <Power size={13} />
                  {busy === 'stop' ? 'Stopping…' : 'Stop'}
                </Button>
              )}
            </div>
          </Card>

          {/* Recent activity */}
          {status.audit.length > 0 && (
            <Card padding="md" >
              <p className="text-[11px] text-muted-foreground/60">
                Recent activity
              </p>
              <ul className="mt-2 space-y-1">
                {status.audit
                  .slice(-8)
                  .reverse()
                  .map((e, i) => (
                    <li key={i} className="flex items-baseline gap-2 text-[11px] text-muted-foreground/70">
                      <span className="font-mono text-muted-foreground/40">
                        {new Date(e.ts).toLocaleTimeString()}
                      </span>
                      <span className="font-medium text-foreground/80">{e.action.replace('browser_', '')}</span>
                      {e.blocked && <span className="text-amber-500">blocked: {e.blocked}</span>}
                      {e.url && <span className="truncate text-muted-foreground/50">{e.url}</span>}
                    </li>
                  ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

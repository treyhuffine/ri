'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Check, Copy } from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { toast } from 'sonner';
import { HarnessToolSetup, useDesktopToolSetup } from '@/components/desktop/harness-tool-setup';
import { CursorCredentialPanel } from '@/components/settings/cursor-credential-panel';
import { HarnessIcon } from '@/components/settings/harness-connection-ui';
import { HarnessPermissionNotice } from '@/components/settings/harness-permission-notice';
import { OpenCodeProviderPanel } from '@/components/settings/opencode-provider-panel';
import { Button } from '@/components/system/button';
import { Callout } from '@/components/system/callout';
import { Card } from '@/components/system/card';
import { ChoiceRow } from '@/components/system/choice-row';
import { Checkbox } from '@/components/ui/checkbox';
import { setHarnessAuthentication } from '@/hooks/use-harness-connection';
import { useHarnessModels } from '@/hooks/use-harness-models';
import { apiErrorText } from '@/lib/api/client';
import { defaultModelFor } from '@/lib/harness/options';
import { harnessDefinition, type HarnessId } from '@/lib/harness/registry';
import { canVerifyHarness, hasSetupMethod, needsApiKeyConsent, paysItsProviders } from '@/lib/harness/setup-auth';
import type { HarnessAuthResponse } from '@/lib/server/operations/harness/auth';
import { trpcClient } from '@/lib/trpc/client';
import { Small, Waiting } from './setup-row';

/** How often to look again while someone installs or signs in somewhere else. */
const LOOK_AGAIN_MS = 4_000;

/** What signing in uses, for a tool that has its own account. */
const ACCOUNT: Record<HarnessId, string | null> = {
  claude: 'Claude account',
  codex: 'ChatGPT account',
  cursor: 'Cursor account',
  opencode: null,
  antigravity: 'Google account',
};

type Verify = { phase: 'idle' | 'running' | 'ok' } | { phase: 'failed'; error: string };

/**
 * One AI tool on its way to being what Ri runs on, showing only the step
 * it's at: install it, sign in, agree to pay per use when that's the only
 * way in, and one short request to be sure it answers. It notices each step
 * done elsewhere by itself, and a tool with a default model is used the
 * moment it answers. The others need a model picked first.
 */
export function HarnessSignIn({ harness, problem = null, onUse, onBack }: {
  harness: HarnessId;
  /** What was wrong when it was tried without asking. */
  problem?: string | null;
  onUse: (choice: { harness: HarnessId; model: string }) => Promise<void>;
  onBack: () => void;
}) {
  const qc = useQueryClient();
  const { name } = harnessDefinition(harness);
  const [report, setReport] = useState<HarnessAuthResponse | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [verify, setVerify] = useState<Verify>({ phase: 'idle' });
  /** Covers the test request and what's billed after it. */
  const [paysPerUse, setPaysPerUse] = useState(false);
  const [model, setModel] = useState(() => defaultModelFor(harness));
  const [using, setUsing] = useState(false);
  const [useError, setUseError] = useState<string | null>(null);

  // Late answers are dropped: only the newest look at the tool counts.
  const turn = useRef(0);
  useEffect(() => () => { turn.current++; }, []);

  // A real request can cost money, so it waits for the sign-in and the billing choice.
  const test = useCallback(async (mine: number, acceptsApiKeyBilling: boolean) => {
    setVerify({ phase: 'running' });
    try {
      const result = await trpcClient.harness.verifyPost.mutate({ body: { harness, acceptsApiKeyBilling } });
      if (turn.current !== mine) return;
      const after = result.authentication && setHarnessAuthentication(qc, harness, result.authentication);
      if (after) setReport(after);
      // The sign-in may change during the request. Only the last look counts.
      const ok = result.ok && !!after && canVerifyHarness(harness, after, acceptsApiKeyBilling);
      setVerify(ok ? { phase: 'ok' } : { phase: 'failed', error: result.errorMessage ?? 'It didn’t answer.' });
    } catch (err) {
      if (turn.current === mine) setVerify({ phase: 'failed', error: apiErrorText(err) });
    }
  }, [harness, qc]);

  const look = useCallback(async ({ quiet = false } = {}) => {
    const mine = ++turn.current;
    if (!quiet) {
      setReport(null);
      setCheckError(null);
      setPaysPerUse(false);
      setVerify({ phase: 'idle' });
      setUseError(null);
    }
    try {
      const answer = await trpcClient.harness.authPost.mutate({ body: { harness, fresh: true } });
      if (turn.current !== mine) return;
      const next = setHarnessAuthentication(qc, harness, answer);
      setReport(next);
      if (canVerifyHarness(harness, next, false)) await test(mine, false);
    } catch (err) {
      if (turn.current === mine && !quiet) setCheckError(apiErrorText(err));
    }
  }, [harness, qc, test]);

  const first = useEffectEvent(() => { void look(); });
  useEffect(() => first(), []);

  // Installing or signing in happens somewhere else, so keep looking.
  const waiting = !!report && (!report.binary.installed || report.authState === 'disconnected');
  useEffect(() => {
    if (!waiting) return;
    let busy = false;
    const again = async () => {
      if (busy || document.visibilityState === 'hidden') return;
      busy = true;
      await look({ quiet: true });
      busy = false;
    };
    const timer = setInterval(again, LOOK_AGAIN_MS);
    window.addEventListener('focus', again);
    return () => { clearInterval(timer); window.removeEventListener('focus', again); };
  }, [waiting, look]);

  const ready = verify.phase === 'ok' && !!model && !!report && canVerifyHarness(harness, report, paysPerUse);
  const use = async () => {
    setUsing(true);
    setUseError(null);
    try {
      await onUse({ harness, model });
    } catch (err) {
      setUseError(apiErrorText(err));
      setUsing(false);
    }
  };
  const picksModel = !defaultModelFor(harness);
  const applyNow = useEffectEvent(() => { void use(); });
  useEffect(() => {
    if (ready && !picksModel) applyNow();
  }, [ready, picksModel]);

  const signedOut = report?.binary.installed === true && report.authState === 'disconnected';
  const unsure = report?.binary.installed === true && (report.authState === 'unknown' || (report.authState === 'connected' && !hasSetupMethod(report)));
  const consent = !!report && report.authState === 'connected' && needsApiKeyConsent(harness, report);
  const viaProviders = !!report && paysItsProviders(report);
  const failure = checkError ?? useError ?? (verify.phase === 'failed' ? verify.error : null);
  const working = verify.phase === 'running' || using;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex min-h-7 items-center gap-2.5">
        <HarnessIcon id={harness} className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-foreground">{name}</span>
        <Button type="button" variant="ghost" size="sm" onClick={onBack}>Back</Button>
      </div>
      <HarnessPermissionNotice harness={harness} />

      {!report && !checkError && <Waiting>{`Checking ${name}`}</Waiting>}
      {report && !report.binary.installed && <InstallStep harness={harness} onDone={() => void look({ quiet: true })} />}
      {signedOut && <SignInStep harness={harness} onDone={() => void look({ quiet: true })} />}
      {unsure && (
        <Small>
          {report.authState === 'unknown'
            ? `I couldn’t tell whether ${name} is signed in.`
            : `${name} is signed in, but I couldn’t tell how that account is billed.`}
        </Small>
      )}
      {consent && (
        <>
          <Small>
            {viaProviders
              ? <>{name} uses the providers you connected in it, and some providers bill for every request. That starts with a short one now, to be sure it answers.</>
              : <>{name} would use an API key{report.apiKeyVar && <> (<code className="font-mono">{report.apiKeyVar}</code>)</>}, not a plan. Every request is billed to that key.</>}
          </Small>
          <label className="flex items-start gap-2 text-[12.5px] text-foreground">
            <Checkbox
              className="mt-0.5"
              checked={paysPerUse}
              disabled={verify.phase === 'running' || using}
              onCheckedChange={(checked) => {
                setPaysPerUse(checked === true);
                if (checked === true && verify.phase !== 'ok') void test(turn.current, true);
              }}
            />
            <span>{viaProviders ? 'Use my providers, and pay what they charge' : 'Pay per use with this key'}</span>
          </label>
        </>
      )}
      {harness === 'cursor' && report && <CursorCredentialPanel />}
      {harness === 'opencode' && report && <OpenCodeProviderPanel />}
      {working && <Waiting>{using ? `Setting up on ${name}` : `Making sure ${name} answers`}</Waiting>}
      {(failure || (problem && !report)) && <Callout as="p" role="alert" padding="sm" density="compact" tone="warning">{failure ?? problem}</Callout>}
      {(failure || unsure) && !working && (
        <div>
          <Button type="button" variant="secondary" size="sm" onClick={() => void (useError ? use() : look())}>Try again</Button>
        </div>
      )}
      {picksModel && verify.phase === 'ok' && !using && (
        <>
          <PickModel harness={harness} model={model} onPick={setModel} />
          <div className="flex justify-end">
            <Button type="button" variant="primary" size="sm" disabled={!ready} onClick={() => void use()}>Use {name}</Button>
          </div>
        </>
      )}
    </div>
  );
}

function InstallStep({ harness, onDone }: { harness: HarnessId; onDone: () => void }) {
  const { name, installHint, docsUrl } = harnessDefinition(harness);
  const inApp = useDesktopToolSetup(harness);
  if (inApp) return <HarnessToolSetup harness={harness} installed={false} onComplete={onDone} />;
  // Cursor's is a page to get it from, not a command.
  const command = /^Install /.test(installHint) ? null : installHint;
  return (
    <>
      <Small>
        {command
          ? <>Install {name} first. Run this in a terminal on the computer Ri runs on:</>
          : <>Install {name} first, on the computer Ri runs on. <a href={docsUrl} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-2">Get it here</a></>}
      </Small>
      {command && <CommandLine command={command} />}
      <Waiting>Waiting for it to be installed</Waiting>
    </>
  );
}

function SignInStep({ harness, onDone }: { harness: HarnessId; onDone: () => void }) {
  const { loginCommand, apiKeyVar } = harnessDefinition(harness);
  const account = ACCOUNT[harness];
  const inApp = useDesktopToolSetup(harness);
  if (inApp) return <HarnessToolSetup harness={harness} installed onComplete={onDone} />;
  if (!account || !loginCommand) return <Small>Connect one of the providers below.</Small>;
  return (
    <>
      <Small>Sign in with your {account}. Run this in a terminal on the computer Ri runs on, and it opens your browser:</Small>
      <CommandLine command={loginCommand} />
      <Waiting>Waiting for you to sign in</Waiting>
      {apiKeyVar && <Small>No plan? Set <code className="font-mono text-foreground/80">{apiKeyVar}</code> where Ri runs to pay per use instead.</Small>}
    </>
  );
}

/** For a tool that comes with no default model. The first one is picked to start with. */
function PickModel({ harness, model, onPick }: { harness: HarnessId; model: string; onPick: (id: string) => void }) {
  const { models, isLoading } = useHarnessModels(harness, { catalog: true });
  useEffect(() => {
    if (!model && models[0]) onPick(models[0].id);
  }, [model, models, onPick]);
  if (isLoading) return <Waiting>Looking up its models</Waiting>;
  if (models.length === 0) return <Small>It has no models yet. Connect a provider, then try again.</Small>;
  return (
    <div role="radiogroup" aria-label="Model" className="flex max-h-64 flex-col gap-1 overflow-y-auto">
      {models.map((option) => (
        <ChoiceRow key={option.id} role="radio" aria-checked={option.id === model} density="compact" onClick={() => onPick(option.id)} className="flex items-baseline gap-2 text-left">
          <span className="shrink-0 text-[12.5px] text-foreground">{option.label}</span>
          {option.hint && <span className="min-w-0 truncate text-[11.5px] text-muted-foreground">{option.hint}</span>}
        </ChoiceRow>
      ))}
    </div>
  );
}

function CommandLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Couldn’t copy it. Select it and copy it yourself.');
    }
  };
  return (
    <Card padding="sm">
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 font-mono text-[11.5px] break-all text-foreground select-all">{command}</code>
        <Button type="button" variant="secondary" size="sm" onClick={() => void copy()}>
          {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />} {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </Card>
  );
}

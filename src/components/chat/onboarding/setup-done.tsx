'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Check, Circle, Loader2 } from 'lucide-react';
import { StarterButton, useAppMainChatIntro, useEmptyChatActions, useFreshHome } from '@/components/chat/main-chat-intro';
import { Button } from '@/components/system/button';
import { Card } from '@/components/system/card';
import { voiceProgress } from '@/components/voice/voice-models';
import { useDevices } from '@/hooks/use-devices';
import { useCoordinatorName, useUserState } from '@/hooks/use-user-state';
import { useVoiceAccess } from '@/hooks/use-voice-input';
import { isDownloading, useVoiceProviders } from '@/hooks/use-voice-providers';
import { hasPairedPhone } from '@/lib/devices/phone';
import { canRetryImport, retryImport, useImportRun, type ImportRun } from './import-runner';
import { plural } from './project-selection';
import { importLabel, importProgressLabel } from './projects-row';
import { Says, Turn } from './setup-row';
import { setSetup } from './setup-store';

/**
 * The chat Start was pressed in, until it's used: the card folded to one
 * line that says what's still going on, and the question that gets someone
 * going. The next empty chat opens on the usual intro.
 */
export function SetupDone() {
  const qc = useQueryClient();
  const { data: userState } = useUserState();
  const freshHome = useFreshHome();
  const intro = useAppMainChatIntro(useCoordinatorName());
  const actions = useEmptyChatActions();
  const run = useImportRun();
  const voiceReady = !!useVoiceAccess()?.ready;
  const speech = useVoiceProviders().data?.providers.local.setup;
  const downloading = speech && isDownloading(speech) ? voiceProgress(speech) : null;
  const { data: devices } = useDevices();
  const busy = run?.status === 'looking' || run?.status === 'running';
  const failed = run?.status === 'failed';
  const name = userState?.name?.trim();

  return (
    <>
      <Card padding="none">
        <div className="flex items-center gap-2 py-1 pr-1.5 pl-3">
          {busy
            ? <Loader2 aria-hidden size={13} className="shrink-0 animate-spin text-muted-foreground" />
            : failed
              ? <Circle aria-hidden size={13} className="shrink-0 text-amber-600 dark:text-amber-400" />
              : <Check aria-hidden size={13} strokeWidth={2.5} className="shrink-0 text-emerald-600 dark:text-emerald-400" />}
          <span className="shrink-0 text-[11.5px] text-foreground">Set up</span>
          <span data-setup-summary className="gives-way min-w-0 flex-1 truncate text-[11.5px] text-muted-foreground">
            {setupSummary({ run, voiceReady, downloading, phone: hasPairedPhone(devices ?? []) })}
          </span>
          {canRetryImport(run) && <Button type="button" variant="ghost" size="sm" onClick={() => void retryImport(qc)}>Try again</Button>}
          <Button type="button" variant="ghost" size="sm" aria-label="Change setup" onClick={() => setSetup({ reopened: true, open: null })}>Change</Button>
        </div>
      </Card>
      <Turn>
        <Says>{closing({ name, freshHome, voiceReady })}</Says>
      </Turn>
      <div className="flex flex-wrap gap-1.5">
        {intro.starters.map((starter) => (
          <StarterButton key={starter.label} starter={starter} size="md" disabled={actions.disabled} onSend={actions.send} onDraft={actions.draft} />
        ))}
      </div>
    </>
  );
}

/** "12 projects, 140 of 397 chats in, voice ready". Empty when there's nothing to say past "Set up". */
export function setupSummary(input: { run: ImportRun | null; voiceReady: boolean; downloading: string | null; phone: boolean }): string {
  const parts = [
    input.run && importSummary(input.run),
    input.downloading ? `voice downloading, ${input.downloading}` : input.voiceReady ? 'voice ready' : null,
    input.phone ? 'phone paired' : null,
  ].filter((part): part is string => !!part);
  const text = parts.join(', ');
  return text && text[0]!.toUpperCase() + text.slice(1);
}

/** One line for the card's two, short enough for a phone. */
function importSummary(run: ImportRun): string {
  const progress = importProgressLabel(run);
  if (progress) return `${plural(run.projects.length, 'project')}, ${progress} in`;
  // What's missing comes first, since a phone cuts off the end.
  return canRetryImport(run) && run.missed ? `${plural(run.missed, 'chat')} left out, ${importLabel(run)}` : importLabel(run);
}

/** The last word: the first task for a Ri with none, and the microphone only when it works. */
export function closing({ name, freshHome, voiceReady }: { name?: string; freshHome: boolean; voiceReady: boolean }): string {
  const set = name ? `You’re set, ${name}.` : 'You’re set.';
  if (!freshHome) return `${set} Ask me anything below, or start with one of these.`;
  return `${set} What’s one thing you need to get done? ${voiceReady ? 'Type it, or tap the microphone and say it.' : 'Type it below.'}`;
}

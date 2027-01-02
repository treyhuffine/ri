import './fake-voice';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TipProvider } from '@/components/ui/tip';
import { WorkContext, type WorkActivity, type WorkNavigation } from '@/contexts/work-context';
import { trpc } from '@/lib/trpc/client';
import { ArtifactPreviewProvider } from '@/components/chat-ui/artifacts/artifact-preview-provider';
import { ExecutionComposer } from '@/components/executions/execution-composer';
import { QuickCaptureModal } from '@/components/dashboard/quick-capture-modal';
import { VoiceSection } from '@/components/settings/sections/voice-section';
import { Toaster } from '@/components/ui/sonner';

// The real chat composer and Quick Capture over the real voice hook. Only
// the outside world is played here: a microphone (an oscillator), a
// MediaRecorder, the browser's speech recognition, and the home's answers
// (provider status and user state, seeded in the cache). Transcription
// requests go to `/api/transcribe`, which the test holds and answers.
//
//   ?surface=composer|capture|settings  &model=<voice model id>|none  &autoSend=0|1  &working=1
//   &home=1: the test answers for the home, instead of the cache

const params = new URLSearchParams(location.search);
const surface = params.get('surface') ?? 'composer';
const model = params.get('model') ?? 'local/parakeet-tdt-0.6b-v3';
const autoSend = params.get('autoSend') !== '0';

// ─── The home ───────────────────────────────────────────────────
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
if (!params.has('home')) client.setQueryData(trpc.transcribe.status.queryKey({}), {
  providers: { local: { available: true, configured: true }, groq: { available: true, configured: true }, web: { available: true, configured: true } },
});
// An empty transcript, so messages sent before can be brought back.
client.setQueryData(['session', 'chat-voice', 'events'], []);
// Only the fields the voice controls read. The rest of the record doesn't matter here.
client.setQueryData(trpc.userState.list.queryKey({}), { voiceModel: model === 'none' ? null : model, voiceAutoSend: autoSend } as never);

const navigation: WorkNavigation = { openAgent() {}, openExecution() {}, openTask() {}, openNote() {}, goHome() {} };
const activity: WorkActivity = {
  activeSessionId: null, streamingSessionIds: new Set(), backgroundSessionIds: new Set(), pendingInputSessionIds: new Set(),
  setActiveExecutionId() {}, setSessionStreaming() {},
};

function Capture() {
  const [open, setOpen] = React.useState(true);
  React.useEffect(() => { window.voiceFixture.capture = setOpen; }, []);
  return <QuickCaptureModal open={open} onOpenChange={setOpen} />;
}
function Composer() {
  const [chat, setChat] = React.useState('chat-voice');
  React.useEffect(() => { window.voiceFixture.chat = setChat; }, []);
  return <ExecutionComposer
    sessionId={chat}
    autoFocus={false}
    permissionMode="auto_all"
    harness="claude"
    model="opus"
    effort="medium"
    isRunning={params.get('working') === '1'}
    onStop={() => {}}
    onSend={(text, opts) => {
      window.voiceFixture.sent.push({ text, viaVoice: opts?.viaVoice });
      if (window.voiceFixture.hold) return new Promise((_, refuse) => { window.voiceFixture.refuse = () => refuse(new Error('refused')); });
    }}
  />;
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}><TipProvider><WorkContext navigation={navigation} activity={activity}><ArtifactPreviewProvider>
    <main className="bg-background text-foreground" style={{ paddingTop: 120 }}>
      {/* Somewhere else to type, out of the layout's way. */}
      <input aria-label="Elsewhere" className="fixed top-0 left-0" />
      {surface === 'capture'
        ? <Capture />
        : surface === 'settings' ? <div className="p-4"><VoiceSection /></div>
        : <Composer />}
    </main>
    <Toaster />
  </ArtifactPreviewProvider></WorkContext></TipProvider></QueryClientProvider>,
);

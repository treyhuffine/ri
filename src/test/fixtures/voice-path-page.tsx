import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { TipProvider } from '@/components/ui/tip';
import { WorkContext, type WorkActivity, type WorkNavigation } from '@/contexts/work-context';
import { getQueryClient } from '@/lib/query/client';
import { trpc } from '@/lib/trpc/client';
import { ExecutionComposer } from '@/components/executions/execution-composer';
import { QuickCaptureModal } from '@/components/dashboard/quick-capture-modal';
import { ConnectedView } from '@/components/mcp-apps/view';

// The page of `voice-path.ts`: the real composer, Quick Capture and a connected app's screen, with the
// browser's own microphone, talking to the real Home side of voice. Only what
// was sent is noted here, since there's no chat to send it to.
//
//   ?surface=composer|capture|app  &model=<voice model id>  &autoSend=0|1  &chat=<id>

declare global { interface Window { voicePath: { sent: { text: string; viaVoice?: boolean }[]; chat(id: string): void } } }
const params = new URLSearchParams(location.search);
const client = getQueryClient();
client.setQueryData(trpc.userState.list.queryKey({}), { voiceModel: params.get('model'), voiceAutoSend: params.get('autoSend') !== '0' } as never);
client.setQueryDefaults(trpc.userState.list.queryKey({}), { staleTime: Infinity });

const navigation: WorkNavigation = { openAgent() {}, openExecution() {}, openTask() {}, openNote() {}, goHome() {} };
const activity: WorkActivity = {
  activeSessionId: null, streamingSessionIds: new Set(), backgroundSessionIds: new Set(), pendingInputSessionIds: new Set(),
  setActiveExecutionId() {}, setSessionStreaming() {},
};
function Page() {
  const [chat, setChat] = React.useState(params.get('chat') ?? 'chat-one');
  React.useEffect(() => { window.voicePath = { sent: window.voicePath?.sent ?? [], chat: setChat }; }, []);
  if (params.get('surface') === 'app') return <div className="flex h-[640px] flex-col"><ConnectedView captureId="capture-1" expanded /></div>;
  return params.get('surface') === 'capture'
    ? <QuickCaptureModal open onOpenChange={() => {}} />
    : <ExecutionComposer sessionId={chat} autoFocus={false} permissionMode="auto_all" harness="claude" model="opus" effort="medium" onSend={(text, opts) => { window.voicePath.sent.push({ text, viaVoice: opts?.viaVoice }); }} />;
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}><TipProvider><WorkContext navigation={navigation} activity={activity}>
    <main className="bg-background text-foreground" style={{ paddingTop: 120 }}><Page /></main>
  </WorkContext></TipProvider></QueryClientProvider>,
);

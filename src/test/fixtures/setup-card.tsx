import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EmptyChatActionsContext } from '@/components/chat/main-chat-intro';
import { useResumeImport } from '@/components/chat/onboarding/import-runner';
import { MainChatOnboarding } from '@/components/chat/onboarding/main-chat-onboarding';
import { TipProvider } from '@/components/ui/tip';
import { Toaster } from '@/components/ui/sonner';
import { useMainChat } from '@/hooks/use-main-chat';

// The empty main chat of a new Ri, as the chat panel draws it: redrawn from
// nothing whenever the chat it's in is replaced. The test plays the home.
//   ?theme=dark

function Chat() {
  const { data } = useMainChat(null);
  const id = data?.session?.id ?? 'none';
  const [sent, setSent] = useState<string[]>([]);
  useResumeImport();
  return (
    <EmptyChatActionsContext.Provider value={{ send: (text) => setSent((all) => [...all, text]), draft: (text) => setSent((all) => [...all, `draft: ${text}`]), disabled: false }}>
      <main data-chat={id} className="flex h-dvh flex-col bg-[var(--pane)] text-foreground">
        <MainChatOnboarding key={id} />
        <textarea aria-label="Message" className="h-20 shrink-0 border-t border-border" />
        <output data-sent hidden>{sent.join('|')}</output>
      </main>
    </EmptyChatActionsContext.Provider>
  );
}

document.documentElement.classList.toggle('dark', new URLSearchParams(location.search).get('theme') === 'dark');
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
// What the home's live event does when a device changes.
Object.assign(window, { deviceUpdated: () => void client.invalidateQueries({ queryKey: ['devices'] }) });
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <TipProvider><Chat /><Toaster /></TipProvider>
  </QueryClientProvider>,
);

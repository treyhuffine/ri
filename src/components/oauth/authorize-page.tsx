/**
 * Where an app's "Connect" lands (docs/mcp-oauth.md). ChatGPT, Claude or
 * another MCP client opens this page in the owner's browser. It signs the
 * browser in if it has to, names the app and what it could do, and sends the
 * owner's Allow or Cancel back to the app through `/api/oauth/authorize`.
 */
import type { ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import { Card } from '@/components/system/card';
import { APP_NAME } from '@/constants/app';
import { AiClientLogo } from '@/components/settings/ai-client-logo';
import type { AuthorizeView } from '@/lib/oauth/authorize-view';
import { ConsentButtons } from './consent-buttons';
import { HubConsent } from './hub-consent';
import { SignInToContinue } from './sign-in';

const CAN = [
  'Search and read your tasks, notes and areas',
  'Add and change tasks, notes and areas, and start, finish or archive tasks',
  'See today’s deck and change its order',
  'Add thoughts to your Stream for Rye to sort',
  'Show you your calendar, Stream and scratchpad in Ri’s view, and save what you write in the scratchpad',
];

function Shell({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
      <Card padding="xl" shadow className="w-full max-w-sm">{children}</Card>
    </main>
  );
}

function Problem({ title, message, back }: { title: string; message: string; back?: string }) {
  return (
    <Shell>
      <div className="space-y-2">
        <h1 className="text-lg font-semibold text-foreground">{title}</h1>
        <p className="text-sm text-muted-foreground">{message}</p>
        <p className="text-xs text-muted-foreground">Nothing was connected. {back ? 'Tell the app, or close this tab and try again from it.' : 'Close this tab and try again from the app.'}</p>
        {back && (
          <a href={back} className="inline-block pt-1 text-sm font-medium text-foreground underline underline-offset-2">
            Return to {returnHost(back)}
          </a>
        )}
      </div>
    </Shell>
  );
}

function returnHost(location: string): string {
  const url = new URL(location);
  return url.protocol === 'https:' ? url.hostname : url.protocol === 'http:' ? 'the app on this computer' : 'the app';
}

export function AuthorizePage({ view }: { view: AuthorizeView }) {
  if (view.show === 'problem') return <Problem {...view} />;
  if (view.show === 'sign-in') return <Shell><SignInToContinue client={view.client} /></Shell>;
  if (view.show === 'hub') return <Shell><HubConsent view={view} /></Shell>;
  const { copy } = view;

  return (
    <Shell>
      <form method="post" action={view.action} className="space-y-5">
        {view.fields.map(([field, value]) => <input key={field} type="hidden" name={field} value={value} />)}
        <div className="flex items-center gap-2">
          <AiClientLogo id={view.logo} size={16} />
          <span aria-hidden className="h-px w-5 bg-border" />
          <AiClientLogo id="ri" size={16} />
        </div>
        <div className="space-y-1">
          <h1 className="text-lg font-semibold leading-snug text-foreground">Connect {copy.name} to your Ri</h1>
          <p className="text-xs text-muted-foreground">{copy.origin}</p>
        </div>
        <div className="space-y-2">
          <p className="text-sm text-foreground">It will be able to:</p>
          <ul className="space-y-1.5">
            {CAN.map(item => (
              <li key={item} className="flex gap-2 text-sm text-foreground">
                <Check size={14} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden /> {item}
              </li>
            ))}
            <li className="flex gap-2 text-sm text-muted-foreground">
              <X size={14} className="mt-0.5 shrink-0" aria-hidden /> Not your chats, files or settings, and it can’t start agents
            </li>
          </ul>
        </div>
        <p className="text-xs text-muted-foreground">
          {copy.destination} Disconnect it any time in Settings → {APP_NAME} in other agents.
        </p>
        <ConsentButtons />
        <p className="text-center text-[11px] text-muted-foreground/70">{view.host}</p>
      </form>
    </Shell>
  );
}

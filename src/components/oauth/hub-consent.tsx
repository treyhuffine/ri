/**
 * The hub's consent screen (docs/personal-apps.md "The hub"): a personal app asks to use the
 * person's accounts through Ri. The person chooses which accounts, which tools on each, and which
 * of Ri's own services. What Ri enforces is that choice, stated on its own. The app's account of
 * what it's for is shown apart, as its own words, and promises nothing.
 */
import { AppWindow, Info } from 'lucide-react';
import { Card } from '@/components/system/card';
import { APP_NAME } from '@/constants/app';
import type { AuthorizeView } from '@/lib/oauth/authorize-view';
import { ConsentButtons } from './consent-buttons';

export function HubConsent({ view }: { view: Extract<AuthorizeView, { show: 'hub' }> }) {
  const { name, runsAt, origin, purpose, options } = view;
  return (
    <form method="post" action={view.action} className="space-y-5">
      {view.fields.map(([field, value]) => <input key={field} type="hidden" name={field} value={value} />)}
      <div className="flex items-center gap-2 text-muted-foreground"><AppWindow size={16} aria-hidden /><span className="text-xs">An app wants your accounts</span></div>
      <div className="space-y-1">
        <h1 className="text-lg font-semibold leading-snug text-foreground">Let {name} use your accounts through {APP_NAME}?</h1>
        <p className="text-xs text-muted-foreground">{runsAt ? `${name} runs at ${runsAt}. ` : ''}{origin}.</p>
      </div>

      {purpose && (
        <Card padding="md" className="space-y-1">
          <p className="flex items-center gap-1.5 text-xs font-medium text-foreground"><Info size={13} aria-hidden />What {name} says it&apos;s for</p>
          <p className="text-sm text-foreground">“{purpose}”</p>
          <p className="text-[11px] text-muted-foreground">This is the app&apos;s own description. {APP_NAME} doesn&apos;t enforce it. What {APP_NAME} enforces is what you choose below.</p>
        </Card>
      )}

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-foreground">What {name} can reach</legend>
        <p className="text-[11px] text-muted-foreground">Only the accounts and tools you tick. Anything that reaches other people, like sending an email, posting, sharing, inviting or paying, asks you every time. Other changes follow your usual settings.</p>
        {options.accounts.length === 0 && <p className="text-xs text-muted-foreground">You haven&apos;t connected any accounts to {APP_NAME} yet.</p>}
        {options.accounts.map((account) => {
          const asked = account.tools.filter((tool) => tool.requested);
          return (
            <details key={`${account.connectionId}:${account.toolkitId}`} open={asked.length > 0} className="rounded-md border border-border">
              <summary className="cursor-pointer px-3 py-2 text-sm">
                <span className="font-medium">{account.service}</span> <span className="text-muted-foreground">· {account.account}</span>
                {asked.length > 0 && <span className="ml-1 text-[11px] text-muted-foreground">({asked.length} asked for)</span>}
              </summary>
              <ul className="max-h-56 space-y-1 overflow-y-auto border-t border-border px-3 py-2">
                {account.tools.map((tool) => (
                  <li key={tool.name}>
                    <label className="flex items-start gap-2 text-xs">
                      <input type="checkbox" data-slot="consent-checkbox" name={`tool:${account.connectionId}`} value={tool.name} defaultChecked={tool.requested} className="mt-0.5" />
                      <span><span className="font-mono text-[11px] text-foreground">{tool.name}</span>{tool.asks && <span className="text-muted-foreground"> · changes things, so it asks you each time</span>}
                        <span className="block text-muted-foreground">{tool.description}</span></span>
                    </label>
                  </li>
                ))}
              </ul>
            </details>
          );
        })}
      </fieldset>

      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium text-foreground">{APP_NAME}&apos;s own services</legend>
        {options.services.map((service) => (
          <label key={service.name} className="flex items-start gap-2 text-xs">
            <input type="checkbox" data-slot="consent-checkbox" name="service" value={service.name} defaultChecked={service.requested} className="mt-0.5" />
            <span className="text-foreground">{service.description}</span>
          </label>
        ))}
      </fieldset>

      <p className="text-xs text-muted-foreground">
        {name} never gets your passwords or your accounts&apos; own keys, only a token for {APP_NAME} that expires. Change or turn off its access any time on its page in {APP_NAME}.
      </p>
      <ConsentButtons />
      <p className="text-center text-[11px] text-muted-foreground/70">{view.host}</p>
    </form>
  );
}

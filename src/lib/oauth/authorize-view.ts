/**
 * What an app's "Connect" page shows (docs/mcp-oauth.md): a sign-in, the app
 * and what it could do, or why it can't connect. The Home works it out for
 * each request and puts it in the page (`src/service/interface.ts`), which
 * draws it (`src/components/oauth/authorize-page.tsx`).
 */
import { aiClient, type AiClientLogoId } from '@/lib/external-ai/client-config';
import { isTeamAuthority } from '@/lib/home/authority';
import { hubConsentFor } from '@/lib/integrations/hub/consent';
import type { HubConsentOptions } from '@/lib/integrations/hub/grant';
import { clientLabel } from './clients';
import { AUTHORIZE_FIELDS, consentCopy, consentFields, signedIn, type ConsentCopy } from './consent';
import { checkAuthorizeRequest } from './flow';
import { issuerFor, OAUTH_PATHS } from './issuer';

/** What the form of either request carries back. */
interface Asking {
  /** Where the form goes. */
  action: string;
  /** The form's hidden fields. */
  fields: Array<[string, string]>;
  /** The address this Ri is open at, as the page names it. */
  host: string;
}

export type AuthorizeView =
  | { show: 'problem'; title: string; message: string; back?: string }
  | { show: 'sign-in'; client: string | null }
  | ({ show: 'client'; logo: AiClientLogoId; copy: ConsentCopy } & Asking)
  /** A personal app asking for the person's accounts through the hub (docs/personal-apps.md). */
  | ({ show: 'hub'; name: string; runsAt: string | null; origin: string; purpose: string | null; options: HubConsentOptions } & Asking);

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try { return new URL(url).host; } catch { return null; }
}

export async function authorizeView(asked: URLSearchParams, headers: Pick<Headers, 'get'>): Promise<AuthorizeView> {
  const params = new URLSearchParams();
  // A field sent twice isn't one Ri can trust, so it counts as not sent.
  for (const field of AUTHORIZE_FIELDS) {
    const values = asked.getAll(field);
    if (values.length === 1) params.set(field, values[0]);
  }
  let team: boolean;
  try { team = isTeamAuthority(); } catch { team = true; }
  if (team) return { show: 'problem', title: 'This is a team’s Ri', message: 'A team connects AI clients from its own settings, with each member’s key.' };

  if (!signedIn(headers)) return { show: 'sign-in', client: clientLabel(params.get('client_id')) };

  const issuer = issuerFor(headers, `http://${headers.get('host') ?? 'localhost'}/`);
  const check = await checkAuthorizeRequest(params, issuer);
  if (check.kind === 'fatal') return { show: 'problem', title: 'This app can’t connect', message: check.message };
  // Shown, never redirected unasked: anyone can register a client (docs/mcp-oauth.md, "Security").
  if (check.kind === 'redirect') return { show: 'problem', title: 'This app’s request can’t be used', message: check.description, back: check.location };

  const { request } = check;
  const copy = consentCopy(request);
  const asking: Asking = { action: OAUTH_PATHS.decide, fields: consentFields(params, request), host: new URL(issuer).host };
  if (request.audience === 'hub') {
    const { name, clientUri, purpose } = request.client;
    return { show: 'hub', name, runsAt: hostOf(clientUri), origin: copy.origin, purpose: purpose ?? null, options: await hubConsentFor(request), ...asking };
  }
  return { show: 'client', logo: aiClient(request.kind).logo, copy, ...asking };
}

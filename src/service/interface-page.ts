/**
 * What the Home draws itself, without an interface (docs/vite-interface.md):
 * the `/interface` page, the answer to a wrong address, and the message a page
 * shows when its interface can't start. All have to work with no build and no stylesheet, so the few colors
 * and sizes they need from `src/styles/theme.css` and the Button are here.
 */
import { APP_NAME } from '@/constants/app';
import { FAILED_ATTRIBUTE, START_HELP_ID, STARTED_ATTRIBUTE } from '@/interface/page-context';
import { APPEARANCE_SCRIPT } from '@/lib/client/appearance-script';
import type { InterfaceChoice } from './own-interface';

export const CHOICE_PATH = '/interface';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ESCAPES[character]);

/** The app's page color until it starts. Without it a dark page is white while its stylesheet is on the way, or never comes. */
export const PAGE_COLOR = `<style>html:not([${STARTED_ATTRIBUTE}]){background:oklch(.999 0 0);color-scheme:light}html.dark:not([${STARTED_ATTRIBUTE}]){background:oklch(.183 .0028 264);color-scheme:dark}</style>`;

const LOOK = `<style>
.ri-plain{--ink:oklch(.21 .0056 264);--quiet:oklch(.52 .0056 264);--pane:oklch(1 0 0);--line:oklch(.2 .01 264/.1);--track:oklch(.2 .01 264/.055);--press:oklch(.2 .01 264/.1);--on-ink:oklch(.99 0 0);--danger:oklch(.56 .19 25);color:var(--ink);font:13px/1.5 -apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI Variable Text','Segoe UI',system-ui,Inter,sans-serif}
.dark .ri-plain{--ink:oklch(.955 .003 264);--quiet:oklch(.68 .004 264);--pane:oklch(.205 .003 264);--line:oklch(1 0 0/.09);--track:oklch(1 0 0/.055);--press:oklch(1 0 0/.1);--on-ink:oklch(.17 .003 264);--danger:oklch(.7 .17 24)}
.ri-plain[hidden]{display:none}
.ri-plain .button{display:inline-flex;align-items:center;flex-shrink:0;height:28px;padding:0 11px;border:0;border-radius:999px;background:var(--track);color:var(--ink);font-family:inherit;font-size:12.5px;font-weight:500;line-height:1;text-decoration:none;white-space:nowrap;cursor:pointer}
.ri-plain .button:hover{background:var(--press)}
.ri-plain .button.main{background:var(--ink);color:var(--on-ink)}
[data-control-shape=rect] .ri-plain .button{border-radius:8px}
@media(pointer:coarse){.ri-plain .button{height:40px;padding:0 16px;font-size:15px}}
</style>`;

/** Shown when the interface failed to load or stopped, or is slow to start. In the page, not in the interface. */
export const START_HELP = `${LOOK}<div id="${START_HELP_ID}" class="ri-plain" role="alert" hidden style="position:fixed;inset:auto 0 max(16px,env(safe-area-inset-bottom));z-index:2147483647;pointer-events:none">
<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;width:fit-content;max-width:calc(100% - 32px);box-sizing:border-box;margin:0 auto;padding:10px 10px 10px 16px;border-radius:16px;background:var(--pane);box-shadow:0 0 0 1px var(--line),0 18px 44px -14px rgb(0 0 0/.4);pointer-events:auto"><span style="margin-right:8px">${APP_NAME} couldn’t open this page yet.</span><span style="display:flex;gap:8px"><a class="button main" href="">Try again</a><a class="button" href="${CHOICE_PATH}">Choose interface</a></span></div></div>
<script>(function(){var page=document.documentElement,help=document.getElementById('${START_HELP_ID}');if(page.hasAttribute('${FAILED_ATTRIBUTE}'))help.hidden=false;setTimeout(function(){if(!page.hasAttribute('${STARTED_ATTRIBUTE}'))help.hidden=false},20000)})()</script>`;

export interface Choices {
  /** `standard`, or the id of a version of the owner's own. */
  now: string;
  own: InterfaceChoice[];
  /** A folder to add, from the link `pnpm interface:dev` prints. */
  adding: { folder: string; problem?: string } | null;
}

/** A page of the Home's own, in the app's look, for when there's no interface to draw one. */
const plainPage = (title: string, main: string) => `<!DOCTYPE html><html lang="en" class="dark"><head><meta charset="utf-8"><script>${APPEARANCE_SCRIPT}</script>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>${title} · ${APP_NAME}</title><link rel="icon" href="/icon.svg" type="image/svg+xml">
${LOOK}<style>html{background:oklch(.985 .0012 264);color-scheme:light}html.dark{background:oklch(.145 .0028 264);color-scheme:dark}body{margin:0}
main{box-sizing:border-box;max-width:29rem;margin:0 auto;padding:max(12vh,env(safe-area-inset-top)) 16px max(32px,env(safe-area-inset-bottom))}
img{display:block;width:36px;height:36px;border-radius:9px}h1{margin:16px 0 2px;font-size:18px;line-height:1.3;font-weight:600}p{margin:0;color:var(--quiet)}
ul{margin:20px 0 0;padding:0;list-style:none;border:1px solid var(--line);border-radius:12px;background:var(--pane)}li{display:flex;align-items:center;gap:12px;padding:12px 12px 12px 16px}li+li{border-top:1px solid var(--line)}
li>div{flex:1;min-width:0}strong{display:block;font-weight:500}li span{display:block;color:var(--quiet);font-size:12px}code{display:block;font:11px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}form{margin:0}</style></head>
<body class="ri-plain"><main><img src="/icon.svg" alt=""><h1>${title}</h1>${main}<p style="margin-top:20px"><a class="button" href="/">Open ${APP_NAME}</a></p></main></body></html>`;

/** What a wrong address gets. */
export const missingPage = () => plainPage('Page not found', '<p>Nothing is at this address. It may have moved, or the link may be wrong.</p>');

/** A checkout nobody has built yet. An installed Ri always has its screens. */
export const unbuiltPage = () => plainPage('The screens aren’t built yet', `<p>Run this in ${APP_NAME}’s folder, then load this page again.</p><p><code>pnpm interface:build</code></p>`);

/**
 * The way back when an interface can't show Settings, and where a link to a new
 * version leads. Nothing here needs an interface, or a script.
 */
export function choicePage({ now, own, adding }: Choices): string {
  const row = (name: string, about: string, field: string, value: string, main = false) => `<li><div><strong>${escapeHtml(name)}</strong><span>${about}</span></div>${
    field === 'use' && value === now ? '<span>In use</span>' : `<form method="post"><input type="hidden" name="${field}" value="${escapeHtml(value)}"><button class="button${main ? ' main' : ''}">Use</button></form>`}</li>`;
  const added = adding && `<ul>${row(adding.folder.split(/[\\/]/).filter(Boolean).at(-1) ?? adding.folder, `<code>${escapeHtml(adding.folder)}</code>${
    adding.problem ? `<span role="alert" style="color:var(--danger)">${escapeHtml(adding.problem)}</span>` : 'Your own version. It runs as you, so use code you trust.'}`, 'add', adding.folder, true)}</ul>`;
  return plainPage('Choose an interface', `<p>For this browser only. Your chats, tasks, and notes stay the same.</p>
${added ?? ''}<ul>${row('Standard', `${APP_NAME}’s own screens.`, 'use', 'standard')}${
  own.map(({ id, name, folder, about }) => row(name, `<code>${escapeHtml(folder)}</code>${escapeHtml(about)}`, 'use', id)).join('')}</ul>`);
}

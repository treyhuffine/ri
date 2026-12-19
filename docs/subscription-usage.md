# Subscription usage

The top bar's gauge icon opens Usage, showing account allowances reported by subscription harnesses. The trigger has no visible text label, so it does not read as a heading for neighboring status indicators. Its accessible name and the card heading identify it as Usage. Each independent allowance keeps its own percentage and reset time. Usage is shared by chats on the same home and account. A connected device can use a different login, so its allowances do not appear here.

Each provider past a threshold that's on appears beside Usage as a compact stack with a 12px brand mark above a 10px percentage. The connected buttons toggle independently. `>0%` is off by default and shows a quiet badge as soon as there is positive measured usage. Usage below 1% displays as `<1%`. The default thresholds are 50% (quiet), 80% (amber) and 90% (red). The badge appears at the lowest enabled threshold and takes the color of the highest enabled one it has reached. With 80% off, a badge stays quiet from 50% until 90%. Confirmed enforcement shows in red when any option is on. Turning every option off hides the badges. The badge represents the fullest current allowance, with confirmed enforcement taking priority. The card's bars always use the fixed colors (blue, amber from 80%, red from 90%). The card names the affected window, including model-specific windows. Independent percentages are never combined.

On the phone the same control sits in the top bar beside Search at touch size (`RateLimitsPill variant="phone"`) and is always one 40px button, however many providers report. Below the thresholds that are on it is the gauge alone. Past one, the gauge gives way to a ring on the button's edge in the controls' shape (`UsageRings`), shared by every provider past a threshold: each takes an equal arc (5% of the ring between arcs), filled to that provider's most urgent allowance (the same row as its badge) in the badge's tone color, with its brand mark just inside its arc. Arcs run clockwise from the top, most urgent first (`byUrgency`: confirmed enforcement, then the fullest window). One provider has the whole ring and a 16px mark in the middle, two take the right and left halves with 13px marks, three take thirds with 11px marks (sizes set through `--control-icon`, since the button family sizes every svg in it). Percentages stay in the card and the accessible name, where every provider is listed. Independent allowances are never combined. A capsule with a ring per provider was clearer but cost Search about 44px per extra plan, and a single worst ring with a count hid which agents the others were (compared 2026-12-03).

The Codex mark uses the same blue-purple brand color as the model selector in both themes, resolved from the shared harness logo data. Near-black brand marks use the theme foreground. A provider blocking without a measured percentage shows an exclamation instead of an invented percentage. Optional extra usage and credit balances do not independently trigger warnings. A full allowance is distinct from confirmed blocking because credits may allow work to continue.

Ri uses Agentex's `readRateLimits` for Claude Code, Codex and Antigravity. With Antigravity CLI 1.1.11 or later, Agentex reads each model group's five-hour and weekly allowances and reset times through the CLI's local `/usage` command. [Agentex telemetry guide](https://github.com/treyhuffine/agentex/blob/main/packages/agent/docs/telemetry.md#read-account-capacity-without-a-session)

## Refresh behavior

- `useHarnessRateLimits` reads the cached snapshot every two minutes while the page is visible. It refreshes immediately when the page becomes visible again. Hidden pages do not poll.
- A stale snapshot requests a sessionless provider read. The server shares in-flight work and enforces a two-minute cooldown per harness across tabs, including failed attempts. A recent chat observation also satisfies that cooldown.
- `recordRateLimits` publishes `rate_limits_updated` through the existing page stream. The client coalesces a burst into one cache refresh. Usage does not open a separate stream or scan transcripts.
- The local runner reports account telemetry through its optional sink observer. The Home's sink records and publishes it. Device journals omit that observer, so another device's account limits are not forwarded to this Home and workers do not import its realtime bus.
- Opening Usage enables reads even with every option off. Turning every option off and closing the card stops that client's polling.
- Reads start no conversation and consume no model prompt. Provider failures retain the last reported values in both the card and the top bar. Report age never hides a warning, including when a reset time is missing or invalid. The card keeps the report's age visible.
- A timer clears a badge when its allowance's known reset passes, without waiting for another provider read. Previously confirmed enforcement with a past reset cannot keep a warning visible. Otherwise, the warning follows the latest reported value and the person's enabled thresholds.

## Sign-in warning

`HarnessSignInPill` sits beside Usage in the desktop and phone top bars. It uses the existing `useHarnessConnections` auth reports and cache keys, independently of the usage telemetry and its thresholds. Only an installed harness with connection status `none` contributes a warning. Missing binaries, initial reads, failed reads without a previous report, subscription, API-key, Bedrock and configured upstream connections do not. A failed usage read never implies a logout.

The warning is one amber chip: a sign-in icon, the affected harnesses' brand marks and “Sign in” on desktop, or one 40px icon button on a phone. Its accessible name lists every affected harness. Selecting it opens Models with the first affected harness expanded and scrolled into view. The existing sign-in command, desktop sign-in button and Check again flow handle recovery. Their shared cache update clears the top-bar warning too.

Auth reports refresh every two minutes while the page is visible and immediately on return. The existing server auth/runtime caches share the probes. Auth checking remains active with usage thresholds off, does not read transcripts or call a model, and is absent from team top bars and contexts without sign-in permission.

## Preference and interaction

“Show at” holds the home-level preferences in the card and Settings > AI > Usage & budget. `user_state.usage_warning_above_zero`, `usage_warning50`, `usage_warning80` and `usage_warning90` are nullable, with no database default. `USAGE_WARNING_THRESHOLDS` in `src/lib/harness/rate-limit-display.ts` supplies each option's default. Changes use the existing optimistic user-state mutation, including rollback on failed saves. Each button writes only its own column, so two quick changes can't overwrite each other.

Hover previews the card, click or tap pins it, a second click closes it, and Escape dismisses it. Enter opens the card from the keyboard. The trigger's accessible name describes each warning's provider, allowance, percentage, status and reset. Explicit status text and numeric percentages supplement the colors.

## Verification

`RI_USAGE_BROWSER_TEST=1 pnpm exec vitest run src/components/dashboard/rate-limits-pill.browser.test.ts` covers light and dark rendering, compact sizing, keyboard and pinned interaction, foreground polling, visibility resume, live updates, threshold persistence, fractional usage, badge color, reset expiry and retaining old readings without a reset. Display tests cover the above-zero option, combinations of warning thresholds, older measurements, model-specific scopes, missing percentages and optional extra usage. The API tests cover nullable preference updates and validation.

`pnpm exec vitest run src/components/dashboard/harness-sign-in-pill.browser.test.tsx` covers the shared auth checks, missing binaries, failed probes, metered and upstream connections, keyboard navigation to the affected harness, desktop sign-in completion, foreground polling, visibility resume, disabled usage percentages, and phone sizing.

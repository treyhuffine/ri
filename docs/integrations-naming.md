# Integration identifiers and product labels

`integration` / `integrations` is the permanent subsystem name in code. The UI
currently calls it **Apps**, using `INTEGRATION_LABELS` in
`src/constants/integrations.ts` (it said **Connectors** until 2026-12-08, see
below). Use that constant in UI copy, tool descriptions,
errors and messages an agent might relay. A product label change must not rename
the subsystem again. Technical identifiers appearing in prose keep their actual
spelling, such as the `integrations` MCP server or `integrationScopes` parameter.
Provider-owned menu labels and credential names use the provider's exact wording,
including Wrike's Apps & Integrations and Docusign's integration key.

Keep the engine's precise nouns: provider, toolkit, connection and auth config.
A connection is an authenticated account. A service can have several connections.
Device connections in `src/lib/connection/` belong to a separate subsystem.

## Apps, not Connectors or Plugins (2026-12-08)

Every service a person connects is an **app**: Gmail, Slack, a custom MCP
server, and the personal apps Ri builds and runs (`docs/personal-apps.md`). Ri
is the app that brings them together, "an app of apps", and personalized apps
are what it is for. So the place is **Apps** in the rail, in Settings and in
search, and Ri does not use **Plugins** as a label.

Why not Plugins: Claude (Customize, Plugins), ChatGPT and Codex (the Plugin
directory since July 2026) and Gemini all name the place where you add
capabilities Plugins, with apps or connectors inside. That framing makes the
assistant the product and apps something that plugs into it. Ri's bet is the
reverse. Findability comes from the verb and the logos instead: **Connect
accounts** at the foot of the rail, the Connect card in chat, Discover opening
on Gmail, Outlook and Slack, and search and Settings answering to "plugins",
"connectors" and "integrations". The guide's Apps page says once that other AI
tools call these plugins or connectors. **Plugins** stays free for a future
Ri plugin system, where it can mean something precise.

The vocabulary: **app** (any service or personal app), **connect** (the verb),
**connection** (one account of an app), **skill** (unchanged). Where the person
needs the two kinds of app told apart, say **connected services** and **your own
apps**.

What the change merged in the interface, and only there. The code keeps the
kinds apart, so splitting them again is small:

| Surface | Now | Underneath |
| --- | --- | --- |
| Apps library (`split-library.tsx`, `app-library.tsx`) | One Apps group and filter, apps with screens first | `LibraryItem.kind` stays `apps` / `connectors` / `skills`. `libraryFilter` and `reviewFilter` read old `filter=connectors`, `libraryType=connectors` and `filter=Connectors` links as Apps |
| An agent's Setup | One Apps section: Connected services, then Your own apps | `WorkspaceIntegrationsSection` and `WorkspaceAppsSection`, each with its own controls |
| `@` menu | One Apps chip | `connector:` still parses (`chip: false` in `MENTION_KINDS`) and shows under the Apps chip |
| `+` menu | One Apps row opening `app:` | `chatSources.search` keeps its `connector` filter |
| Settings | **Apps** | Section id stays `plugins`, so `?settings=plugins` and `?settings=connectors` links keep working |

Connect accounts with nothing waiting opens Apps with no filter, where Discover
leads with the services most people use (`connectAccountsQuery`).

## Renamed surfaces

| Surface | Name |
| --- | --- |
| Engine package | `@integrations/engine` in `packages/integrations` |
| App modules and components | `src/lib/integrations`, `src/components/integrations` |
| REST and OAuth routes | `/api/integrations/*` |
| tRPC router | `integrations` |
| MCP server and harness tools | `integrations`, `mcp__integrations__*` |
| Agent scope field | `integrationScopes` |
| Scope endpoint | `/api/workspaces/:id/integration-scopes` |
| Database scope column | `workspaces.integration_scopes` |
| Notification channel kind | `integration` |
| Approval notification event | `integration.approval_required` |
| Environment prefix | `INTEGRATIONS_*` |
| Account store | `<config-dir>/integrations` |

The pre-launch rename has no old package, API, MCP or environment aliases. Vendor
identifiers, URLs and captured discovery payloads remain as supplied by the
vendor. Historical database migrations remain immutable.

Values saved outside the code keep their old spelling, because renaming them
would orphan what was already saved. `?settings=connectors` in old links and
OAuth returns still opens the Apps settings section (id `plugins`) through
`SECTION_ALIASES` in `src/components/settings/settings-sections.ts`.

Shipped skills are Markdown and cannot import `INTEGRATION_LABELS`.
`skills/browser/SKILL.md` and `skills/tasks-notes/SKILL.md` write the label
directly ("app"), so update them by hand when the label changes. So do the
guide, `AGENTS.md` and the ri.app site copy.

## Existing local data

Boot calls `migrateIntegrationStorage` before reading local configuration. Every
store entry point and the request-setting accessor also run the conversion before
using a home for the first time. It atomically moves the former `connectors` folder,
including its encryption key, into `integrations`. It preserves account IDs and
sealed credentials, converts saved app callbacks and the request preference, and
preserves unknown configuration fields. Repeating the conversion is safe. If both
store folders exist, startup refuses to merge their keys or overwrite either one.

Migration `0006_integration_names` renames the scope column without rebuilding the
table. It also converts notification channel kinds, approval-event subscriptions
and queued delivery identifiers. Rowids and foreign-key links remain intact.
Apply it through the app's normal `runMigrations` path, including `pnpm db:migrate`.

## Provider OAuth registrations

Register the callback now displayed in Connectors setup in each provider's
developer console. The shared web callback is `<origin>/api/integrations/callback`.
Registered hosted MCP callbacks use
`<origin>/api/integrations/mcp-oauth/builtin_<providerId>`. Custom MCP servers use
`<origin>/api/integrations/mcp-oauth/<serverId>`.

Existing tokens keep their stored OAuth session metadata for refresh. A new
interactive sign-in uses the new callback. Dynamic clients are registered again
when their callback changes. Manually registered clients need the developer
console change before a new sign-in can complete. Desktop relay and loopback
callbacks are separate and retain their existing addresses.

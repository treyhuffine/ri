# Pinned models (exact model IDs)

Status: shipped

Date: 2026-08-18

## The problem

Every model picker in the app is catalog-backed. The catalog comes from three
places, and none of them can name a model the user wants but the app has not
seen yet:

- Claude ships as **tier aliases** on purpose (`opus`, `sonnet`, `haiku`,
  `fable`). The alias means "the best current model of that tier", which is
  right almost always and impossible to override. There was no way to say
  "run `claude-opus-4-8` specifically" while a newer Opus was installed, and no
  way to use a build the day it lands.
- Codex discovery reads `codex debug models`, so it is only as current as the
  installed CLI.
- Cursor, OpenCode and Antigravity have no bundled fallback at all.

A pin is the escape hatch: type an exact provider model id, and it becomes a
first-class model everywhere.

## Model

One concept, `customModels`, stored per provider on `harness_settings`:

```ts
customModels: text({ mode: 'json' }).$type<string[]>().notNull().default([])
```

Two invariants make everything else fall out:

1. **A pin is always enabled.** `addCustomHarnessModel` writes the id into
   `customModels` and `enabledModels` in one transaction. It remains available
   through provider expansion and search. Selecting a new pin shows it in the
   compact list, which otherwise follows recent use rather than keeping every
   historical pin visible forever.
2. **A pin is a catalog member.** `getHarnessModelCatalog` merges
   `customModelCatalog(providerId)` alongside discovered and bundled models, so
   every validator that already asks "is this model real?" accepts it with no
   per-caller exemption:

   | Gate | File |
   | --- | --- |
   | Session model change | `src/app/api/sessions/[id]/route.ts` |
   | New chat / launcher / triggers | `resolveHarnessSelection` in `src/lib/harness/model-discovery.ts` |
   | Allowlist save | `src/app/api/harness/models/enabled/route.ts` |
   | Provider-boundary preflight | `dispatch` in `src/lib/executor/adapter.ts` |

The catalog read is live (a plain settings read), not routed through the
15-minute discovery cache, so a pin is usable on the next read rather than
after a TTL.

### Ordering

Pins are appended **last** in the catalog. The compact menu follows recent use.
Catalog order matters because `explicitModelForProvider` falls back to
`catalog[0]` for an unresolvable id, and that fallback should stay the
provider's flagship. The compact list follows the same recent-use ordering for
pins and catalog models. The current selection always remains visible.

### Labels

`customModelOption` labels a pin with `prettifyModelId`, so `claude-opus-4-8`
reads as "Opus 4.8" on the composer chip while the raw id stays visible on the
row beneath it. Nothing to prettify falls back to the id itself.

### Validation

`normalizeCustomModelId` trims and accepts `^[A-Za-z0-9][A-Za-z0-9._:@/+-]*$`
up to 160 characters, which covers every shape providers publish
(`claude-haiku-4-5-20251001`, `anthropic/claude-opus-4-8`, `qwen3:32b`).
Anything with whitespace or shell punctuation is a paste accident and is
rejected at the input rather than at the provider boundary. There is no
reachability check: the point of a pin is to name a model this app cannot see
yet, so the provider is the only authority on whether it resolves, and it says
so on the first send.

## Surfaces

| Where | What it gets |
| --- | --- |
| Composer model menu | Under All and its provider, with the id beside the name, and in Favorites and Recent like any model |
| Launcher model control | Same menu, with no provider-switch confirmation |
| Settings default picker | Same, via `ModelList` |
| Settings → Models | Pin input under the model search, unpin control on pinned rows |
| Trigger model pill | Same menu, including pins |
| Onboarding | Pins appear in the catalog grid |

The composer and launcher share `HarnessModelPicker`
(see [the combined menu](model-menu.md)). Settings' default selector retains
`ModelList` (`src/components/settings/model-list.tsx`). `PinModelInput`
(`src/components/settings/pin-model-input.tsx`) is the shared input.

Saving also selects: typing a model id is already an unambiguous statement of
which model you want, so a successful pin closes the drawer and picks the model
for the current session (or sets it as the settings default, depending on the
host).

## Clearing a pin

`removeCustomHarnessModel` drops the id from `customModels` **and**
`enabledModels`. Unlike a catalog model, a pin has no entry to fall back to, so
leaving it enabled would keep offering a row that resolves to nothing.

If the pin was the harness default, the default moves to the first remaining
enabled model and `defaultVariant` / `defaultEffort` reset (they belonged to
the model that left). The active harness may not be emptied, matching the rule
`setEnabledHarnessModels` already enforces.

The UI closes the loop for the current session: unpinning the model a session
is using hands that session to the next available model rather than leaving it
pointed at an id that no longer exists.

Sessions **other** than the current one keep the removed id and fail at their
next send only if the agent can't run it, in the agent's own words. That goes
for any model that leaves the catalog, and it is loud rather than silent. Paths
that inherit a tuple rather than being handed one (`new-chat`,
`coordinator-chat`, the launcher) pass `repairInvalidModel`, so they fall back
to the harness default instead of failing.

## API

```
POST   /api/harness/models/custom          { harness, modelId } -> { settings, model }
DELETE /api/harness/models/custom?harness=<id>&modelId=<id>     -> { settings }
GET    /api/harness/models?provider=<id>   -> { ..., customModelIds, models[].custom }
```

## Tests

- `src/lib/harness/options.test.ts` — id normalization, pin option shape, resolution through a merged catalog
- `src/lib/db/queries.harness-settings.test.ts` — pin/unpin invariants, default repair, survival across an ordinary model save
- `src/lib/harness/model-discovery.custom.test.ts` — pins reach the validation catalog and read live

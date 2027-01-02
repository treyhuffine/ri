# Optimistic updates for tasks, notes, and areas

## The problem

Every everyday mutation on a task, note, or area used to do nothing to the UI
until the server round-trip finished, then `invalidateQueries` and wait for a
*second* round-trip (the refetch) before anything changed on screen:

```
click → await PATCH (RTT #1) → onSuccess → invalidate → refetch (RTT #2) → UI moves
```

Over a proxy that is two serial round-trips of dead air per action, which is why
completing a task, changing its area, or moving a date felt like it lagged or
didn't register. Nothing was eager, so responsiveness was gated on the network.

## The shape of the fix

The mutation layer is unusually centralized: nine hooks in three files
(`src/hooks/use-tasks.ts`, `use-notes.ts`, `use-areas.ts`), and every one of the
~35 call sites funnels through them. So the fix lives in the hooks, not the call
sites: make the hooks optimistic once and every surface (list, slideout, detail
page, deck) gets it for free.

The hooks share one helper, `src/lib/query/optimistic-entity.ts`:

- **`onMutate` → `optimisticPatch` / `optimisticRemove`** patches the cache
  immediately (single-entity cache `entityKeys[root].detail(id)` and every filtered
  list `entityKeys[root].list(filter)`) and returns a snapshot.
- **`onError` → `rollbackOptimistic`** restores the snapshot and shows a toast.
- **`onSettled` → `settleEntity`** invalidates in the background to converge on
  server-derived fields. This is fire-and-forget: the UI already shows the
  optimistic state, so it never gates responsiveness.

All three stay with the record being changed and the lists it can be in. The
other notes and tasks open in tabs aren't read again at every save, and one still
loading isn't stopped by it.

This mirrors the pattern already proven in `useMarkSessionRead`
(`src/hooks/use-workspaces.ts`).

## Two cache shapes

Under each root key there are two shapes, and the helper handles both:

- **`entityKeys[root].detail(id)`** — the full record, *with* `body`.
- **`entityKeys[root].list(filter)`** — an array of task/note list DTOs. These omit `body` and carry
  `bodyExcerpt` + `bodyLen` instead (`src/lib/api/dto/entity-list.ts`). So a body
  edit is projected to the excerpt shape (`projectPatchToList`) before it is
  written into a list, and the raw `body` is never left on a list row.

These helpers delegate to tRPC's key factories. Areas retain their normal
record shape in lists. Aggregate queries such as deadlines and attention live
under the same router prefix, but optimistic entity surgery excludes them.
See `docs/trpc-migration.md` for the transport and migration coverage.

The patch is always a **partial merge**, never a record replace, because the same
update hook carries many fields (`title`, `energy`, `areaId`, `dueAt`, `body`,
`sortKey`, ...).

## Why this does not break the Tiptap body editor

The body editor (`src/components/editor/rich-editor.tsx`) was painstakingly tuned
to feel smooth, and optimistic body writes could have reintroduced cursor jumps.
They don't, for three independent reasons:

1. **What's typed stays apart from what's stored.** A note or task editor takes
   its text from `live-bodies.ts` (the `live` prop), which offers new stored
   text only when nothing typed is waiting to be saved. Then only the lines that
   changed are replaced, so the caret, scroll and undo stay put. An editor
   without `live` never takes in new content while it's focused. Either way a
   cache write during typing can't touch the document.
2. **We only ever write `body` back as the exact markdown the editor emitted**
   (equal to `prevContentRef.current`), so even an unfocused editor short-circuits
   the sync effect instead of reflowing.
3. **The server stores `body` verbatim.** `updateTask` / `updateNote`
   (`src/lib/db/queries.ts`) write `input.body` straight through (`withoutAttachments`
   only strips the `attachments` key) and return it unchanged. The only
   transformation in the whole loop is the editor's own `getMarkdown()`, which
   runs client-side *before* the value is ever sent. So the returned `body`, the
   optimistic `body`, and `prevContentRef.current` are byte-identical — there is
   nothing for a settle refetch to reflow, and no server↔cache drift to
   reconcile.

**Do not change the helper to write a server-normalized `body` into the live
cache.** An older answer arriving late is ignored by its `body_revision`, but a
rewritten one would look like someone else's edit and reflow the open document.

## Per-mutation behavior

| Hook | Optimistic behavior | Settle |
| --- | --- | --- |
| `useUpdateTask` / `useUpdateNote` / `useUpdateArea` | merge the patched fields into single + list caches | invalidate root |
| `useCompleteTask` | flip `status: 'done'` + `completedAt` for non-recurring tasks; **skip** the flip for recurring tasks (the server bumps `nextRecurrenceAt` and keeps them active, which we can't predict client-side) | invalidate root |
| `useDeleteTask` / `useDeleteNote` | remove the row from every list, drop the single cache | invalidate root |
| `useCreateTask` / `useCreateNote` / `useCreateArea` | **not** list-optimistic (which filtered lists a new row belongs to is decided server-side); seed the detail cache so opening the new item is instant | invalidate root |

## Deliberate scoping

- **Creates are not list-optimistic.** Filters are evaluated server-side, so we
  can't reliably know which filtered lists a new row belongs to without guessing,
  and guessing wrong flashes a row into the wrong list. Creates are also lower
  frequency and lower pain than field edits. They seed the detail cache and let
  the settle refetch place the row.
- **Recurring completes are not optimistic.** See the table above.
- **`settleEntity` invalidates on every settle rather than coalescing bursts.**
  This matches the previous refetch frequency (autosaves are already debounced
  500ms), and the UI no longer waits on it. Coalescing rapid saves into a single
  trailing refetch is a possible future optimization but was left out to avoid
  version-dependent `isMutating` semantics.

## Convergence for external writes

A write from anyone else (another window or device, an agent, the CLI) is
announced on the page's live connection as it's stored, and an open client
reads the record again (`entity_updated`, `src/lib/query/entity-live.ts`). An
open document is part of that: its editor takes in the new text when nothing
typed in it is waiting to be saved, and a save names the revision it was typed
on, so an older copy never replaces newer text. How it all works, and why it's
safe: [multi-window.md](multi-window.md).

The normal nets are still there for a connection that dropped: `settleEntity`
after this client's own mutations, the `refetchOnWindowFocus: true` /
`staleTime: 30_000` defaults in `src/providers/query-provider.tsx`, every chat
turn's start and end (`invalidateTaskListsSoon`), and the board's 15s poll
(`BOARD_POLL_MS` in `task-kanban.tsx`).

## Leaving the page with unsaved work

A client is a viewer. Work runs on the home and keeps running after the page
goes away (route handlers don't abort when the browser disconnects), so leaving
mid-archive, mid-preview or mid-AI-call loses nothing. The one thing a refresh
or close can lose is input that exists only in this page.

Every tab registers one `beforeunload` guard (`src/components/desktop/desktop-chrome.tsx`,
mounted from the root layout, so it runs in plain browsers too, not only the
desktop app). It asks before leaving only for that local input, and
`viewerUnloadBlocker` in `src/lib/client/version-reload.ts` names the first
thing that would be lost:

| Blocker | Means |
|---|---|
| `chat` | A chat composer can't prove its draft is in localStorage, usually a file chip still uploading. |
| `document` | A task, note or area edit in `documentSaves` hasn't been acknowledged by the server. |
| `input` | Voice is recording or transcribing. |
| `capture` | Quick capture content isn't stored on this device yet. |
| `request` | A request carrying typed input is in flight and the page holds its only copy. |

As it asks, the guard sends what `documentSaves` still holds. Those saves are
ordinary requests with `keepalive` (`src/lib/trpc/leaving.ts`), because the live
connection closes with the page, and a fast Home answers with the next page
before a message waiting on that connection has gone. Text too long for
`keepalive` goes as a plain request. A save that doesn't arrive leaves its draft
on the device, and the document offers it back.

The browser's prompt can't carry custom text, so the guard also shows a toast
with that reason, visible as soon as the person chooses to stay.

Two rules keep it from firing for nothing:

- **Only mutations that carry typed input count.** A mutation whose payload is
  something the person typed, with no other local copy until the home
  acknowledges it, sets `meta: { carriesInput: true }`: chat send and retry
  (the composer clears on send), task/note/area create and update, the
  execution scratchpad and profile text. The unload guard, desktop close and
  version reload all count through `countUnsavedMutations`
  (`src/lib/query/mutation-meta.ts`). Everything else, read receipts,
  archives, previews, git, AI briefs, is left out, so a viewer can always walk
  away from running work.
- **A save that failed in passing retries on its own.** `documentSaves` retries a
  failed write on a 2s, 5s, 15s, 30s then 60s ladder when the failure was a
  network error, a gateway or server error, 408 or 429 (a server restart mid-save
  is the common case). A 4xx refusal stays pending for the retained-draft
  recovery instead of retrying. Before this, one failed save held the guard
  for the life of the tab. The retries share the `save-changes-failed` toast id
  so they replace each other rather than stacking.

## Tests

`src/lib/query/optimistic-entity.test.ts` covers the pure helpers against a real
`QueryClient`: excerpt projection, single + list patching, body→excerpt mapping,
root isolation, snapshot rollback, and removal.


### The document’s original author

A Team document fixes its Home/member audience before mounting an editor. Internal HTTP and WebSocket requests carry that expectation without granting authority. The server compares it with the current credential. Embedded documents also compare it with the stored connected member. A cookie-only sign-in or connection replaced in another tab therefore cannot submit an old draft as the replacement member. The common autosave writers capture the document audience along with their token. A changed audience leaves the scoped draft pending for its original author. Reloading opens a fresh document instead of silently adopting another identity into the live cache. Personal legacy draft recovery remains explicit and compatible.

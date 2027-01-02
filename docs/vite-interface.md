# Ri's screens

Vite builds Ri's screens from the React components in `src/components`, and the Home's own server sends them (`src/service`). Ri left Next.js in four steps, which are done:

1. The Vite interface beside Next's, off by default.
2. The owner of a Home can use an interface of their own ("Your own version" below).
3. Vite became the standard interface.
4. Next.js went, and Hono took over the API (`src/service/api.ts`, "The server" below).

The API, the database, agents and the desktop app don't change with the interface.

## Choosing it

There's the standard interface, and any versions of the owner's own. `/interface` lists them and says which one this browser shows. Choosing sets one cookie, `ri_interface`, for that browser and loads the page again. It's a plain page the Home's server writes. It needs no build, so it works when an interface draws nothing, and the message a broken page shows leads there.

**Settings**, **General**, **Interface** offers the same list, and the command **Choose interface** (⌘K, Commands) leads there.

## Your own version

The owner of a Home can use an interface from another folder on the Home's computer, usually a checkout of Ri that an agent works in. **Make your own version** in Settings puts a request for one in the main chat's message box, for the person to finish and send. They add the folder once, and it's listed under its own name in every browser signed in as them. The cookie then holds that version's id.

The Home still writes every page, checks every sign-in and answers every request. The folder only supplies the scripts and styles. It shows, in this order:

1. **The live server**, while `pnpm interface:dev` runs in the folder. A save shows at once, with the page's state kept.
2. **The folder's last build.** The live server makes one each time edits pause, and `pnpm interface:build` makes one on its own. A new build shows on the next page load.
3. **Neither.** The Home opens the standard interface, with a message that says why.

A version that was removed from the list, or a browser that isn't signed in as the owner, gets the standard interface.

### Live editing

`pnpm interface:dev` runs Vite's dev server for the interface alone, on 127.0.0.1 and any free port. It writes the port to `dist/interface/live.json` and removes the file when it stops. The Home reads that file, asks the server whose it is (`__ri`), and passes the browser's requests on under `/_interface/<id>/live/`, the connection that announces changes included. So a phone, the desktop app and an HTTPS address all work with no address of their own for Vite, and nothing on the network can reach Vite directly.

- The id comes from the folder's path. `ownId` in `own-interface.ts` and in `dev-interface.mjs` have to agree, and `dev-interface.test.ts` checks that.
- Vite sends source files as they are, about 75 MB for the first page. The Home compresses them to about 24 MB. Later loads ask only for what changed.
- It builds the folder 3 seconds after the last edit and once more as it stops, so a version outlives it. A build that fails leaves the last one, and the error is in the server's log.
- Vite's full-screen error page is off, because someone is using Ri while the code changes. A file that doesn't compile leaves the screen as it was, and the error is in the server's log.

### Whose it is

An interface's code runs as the owner in their browser, like any code they run on their computer. So adding, listing and loading one takes the owner's own sign-in, and only a page of this Home can change the choice. Nothing else is restricted. The list is `interfaces.json` in the config folder.

A team's server has none, since nobody's folder is on it. A team opened from a personal Home does use the version chosen there.

### When it no longer fits

`src/interface/contract.ts` holds one number. It goes into every build and into the live server's answer, and the Home opens only an interface with its own number. Raise it when an interface made before would stop working: a change to `page-context.ts`, to the shape of `build.json`, or to an API the screens can't do without. A procedure that's only added doesn't need it.

### The desktop app

The app asks each page whether anything is unsaved before it closes or leaves it. `/interface` has no script to answer, so `desktop/preload.ts` answers for a page that never set up a check. A desktop app from before that waits 15 seconds and then asks.

## The parts

| Where | What it does |
| --- | --- |
| `src/interface/routes.ts` | Which page an address shows. The server and the browser both read it. |
| `src/interface/main.tsx` | Starts the app in a browser. |
| `src/interface/interface.tsx` | The app: `AppShell` around the page. |
| `src/interface/outlines.ts` | Which outline a page shows first, and the address each is drawn from. |
| `src/interface/draw-outlines.tsx` | Draws them. Only the build runs it. |
| `src/interface/pages/` | One small module per page, so each is its own download. |
| `src/lib/navigation/` | Links and the address, on the browser's History API. |
| `src/lib/home/document-context.ts` | What the Home already knows when it answers a page: whose data it is and who is looking. |
| `src/service/interface.ts` | Serves `/interface`, the build's files and the page documents. |
| `src/service/interface-page.ts` | What the Home draws itself: `/interface`, and the message when a page can't start. |
| `src/service/interfaces-router.ts` | The list for Settings (`src/components/settings/interface-setting.tsx`). |
| `src/service/own-interface.ts` | The owner's own versions: the list, what each has to show, and the way through to a live server. |
| `src/interface/contract.ts` | The number an interface and a Home have to share. |
| `scripts/build-interface.mjs` | The build. |
| `scripts/dev-interface.mjs` | The live server. |

## Adding a page

A page is a row in `INTERFACE_PAGES` (`src/interface/routes.ts`) and a module in `src/interface/pages`. `routes.test.ts` checks that they match. A component that imports server code fails the build, which names the import. Load a component later with `lazyComponent` (`@/lib/lazy-component`).

## Building it

`pnpm interface:build` takes a few seconds. `pnpm build` and `pnpm desktop:build` run it too. A release can't be packaged without it (`desktop/package-files.mjs`), and a server without one says to build it. A build goes in `dist/interface/<hash of its files>/`, and `dist/interface/current` names the newest. The server reads that once when it starts, so restart it to serve a new one. Two earlier builds stay in a checkout for tabs still open on them. A release ships only the current one.

Each page is its own download. The chat isn't split from the first one, because that made opening a chat slower.

`pnpm dev` builds nothing. It runs the live server above for the checkout's own screens, so an edit shows as it's saved, and starts the Home's server again when a file it has loaded changes (`scripts/serve.ts`).

## The first half second

A page shows its outline before its scripts have loaded: the rail, the headings and the buttons, with their real labels and gray lines where the content will be. The build draws it once, with the same components (`draw-outlines.tsx`), and the server puts it in the document. It's the same for everyone, so it has nobody's data in it, and it costs a page load nothing.

- Each outline is an HTML file in the build, named in `outlines.ts` with the address it's drawn from. `outlineFor` picks one from the address asked for. A view that looks different while it loads gets a line in both.
- Someone the Home doesn't know gets the plain gray frame where the page waits to hear who is looking.
- An outline can't say anything from the day of the build. The form for a new schedule shows the next dates it would run, so it starts empty. So do a team's own pages.
- The page replaces the outline when its own file has loaded, all at once, so nothing moves. `main.tsx` loads the first page before it draws for that reason.
- A page whose outline can't be drawn starts empty and works as usual. The build says which, and `outlines.test.ts` fails.
- A live server's pages start empty, since nothing is built.

## When it can't start

If a script or stylesheet doesn't load, or nothing has drawn after 20 seconds, the document itself offers to try again or go to `/interface`. That message is outside React, so it also shows when React stops.

## The server

One Node server answers everything. `src/service/http-server.ts` decides whether a request gets in (an update in progress, the app's WebSocket), and `site.ts` answers it:

| Address | Answered by |
| --- | --- |
| `/api/…` and `/.well-known/…` | `api.ts`. Hono takes the request to the file that answers its address, past the sign-in rules in `src/proxy.ts`. |
| `/interface`, `/_interface/…` and pages | `interface.ts` |
| A file in `public/` | `site.ts` |

An API file is `src/app/<address>/route.ts`, with a part of the address in brackets when it varies. It exports a function for each method it takes, which gets the request and those parts:

```ts
// src/app/api/tasks/[id]/route.ts
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return Response.json(getTask(id));
}
```

`src/service/api-routes.ts` lists those files. `pnpm dev` keeps it up to date, and `pnpm api:routes` writes it once. A test fails while it's stale. Cookies go through `src/lib/auth/cookies.ts`.

What the Home does as its server starts is in `startup.ts`.

A release from before Ri left Next.js still works on the same Home, so going back to one does too. Ri tells it where its own build is (`EARLIER_RELEASE_ENV` in `src/lib/service/runtime.ts`).

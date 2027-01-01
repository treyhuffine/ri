# The Vite interface

Ri's screens are built twice for now: by Next.js, which every browser gets, and by Vite, which a browser gets only after someone chooses it there. Both draw the same React components from `src/components`. It takes four steps to leave Next.js:

1. Done: the Vite interface beside the standard one, off by default.
2. Done: the owner of a Home can use an interface of their own ("Your own version" below).
3. Vite becomes the default, and the standard one stays a choice away.
4. Next.js goes, and with it the second build.

The API, the database, agents and the desktop app don't change with the interface.

## Choosing it

`/interface` lists the interfaces and says which one this browser shows. Choosing sets one cookie, `ri_interface`, for that browser and loads the page again. It's a plain page the Home's server writes. It needs no build, so it works when an interface draws nothing, and the message a broken page shows leads there.

**Settings**, **General**, **Interface** offers the standard interface and the person's own versions, and the command **Choose interface** (⌘K, Commands) leads there. The trial is for testing, so it's chosen on `/interface` and Settings lists it only where it's in use.

With the cookie set, the server answers a page request with the Vite document. Everything else is still Next's: `/api`, `/_next`, public files, `/connect`, `/oauth/authorize`, and any address that isn't a page. A Home with no Vite build answers every page with Next, whatever the cookie says.

## Your own version

The owner of a Home can use an interface from another folder on the Home's computer, usually a checkout of Ri that an agent works in. **Make your own version** in Settings puts a request for one in the main chat's message box, for the person to finish and send. They add the folder once, and it's listed under its own name in every browser signed in as them. The cookie then holds that version's id instead of `vite`.

The Home still writes every page, checks every sign-in and answers every request. The folder only supplies the scripts and styles. It shows, in this order:

1. **The live server**, while `pnpm interface:dev` runs in the folder. A save shows at once, with the page's state kept.
2. **The folder's last build.** The live server makes one each time edits pause, and `pnpm interface:build` makes one on its own. A new build shows on the next page load.
3. **Neither.** The Home opens its own Vite build, with a message that says why. An installation with no Vite build opens the standard interface.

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
| `src/interface/main.tsx` | Starts the app: the same `AppShell` as Next's layout, around the page. |
| `src/interface/pages/` | One small module per page, so each is its own download. |
| `src/lib/navigation/` | Links and the address. `index.ts` and `link.ts` are Next's. The Vite build swaps both for `browser.tsx`, which does the same on the browser's History API. |
| `src/lib/home/document-context.ts` | What the Home already knows when it answers a page: whose data it is and who is looking. Both interfaces get it from here. |
| `src/service/interface.ts` | Serves `/interface`, the build's files and the page documents, in front of Next. |
| `src/service/interface-page.ts` | What the Home draws itself: `/interface`, and the message when a page can't start. |
| `src/service/interfaces-router.ts` | The list for Settings (`src/components/settings/interface-setting.tsx`). |
| `src/service/own-interface.ts` | The owner's own versions: the list, what each has to show, and the way through to a live server. |
| `src/interface/contract.ts` | The number an interface and a Home have to share. |
| `scripts/build-interface.mjs` | The build. |
| `scripts/dev-interface.mjs` | The live server. |

## Writing components for both

- Import `useRouter`, `usePathname`, `useSearchParams` and `useParams` from `@/lib/navigation`, and `Link` from `@/lib/navigation/link`. Load a component later with `lazyComponent` (`@/lib/lazy-component`). Lint rejects Next's own.
- A new page in `src/app` needs a row in `INTERFACE_PAGES` and a module in `src/interface/pages`. `routes.test.ts` fails without them.
- A component that imports server code fails the Vite build, which names the import.

## Building it

`pnpm interface:build` takes a few seconds. `pnpm build` and `pnpm desktop:build` run it too, so every release has it. A build goes in `dist/interface/<hash of its files>/`, and `dist/interface/current` names the newest. The server reads that once when it starts, as Next reads its own build, so restart it to serve a new one. Two earlier builds stay in a checkout for tabs still open on them. A release ships only the current one.

`pnpm dev` still runs Next's dev server. There, the Vite interface is whatever `pnpm interface:build` last made. To edit it live, add the checkout as a version of your own and run `pnpm interface:dev` in it.

## Two differences to know about

- **The first half second.** Next draws the dashboard's outline on the server, with its real labels. The Vite document carries the dashboard's gray loading frame. The content comes at the same moment in both. The outline has to match before step 3.
- **When it can't start.** If a script or stylesheet doesn't load, or nothing has drawn after 20 seconds, the document itself offers to try again or go to `/interface`. That message is outside React, so it also shows when React stops.

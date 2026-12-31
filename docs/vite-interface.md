# The Vite interface

Ri's screens are built twice for now: by Next.js, which every browser gets, and by Vite, which a browser gets only after someone chooses it there. Both draw the same React components from `src/components`. This is the first of four steps off Next.js:

1. **This one.** The Vite interface beside the standard one, off by default.
2. Let the owner of a Home use an interface of their own.
3. Vite becomes the default, and the standard one stays a choice away.
4. Next.js goes, and with it the second build.

The API, the database, agents and the desktop app don't change with the interface.

## Choosing it

`/interface` is a plain page the Home's server writes. It has no script and needs no build, so it still works when an interface draws nothing. It sets one cookie, `ri_interface`, for that browser. Search (⌘K) has it as **Choose interface**, which is how the desktop app gets there without an address bar.

With the cookie set, the server answers a page request with the Vite document. Everything else is still Next's: `/api`, `/_next`, public files, `/connect`, `/oauth/authorize`, and any address that isn't a page. A Home with no Vite build answers every page with Next, whatever the cookie says.

## The parts

| Where | What it does |
| --- | --- |
| `src/interface/routes.ts` | Which page an address shows. The server and the browser both read it. |
| `src/interface/main.tsx` | Starts the app: the same `AppShell` as Next's layout, around the page. |
| `src/interface/pages/` | One small module per page, so each is its own download. |
| `src/lib/navigation/` | Links and the address. `index.ts` and `link.ts` are Next's. The Vite build swaps both for `browser.tsx`, which does the same on the browser's History API. |
| `src/lib/home/document-context.ts` | What the Home already knows when it answers a page: whose data it is and who is looking. Both interfaces get it from here. |
| `src/service/interface.ts` | Serves `/interface`, the build's files and the page documents, in front of Next. |
| `scripts/build-interface.mjs` | The build. |

## Writing components for both

- Import `useRouter`, `usePathname`, `useSearchParams` and `useParams` from `@/lib/navigation`, and `Link` from `@/lib/navigation/link`. Load a component later with `lazyComponent` (`@/lib/lazy-component`). Lint rejects Next's own.
- A new page in `src/app` needs a row in `INTERFACE_PAGES` and a module in `src/interface/pages`. `routes.test.ts` fails without them.
- A component that imports server code fails the Vite build, which names the import.

## Building it

`pnpm interface:build` takes a few seconds. `pnpm build` and `pnpm desktop:build` run it too, so every release has it. A build goes in `dist/interface/<hash of its files>/`, and `dist/interface/current` names the newest. The server reads that once when it starts, as Next reads its own build, so restart it to serve a new one. Two earlier builds stay in a checkout for tabs still open on them. A release ships only the current one.

`pnpm dev` still runs Next's dev server. There, the Vite interface is whatever `pnpm interface:build` last made.

## Two differences to know about

- **The first half second.** Next draws the dashboard's outline on the server, with its real labels. The Vite document carries the dashboard's gray loading frame. The content comes at the same moment in both. The outline has to match before step 3.
- **When it can't start.** If a script or stylesheet doesn't load, or nothing has drawn after 20 seconds, the document itself offers to try again or go to `/interface`. That message is outside React, so it also shows when React stops.

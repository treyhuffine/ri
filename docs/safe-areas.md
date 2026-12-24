# Safe areas

An iPhone covers part of the screen: the home indicator at the bottom, and the
camera cutout at a side when the phone is on its side. Ri draws to every edge and
keeps its controls clear of both.

## How it works

`viewportFit: 'cover'` in `src/app/layout.tsx` turns it on. Without it iOS
reports every `env(safe-area-inset-*)` as 0, and an app installed on the Home
Screen still draws to the bottom of the screen, so the home indicator lands on
top of the tab bar.

What iOS reports to the installed app on an iPhone with a Dynamic Island, in
points:

| | Top | Right | Bottom | Left |
|---|---|---|---|---|
| Upright | 0 | 0 | 34 | 0 |
| On its side | 0 | 62 | 21 | 62 |

The top is 0 because `statusBarStyle: 'default'` starts the page below the
status bar. Keep that style: iOS 26 gives apps that use `black-translucent` a
page that ends short of the bottom of the screen.

Everywhere else (a desktop browser, a phone with a home button) the insets are 0
and nothing changes.

On its side, an iPhone's breakpoints see the whole screen, not the part between
the insets. Most are 768 or wider that way, so they get the tablet layout.

## Who handles which edge

| Surface | Where |
|---|---|
| Left and right of every page | `html` in `globals.css`. Not `body`: an open dialog's scroll lock resets `body`'s padding |
| Bottom of the page, tablet up | `HomeShell` |
| Bottom of the page, phone | The tab bar (`HomePhoneBar`), which sits below everything else |
| Dialogs | `.ri-dialog` in `overlay.css`, whose margins grow to match. One that sets its own width keeps its own margin |
| Side sheets | `overlay.css`, all four edges |
| Bottom sheets | `.ri-sheet--bottom` in `overlay.css` |
| Board and calendar windows | `.ri-dialog-window` in `overlay.css` |
| New chat and its pickers | `--launcher-safe-bottom` in `launch-modal.css`, which drops to 0 while the keyboard covers the indicator |
| Toasts | `src/components/system/toast.tsx` |

New screens, sheets, dialogs and toasts get this for free. Only something `fixed`
to the bottom by hand needs its own inset, and the `ui-system/screen-edges` lint
rule rejects one without it. Lift a card with
`bottom-[max(1rem,env(safe-area-inset-bottom))]`. Leave a full-width bar at
`bottom-0` and pad it with `pb-[env(safe-area-inset-bottom)]`. Anything inside
the page above the tab bar doesn't need it: adding it there leaves the gap twice.

## Checking it

A desktop browser reports 0, so use `setSafeArea` from
`src/test/fixtures/safe-area.ts`, which sets the real `env()` values in Chromium.
`src/components/mobile/safe-area.browser.test.ts` covers the surfaces above. The
last word is an iPhone with Ri added to its Home Screen.

# Ri as a default browser

Status: research and follow-up proposal, 2026-12-21. No operating-system defaults or protocol registrations were changed for this work.

## Recommendation

Keep default-browser support separate from the shared Browser workbench. The workbench should first be a dependable place to open a link, keep tabs and sign in, with an explicit **Open in Ri Browser** action. Making Ri the operating system's default is feasible in its current Electron shell, but registration alone would leave ordinary links with nowhere to go.

Ri uses Electron and electron-builder in `desktop/package.mjs`. Its existing process lifecycle and protocol entry points provide the integration points for this feature.

## What exists

- `desktop/package.mjs` registers only the `ri` protocol, named Ri OAuth callback.
- `desktop/main.ts` handles macOS `open-url` and Windows/Linux `second-instance`, but only `ri://` input is accepted. `handleDeepLink` is a narrowly scoped OAuth-completion path, not general web navigation.
- The main Ri renderer is sandboxed, has context isolation, and disables the Electron webview tag. An external webpage must remain in the separate browser surface rather than replacing this privileged application page.

The relevant shell files are `desktop/main.ts`, `desktop/package.mjs`, `desktop/trust.ts` and `desktop/oauth-client.ts`. The shared-browser boundary remains the browser domain service and authenticated client operations.

## URL routing before registration

Add a separate web-link admission path for `http` and `https`. Keep OAuth callbacks on their existing route. Validate and bound incoming URLs, reject embedded username/password fields, preserve query strings and fragments, and never treat command-line arguments as shell commands.

Register the macOS listener early enough to retain cold-start URLs. On Windows and Linux, inspect both initial arguments and second-instance arguments. Queue accepted links until the app's selected Home and Browser workbench are ready, then open each requested link once. Use a bounded queue. A burst of links should focus the existing application without creating another browser process or reloading Ri's application page. Electron documents these different launch paths in its [deep-link guide](https://www.electronjs.org/docs/latest/tutorial/launch-app-from-url-in-another-app).

Use the configured default browser profile for outside links. Do not infer the profile from whichever agent chat happens to be visible. Opening a link is browsing input, not an instruction to start an agent turn. If browser access is disabled or unavailable, show a recoverable error and offer a named alternate browser. Calling the system default browser as fallback would loop once Ri is that default.

## Platform support

| Platform | Required work and limits |
| --- | --- |
| macOS | Package `http` and `https` URL schemes in the application bundle, then offer the normal system selection flow. Electron cannot add a missing scheme to the bundle at runtime. Inspect the produced Info.plist and test a signed installed build, cold launch and running launch. [Electron protocol registration](https://www.electronjs.org/docs/latest/api/app#appsetasdefaultprotocolclientprotocol-path-args) |
| Windows | Register Ri's web-handling capabilities through its installer and expose the app in Default Apps. Open `ms-settings:defaultapps` or its registered-app-specific variant so the person chooses. Do not treat a generic protocol-registration return value as proof that Windows changed the browser default. [Microsoft Default Apps settings](https://learn.microsoft.com/en-us/windows/apps/develop/launch/launch-default-apps-settings) |
| Linux | Ship a desktop entry with URL arguments and associations for the HTTP and HTTPS scheme handlers. Integrate with the desktop's normal default-browser selection. Validate each packaged target and desktop environment. `xdg-settings` is intended for a graphical desktop session, not a headless server or root session. [xdg-settings](https://portland.freedesktop.org/doc/xdg-settings.html), [default application associations](https://specifications.freedesktop.org/mime-apps-spec/latest/default.html) |

On a Mac, the person can choose a browser in System Settings, Desktop & Dock. The app must already be installed and eligible to appear there. This is an optional person-controlled choice, not a change made during ordinary Ri startup. [Apple's current instructions](https://support.apple.com/en-us/102362)

## Persistence contract

Ri's app-owned `ri-history.json` stores recent HTTP/HTTPS URLs, page titles and visit times for each browser profile, plus an open-tab URL snapshot and selected tab. It does not copy Chromium's History database or claim to preserve every navigation entry. It excludes URLs with user information and keeps full query strings and fragments for valid reopen targets. The file stays local to the profile, with bounded data and private atomic writes. **Clear history** removes recent visits while leaving the currently open tabs and their restore snapshot intact.

Live Back and Forward use Chromium's navigation history. Restart restore should prefer Chromium's `--restore-last-session` on fresh launches, which fits Ri's launcher because it does not pass an extra startup URL. A disposable-profile probe on this Mac verified that Brave in modern headless mode restored two tabs and retained one tab's prior Back entry after a graceful close. This is evidence for the native path, not a guarantee for every Chromium derivative or crash recovery. Chromium explicitly says this switch does not force restore after a crash. [Chromium's switch definition](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/chrome/common/chrome_switches.h)

If native restore returns only a fresh blank page, the runtime may restore saved URLs once, with bounded concurrency and a short total budget. Existing tabs on reconnect take precedence. URL fallback cannot reconstruct each tab's Back/Forward stack. Do not wait sequentially for dozens of slow pages before letting a person use the browser. Closing the view leaves Chromium and its tabs running.

## Follow-up acceptance

Before advertising Ri as a default browser, verify ordinary link launch from a second application in both cold and warm states, installed-bundle eligibility, correct profile selection, disabled-browser recovery without loops, repeated-link handling, and user-controlled removal of the association. Verify downloads, popups, authentication redirects, Back/Forward, history clearing and restart behavior in the shared browser independently of OS registration. Ship the link-target workflow first if platform qualification is incomplete.

## Everyday browsing gaps

The shared Browser view supports the coding and sign-in loop, but its current frame and input protocol does not cover every feature people expect from their everyday browser. Close these gaps before recommending Ri as their general default:

| Capability | Current behavior | Follow-up |
| --- | --- | --- |
| Audio and video | The shared view receives JPEG frames. It has no audio channel, so sound from a page is not carried to a remote viewer. | Choose an audio transport or an appropriate local native surface. Test ordinary media playback and its controls on the devices being advertised. |
| File selection | Agent tools can upload an existing Ri attachment. The person's streamed view has no upload flow for a native file chooser opened on the Home. | Let the person choose a local file through Ri's existing upload/attachment flow and send it to the exact pending chooser. Handle cancellation and size/type failures. |
| Downloads | The existing runtime captures downloads as Ri attachments. The streamed Browser view does not yet have a download list or explicit open/save controls. | Show progress, completion and failure with authenticated attachment links. Stream large files with a clear bound rather than buffering an arbitrary download in the Home's memory. |
| Independent background tabs | Browser actions currently share the selected tab within a profile. | Consider explicit tab ownership for concurrent agent tasks while keeping the person's selected page stable. |

Operating-system association is only the entry point. The selected Home, browser profile, links, files, media and clipboard all need a dependable user path before Ri can stand in for a general-purpose browser.

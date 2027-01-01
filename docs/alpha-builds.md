# Ri Nightly installers

The newest nightly previews built from `main` are on the
[`nightly` pre-release](https://github.com/treyhuffine/ri/releases/tag/nightly).
These links never change, and they download without a GitHub account:

| Platform | Download |
| --- | --- |
| Mac, Apple silicon | [Ri-Nightly-mac-arm64.dmg](https://github.com/treyhuffine/ri/releases/download/nightly/Ri-Nightly-mac-arm64.dmg) |
| Mac, Intel | [Ri-Nightly-mac-x64.dmg](https://github.com/treyhuffine/ri/releases/download/nightly/Ri-Nightly-mac-x64.dmg) |
| Windows x64 | [Ri-Nightly-Setup-x64.exe](https://github.com/treyhuffine/ri/releases/download/nightly/Ri-Nightly-Setup-x64.exe) |
| Linux x64 | [Ri-Nightly-linux-x64.AppImage](https://github.com/treyhuffine/ri/releases/download/nightly/Ri-Nightly-linux-x64.AppImage), [Ri-Nightly-linux-x64.deb](https://github.com/treyhuffine/ri/releases/download/nightly/Ri-Nightly-linux-x64.deb) |
| Linux arm64 | [Ri-Nightly-linux-arm64.AppImage](https://github.com/treyhuffine/ri/releases/download/nightly/Ri-Nightly-linux-arm64.AppImage), [Ri-Nightly-linux-arm64.deb](https://github.com/treyhuffine/ri/releases/download/nightly/Ri-Nightly-linux-arm64.deb) |

The release notes give the commit, date, and run each file came from, and how to
open Ri on each platform. Send people these links rather than run artifacts.
The release also carries
[`SHA256SUMS`](https://github.com/treyhuffine/ri/releases/download/nightly/SHA256SUMS)
for checking a download, and
[`downloads.json`](https://github.com/treyhuffine/ri/releases/download/nightly/downloads.json),
the list the website reads (docs/publishing.md, "Downloads for the website").

## Nightly builds

**Ri Nightly** runs every day at **03:47 UTC**, away from the top of
an hour and ahead of the separate 07:23 UTC packaged desktop check. GitHub may
delay scheduled runs, by many hours on this repository. The schedule takes effect only after this workflow is
on the default branch.

To publish one without waiting, start it by hand:
`gh workflow run alpha.yml -f nightly=true`. It runs from `main` and is held to
everything below, exactly as a scheduled one is. If it publishes, that day's
scheduled run finds nothing new to build, unless `main` has moved.

The planner requires a successful **Checks** push run for the exact `main`
commit. It skips native runners when every published installer for that
commit already passed lifecycle checks, its files are present, and its publishing
run completed successfully. Missing, older, and unchecked files
are tried again on the next night. A manual run without `nightly` can still rebuild a commit.

Every nightly builds all five targets and enables the real installer
checks below. It publishes only if all five jobs pass. If an installer job fails or is
cancelled, publishing does not start and the previous preview stays in place. The release stays a GitHub
pre-release, is never marked latest, and adds no Nightly update feed.
Stable and Latest are managed by the separate release workflow.

Runs on the same branch are serialized without cancelling a running build.
If GitHub could not assign a Mac, the existing capacity-retry workflow asks
again, up to three times, for the failed jobs only. Test or signing failures
on their own do not trigger these retries.
The publisher uses fixed `nightly` links, checksums, a source archive, provenance
attestations, and per-platform commit and build dates. The existing public
`alpha` release and its assets remain untouched as a legacy preview.
The notes also record which files passed installer lifecycle checks.

## Manual builds

Run **Ri Nightly** (`.github/workflows/alpha.yml`) manually from the
branch to share. `target: all` builds native installers for all five targets:

| Target | Runner | Artifact | Installer |
| --- | --- | --- | --- |
| macos-arm64 | macos-15 | ri-alpha-darwin-arm64 | DMG |
| macos-x64 | macos-15-intel | ri-alpha-darwin-x64 | DMG |
| linux-x64 | ubuntu-22.04 | ri-alpha-linux-x64 | Debian package and AppImage |
| linux-arm64 | ubuntu-22.04-arm | ri-alpha-linux-arm64 | Debian package and AppImage |
| windows-x64 | windows-2025 | ri-alpha-win32-x64 | NSIS .exe |

Each artifact also contains its runtime tarball. On Windows, this is the packaged
runtime payload, not an always-on headless installation. The installer is under
`desktop/`. GitHub requires sign-in to download Actions artifacts, even from a
public repository. Artifacts expire after 14 days.

This workflow always uses `--share`: unsigned Linux and Windows installers. Only Mac and Linux nightlies
include the normal trusted release feed. Other manual builds carry no feed. On macOS it signs with the Developer ID and notarizes once the
Apple secrets exist (docs/publishing.md, "The first release", step 3), then
checks the result with `codesign --verify --deep --strict`, `spctl --assess`
and `xcrun stapler validate` before uploading (`desktop/mac-signing.sh`).
Until then it is ad-hoc signed, for free. With `signing_check` on, the run is a
single Mac job that checks those secrets and builds nothing:
`gh workflow run alpha.yml --ref <branch> -f signing_check=true`.

Every build runs both local speech models through the package it made
(`desktop/voice-engine-smoke.ts`), with one 1.5 GB cache of the models for all
platforms. The models themselves never ship in an installer (docs/voice.md).

GitHub's Mac runners, mostly the Intel ones, sometimes keep the DMG's temporary
volume busy when dmgbuild unmounts it ("Resource busy"). `desktop/package.mjs`
then builds the installers once more and leaves a warning on the run. Each Mac
job also prints every change in which processes had that volume open, under
**Show which processes used the DMG volume**. Once a failure names the process
holding it, stop that before packaging, as is done for Spotlight, and remove the
watcher.

The same runners drop the network now and then, which used to fail notarizing
after Apple already had the app. Packaging now notarizes it itself
(`desktop/notarize.mjs`): an upload that fails before Apple returns a
submission id is sent again, the log prints that id, and the run then checks on
that one submission for up to an hour, retrying timeouts and lost connections.
A stuck run can be looked up with `xcrun notarytool info <id>`.

## Versions and installation

Only nightlies, scheduled or started by hand, set a nightly version. With source version `0.1.11`, a
nightly is `0.1.12-nightly.<UTC date>.<workflow run number>`, for example
`0.1.12-nightly.20270101.9`. The planner chooses one version for every target.
The shell, runtime, build record, release notes, and download manifest carry it.
It sorts above `0.1.11` and below `0.1.12`. Other manual builds and normal releases
keep their source version. Nightly filenames leave the version out.

Ri Nightly has the same app identity, service, and Home as normal Ri. Installing
it replaces the app and uses real tasks, notes, chats, agents, and sign-ins.
Back up first. A newer runtime applies migrations at startup, and an older one
refuses a database whose migration history extends beyond its own. Reinstalling
an older app does not undo those changes. See the guide's Backups page.
Nightly adds no Settings channel. Existing Stable or Latest settings stay in
place on Mac and Linux, and can offer a release newer than the installed nightly.
Fresh nightlies on those platforms carry the same feed and pinned public root
as normal releases, defaulting to Stable. Windows keeps manual updates.

## The rolling Nightly release

Only a nightly from `main`, scheduled or started with `nightly`, ends with **Publish Ri Nightly**
(`desktop/alpha-release.mjs`). Before any public write, the publisher requires
all five successful installer jobs, enabled lifecycle checks, a passed Checks
push run for the exact commit, and matching versions and commits in build.json.
Other manual runs, including main, retests, and signing checks publish nothing.

Publishing moves the `nightly` tag to the built commit and replaces all seven
installers under the fixed names above. It writes SHA256SUMS and downloads.json,
checks GitHub's digests, attests the installers, and calls the website's deploy
hook when VERCEL_DEPLOY_HOOK is set. The notes record each platform's commit,
version, date, run, notarization, and installer qualification. Runtimes, upgrade
fixtures, and qualification reports stay in 14-day Actions artifacts.

The release is a pre-release and never Latest. `release.yml` only starts on
`v*` tags, so `nightly` does not publish a stable release. Only the publish job
can write or attest. Every action is pinned to a full commit.

The workflow token cannot tag a commit whose workflows differ from current
main. That tag write runs before asset replacement, so rejection there leaves
the previous download unchanged. A build or installer failure also leaves the
previous download unchanged.

### The website

ri.app offers Nightly once this release's `downloads.json` exists, and says
nothing about it before then. Keep the old `alpha` release while links to its
files are still in use.

## Installer qualification

Scheduled nightlies always enable `installer_checks` to test the actual installed
bytes. For a manual run it is off by default. These jobs never run because
someone opens a pull request.
The native probes and desktop contracts run before packaging. Installer
artifacts are uploaded before the longer GUI checks, and a matching
`-qualification` artifact records reports and screenshots.

Windows checks install, first-run setup, ACLs, real tool installation, a test
harness chat, terminal and signed CLI use, task and note editing, process cleanup,
reopen, higher-version upgrade, and uninstall while preserving the Home.
The extra higher-version installer is a separate `-upgrade-fixture` artifact,
not an end-user download.

Mac and Linux checks install the real DMG or Debian package, verify native
dependencies and runtime contents, choose a Home, install Codex, chat through a
test harness, edit tasks and notes, and quit, reinstall and reopen with data
preserved. Linux also checks AppImage extract-and-run with Chromium sandboxing
and Debian removal while keeping the Home. Native supervisor checks require an
explicit disposable GitHub-hosted account opt-in. Never run these installer
scripts on the production computer.

To repeat checks without rebuilding unchanged installers, choose their `target`,
enable `installer_checks`, and set `installer_run` to the original alpha run ID.
The source run must include its Windows upgrade fixture for Windows lifecycle
checks. Retests download those exact bytes and upload only new qualification
reports. They do not republish the installer archives.

## Platform limits

Mac requires macOS 13.5 or newer. An ad-hoc signed build is blocked at first
launch: after opening Ri once, use System Settings, Privacy & Security, Open
Anyway. Native Mac notifications need an Apple-issued signing identity, so only
Developer ID builds have them. The release notes say which kind each Mac file is.

Linux builds use Ubuntu 22.04 as the baseline. FUSE mounting, other distributions
and actual recipient hardware need separate checks.

Windows currently targets Intel and AMD x64. Its Home runs while Ri is open.
Scheduled Task startup, background operation after app exit and self-updates
are unavailable. Close Ri before replacing it with a newer installer.
The installer and uninstaller keep the Home. Windows ARM and real provider
account sign-in/chat need separate qualification.

## Consolidation notes

The Windows port keeps the newer main settings, updates, local loopback and
packaging behavior on Mac and Linux. Windows Install and Sign in use the shared
desktop harness helper rather than a second UI and IPC implementation. The
agentex 0.0.50 patch preserves main's OpenCode isolation fix and adds the reviewed
Windows npm-shim and skill-junction fixes. The source branch is pushed to
agentex's own origin without publishing a library version.

The separate Mac/Linux preview workflows and Windows job in `desktop.yml` are
retired in favor of alpha. Old qualification records remain in
`macos-preview.md`, `linux-preview.md`, and `windows-first-version.md` as evidence
of the earlier bytes. Windows edits to the removed in-repository app kit and
included-app staging scripts are left behind because personal apps now live in
their own repositories. The public runtime metadata permission fix is retained,
while Home credentials remain private.

## Consolidation validation

On November 16, 2026, the consolidated branch passed typecheck, scoped lint,
native SQLite/vector, canvas, sharp and PTY probes, 626 desktop tests, and 17
focused service/runtime tests. Frozen installation applied the combined agentex
patch successfully.

After merging newer main through `52f52c33`, the combined source also passed
typecheck, all 626 desktop tests and 225 focused service/runtime and task
lifecycle tests. This preserves the newer chat, recurrence and feedback work.

The complete source suite was not green: the branch had 46 failing tests and
clean main at `7533ab91` had 43. The stable failures reproduced on main. Six
cases covering the differences, including first-message recovery, heartbeat
speed and browser interaction timing, passed in focused reruns on both trees.
No reproducible new source-test failure was found. Installer qualification is
recorded separately for the actual uploaded bytes.

### Qualified Mac installers

Both native Mac targets passed all nine installer checks in
[alpha run 43919521165](https://github.com/treyhuffine/ai-task-manager/actions/runs/43919521165),
built from `dc7be024` on November 16, 2026. The checks installed the real DMGs,
verified signatures and native modules, completed GUI setup, installed Codex,
edited tasks and notes, dispatched a stand-in harness chat, and preserved data
after replacing and reopening the app. Each runtime inventory checked 100,091
payload files with no private Home, environment or Git files or update policy.
Reports and reopened-note screenshots were reviewed.

| Target | Installer download | Qualification report |
| --- | --- | --- |
| Mac Apple silicon | [Artifact ZIP](https://github.com/treyhuffine/ai-task-manager/actions/runs/43919521165/artifacts/14255978938) | [9 checks passed](https://github.com/treyhuffine/ai-task-manager/actions/runs/43919521165/artifacts/14256919540) |
| Mac Intel | [Artifact ZIP](https://github.com/treyhuffine/ai-task-manager/actions/runs/43919521165/artifacts/14257126088) | [9 checks passed](https://github.com/treyhuffine/ai-task-manager/actions/runs/43919521165/artifacts/14258135144) |

| Installer | SHA-256 |
| --- | --- |
| `Ri-0.1.0-arm64.dmg` | `9d14b8c8d1ad662ed480079dc2f28b7ead438c6acc69d210682abf26ab44da77` |
| `Ri-0.1.0.dmg` | `a26aa1ba1e2522d4ec7969b34514372bfabf259b148ce54668c918775d47d4df` |

Download [Ri-Nightly-mac-arm64.dmg](https://github.com/treyhuffine/ri/releases/download/nightly/Ri-Nightly-mac-arm64.dmg) or
[Ri-Nightly-mac-x64.dmg](https://github.com/treyhuffine/ri/releases/download/nightly/Ri-Nightly-mac-x64.dmg), open it and drag Ri into Applications. Open it once. If blocked, use System Settings,
Privacy & Security, Open Anyway. Complete setup and test a real provider sign-in
and chat. Browser-downloaded Gatekeeper handling, real accounts and recipient
hardware remain manual checks. These builds require macOS 13.5 or newer.

The combined run is marked failed because its original Windows attempt failed
before producing an installer. All four Mac and Linux jobs succeeded. Windows
qualification uses a targeted retry instead of rebuilding those unchanged apps.

### Qualified Linux installers

Both native Linux targets passed all 11 installer lifecycle checks in
[alpha run 43919521165](https://github.com/treyhuffine/ai-task-manager/actions/runs/43919521165),
built from `dc7be024` on November 16, 2026. The runtime inventory checked 85,805
payload files per target and found no private Home, environment or Git files
and no configured update feed. The reports and screenshots show the authored
note after reinstalling and reopening.

| Target | Installer download | Qualification report |
| --- | --- | --- |
| Linux x64 | [Artifact ZIP](https://github.com/treyhuffine/ai-task-manager/actions/runs/43919521165/artifacts/14253733119) | [11 checks passed](https://github.com/treyhuffine/ai-task-manager/actions/runs/43919521165/artifacts/14255370755) |
| Linux arm64 | [Artifact ZIP](https://github.com/treyhuffine/ai-task-manager/actions/runs/43919521165/artifacts/14255275247) | [11 checks passed](https://github.com/treyhuffine/ai-task-manager/actions/runs/43919521165/artifacts/14254608151) |

| Installer | SHA-256 |
| --- | --- |
| `ri-desktop_0.1.0_amd64.deb` | `588951d21bc2be78d8a3cd65625619dfcf70cbb5677010d39fac45af86dbd5b5` |
| x64 `Ri-0.1.0.AppImage` | `860ba9ca6f2d91d94c0f498865122b7c6abfa359570b74cfab250c7380f28b35` |
| `ri-desktop_0.1.0_arm64.deb` | `73523bdd125c0540af68817152e7ad237e6d2b5a4328cc8bba5b9b2626393161` |
| arm64 `Ri-0.1.0-arm64.AppImage` | `c79420c7612abc5dac01eb7ff456eae10676e476141c8475264009b979e66161` |

Download [Ri-Nightly-linux-x64.deb](https://github.com/treyhuffine/ri/releases/download/nightly/Ri-Nightly-linux-x64.deb) or
[Ri-Nightly-linux-arm64.deb](https://github.com/treyhuffine/ri/releases/download/nightly/Ri-Nightly-linux-arm64.deb) and open it on Ubuntu or Debian. Complete setup,
sign into a real coding tool, create a task and note in chat, and check them
after quitting and reopening. Actual provider accounts, recipient hardware,
other distributions and FUSE mounting were not exercised by these runner checks.

### Qualified Windows installer

Windows x64 passed all 21 native lifecycle checks in
[alpha run 43925855602](https://github.com/treyhuffine/ai-task-manager/actions/runs/43925855602),
built from `0ac849d7` on November 16, 2026.
[Download the normal installer artifact](https://github.com/treyhuffine/ai-task-manager/actions/runs/43925855602/artifacts/14259216413).
The [qualification report and screenshot](https://github.com/treyhuffine/ai-task-manager/actions/runs/43925855602/artifacts/14258849897)
were reviewed. The separate upgrade fixture is for CI only.

The checks installed NSIS into a path with spaces and Unicode, completed GUI
setup and migrations, verified NTFS access, installed real Codex 0.169.0 and
Claude Code 2.1.325, dispatched a stand-in chat, edited tasks and notes, and ran
the signed CLI in the PowerShell terminal. Windows used the installed bundle
directly without staging a shared runtime release. Quit stopped all owned
processes. Reopen and a higher-version installer kept the data, and uninstall
kept the Home database.

| File | Bytes | SHA-256 |
| --- | --- | --- |
| `Ri-Setup-0.1.0-x64.exe` | 282,709,813 | `11d344fd66c2dc0955bc6caf1ce77f05d7b4a7b0d904e114ae88bab288ae3d1d` |
| `ri-runtime-0.1.0-win32-x64.tar.gz` | 457,276,514 | `9523e6bf80969da666c27843d20a51d53443bc8a7fc152c5dc23934effa59e62` |

An independent read-only audit of the downloaded artifact checked 85,345
runtime archive files, including 85,344 manifest entries. It found no private
Home databases, environment files, Git metadata, private configuration or update
policy. The runtime payload is 1,902,869,682 bytes. The downloaded installer hash
matches the one exercised by the runner. No packaged app was started locally.

For the HP, no terminal commands are needed:

1. In Settings, System, About, confirm 64-bit Intel/AMD Windows 10 version 1809
   or newer, or Windows 11. Windows 7 and 8 cannot run this build.
2. Download [Ri-Nightly-Setup-x64.exe](https://github.com/treyhuffine/ri/releases/download/nightly/Ri-Nightly-Setup-x64.exe) and open it.
   If Windows blocks it, choose **More info**, then **Run anyway**. Installation can take several minutes.
3. Start a new Ri, install Claude Code or Codex using its button, and sign in.
   Ask it to create a task and a note. Open and edit the note, then complete the task.
4. Close and reopen Ri and confirm both remain. Try a replacement installer
   when supplied, then check the same records again. Report the Windows version,
   coding tool and first step that failed. A photo is enough.

Real provider sign-in and model requests, Codex's account-dependent Windows
sandbox, SmartScreen interaction and the HP's hardware remain manual checks.
The preview's app-open lifetime, manual updates and unsigned installation remain
intentional limits. Native Windows supervision and signing can follow separately.

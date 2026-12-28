import { writeDesktopHomeIntent } from '../src/lib/service/desktop-role-intent';
/** Real signed HTTPS download, SQLite migration and ordinary-Node handoff.
 * Uses only a disposable home. No OS trust store or login service is changed. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { desktopPackageLayout } from './package-layout';
import { nativeNavigate, nativeReload } from './acceptance-fixture';
import os from 'node:os';
import https from 'node:https';
import { once } from 'node:events';
import { generateKeyPairSync } from 'node:crypto';
import Database from 'better-sqlite3';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import * as tar from 'tar';
import { generateCaPair, generateLeafPair } from '../src/lib/config/tls-x509';
import { getCaCertPath } from '../src/lib/config/tls';
import { createRuntimeManifest, getRuntimeInstallDir, stageRuntime, installedRuntime } from '../src/lib/service/runtime';
import { writeOrigin } from '../src/lib/service/origin';
import { releasePolicyFile } from '../src/lib/service/release-trust';
import { signEnvelope, signKeys } from './release-keys.mjs';
import { ensureService, serviceRequest, serviceStatus, stopService, type ServiceSession } from '../src/lib/service/client';
import { fileDigest } from '../src/lib/service/checkpoint';
import { readSnapshot } from '../src/lib/service/snapshot';
import type { UpdateRecord } from '../src/lib/service/update';
import type { ReleasePreferences } from '../src/lib/service/update-settings';
import { noteTitleField } from './renderer-locators';
import { waitForAcceptance, waitForHttpsReady } from './acceptance-readiness';

const source = path.resolve(process.argv[2] ?? `release/ri-runtime-0.1.0-${process.platform}-${process.arch}`);
const guiPackage = process.env.RI_UPDATE_SMOKE_GUI;
const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-update-smoke-')));
const fixtureHome = path.join(temporary, 'os-home');
fs.mkdirSync(fixtureHome);
for (const name of Object.keys(process.env)) {
  if (/^(?:RI_|OPENAI_|ANTHROPIC_|GROQ_|BEAMD_|CLAUDE_|CODEX_|CURSOR_|OPENCODE_)/.test(name)) delete process.env[name];
}
Object.assign(process.env, { HOME: fixtureHome, XDG_CONFIG_HOME: path.join(fixtureHome, '.config'), PATH: '/usr/bin:/bin:/usr/sbin:/sbin', RI_ROOT: path.join(temporary, 'home'), RI_INSTALL_ROOT: path.join(temporary, 'installed'), RI_DESKTOP_STATE_DIR: path.join(temporary, 'desktop-state'), RI_DESKTOP: '1', RI_DESKTOP_MODE: 'production', NEXT_DIST_DIR: '.next-desktop' });
writeDesktopHomeIntent();
let server: https.Server | undefined;
let envelope: object;
let keysEnvelope: object;
let archive: string;
let gui: ElectronApplication | undefined;
const guiNavigation: Record<string, unknown> = {};
let result: Record<string, unknown> | undefined;
const UPDATE_PREPARATION_MS = 25 * 60_000;
function waitFor<T>(read: () => Promise<T>, ready: (value: T) => boolean, label: string, timeout = 240_000): Promise<T> {
  return waitForAcceptance(read, ready, label, { timeoutMs: timeout, diagnostics: temporary });
}
/** The service refuses to stop while an update action runs, such as preparing a
 * download after a wait for it timed out. Let that finish so cleanup stops it. */
async function stopFixtureService() {
  const deadline = Date.now() + UPDATE_PREPARATION_MS;
  for (;;) {
    try { await stopService(); return; }
    catch (error) {
      if ((!/service action is in progress/.test((error as Error).message) && (error as NodeJS.ErrnoException).code !== 'ETIMEDOUT') || Date.now() > deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 5_000));
    }
  }
}
let lastUpdatePhase: string | undefined;
async function update() {
  const state = (await serviceRequest<{ update: UpdateRecord & { policy: ReleasePreferences | null } }>('/update')).update;
  if (state.phase !== lastUpdatePhase) {
    console.info(`Observed updater phase ${state.phase}, bytes ${state.bytes ?? 0}`);
    lastUpdatePhase = state.phase;
  }
  return state;
}
async function action(action: string) {
  console.info(`Submitting updater action ${action}`);
  await serviceRequest('/update', 'POST', 30_000, { action });
  console.info(`Updater action ${action} acknowledged`);
}
async function assertSwitch(page: Page, name: string, checked: boolean) {
  const control = page.getByRole('switch', { name, exact: true });
  await control.waitFor();
  await waitFor(() => control.getAttribute('aria-checked'), value => value === String(checked), `${name} ${checked ? 'enabled' : 'disabled'}`, 15_000);
}
/** The rarer controls fold under Advanced, and a reload folds them again. */
async function openAdvanced(page: Page) {
  const advanced = page.locator('details', { has: page.locator('summary', { hasText: 'Advanced' }) });
  await advanced.waitFor();
  if (await advanced.getAttribute('open') === null) await advanced.locator('summary').click();
}
async function exerciseDownloadPreferences(page: Page) {
  console.info('Checking owner download preferences through the desktop UI');
  const automatic = 'Automatic updates';
  const metered = 'Limit downloads on this connection';
  await openAdvanced(page);
  await assertSwitch(page, automatic, false);
  await assertSwitch(page, metered, true);
  // Keep metered mode enabled while testing automatic downloads so this
  // fixture still controls the actual large download explicitly below.
  await page.getByRole('switch', { name: automatic, exact: true }).click();
  await waitFor(update, value => value.policy?.auto === true && value.policy.metered === true, 'automatic download enabled');
  await assertSwitch(page, automatic, true);
  await page.getByRole('switch', { name: automatic, exact: true }).click();
  await waitFor(update, value => value.policy?.auto === false, 'automatic download disabled');
  await page.getByRole('switch', { name: metered, exact: true }).click();
  await waitFor(update, value => value.policy?.metered === false, 'metered preference disabled');
  await nativeReload(gui!, page, guiNavigation);
  await openAdvanced(page);
  await assertSwitch(page, automatic, false);
  await assertSwitch(page, metered, false);
  await page.getByRole('switch', { name: metered, exact: true }).click();
  await waitFor(update, value => value.policy?.metered === true && value.policy.auto === false, 'metered preference restored');
  assert.notEqual((await update()).approved, true, 'Preference changes must never approve activation');
}
async function exerciseMaintenanceWindow(page: Page) {
  console.info('Scheduling, reloading and cancelling an approved maintenance window');
  // Always choose an explicit zone currently well outside 23:00-02:00. This
  // prevents the real controller tick from activating while the test reloads.
  const timeZone = ['UTC', 'America/Denver', 'Asia/Tokyo'].find(zone => {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: zone }).format());
    return hour >= 6 && hour <= 17;
  });
  assert(timeZone, 'The fixture needs a time zone outside its activation window');
  const window = { hour: 23, durationHours: 3, timeZone };
  await openAdvanced(page);
  await assertSwitch(page, 'Use a maintenance window', false);
  await page.getByRole('switch', { name: 'Use a maintenance window', exact: true }).click();
  await page.getByRole('combobox', { name: 'Start time', exact: true }).click();
  await page.getByRole('option', { name: '23:00', exact: true }).click();
  await page.getByRole('combobox', { name: 'Window length', exact: true }).click();
  await page.getByRole('option', { name: '3 hours', exact: true }).click();
  await page.getByRole('textbox', { name: 'Time zone', exact: true }).fill(timeZone);
  // A normal status poll must not reset the still-unsubmitted form.
  await page.waitForResponse(response => new URL(response.url()).pathname === '/api/service' && response.request().method() === 'GET', { timeout: 15_000 });
  assert.equal(await page.getByRole('textbox', { name: 'Time zone', exact: true }).inputValue(), timeZone);
  assert.match(await page.getByRole('combobox', { name: 'Start time', exact: true }).innerText(), /23:00/);
  assert.match(await page.getByRole('combobox', { name: 'Window length', exact: true }).innerText(), /3 hours/);
  await page.getByRole('button', { name: 'Schedule update', exact: true }).click();
  const scheduled = await waitFor(update, value => value.phase === 'waiting' && value.approved === true && value.window?.timeZone === timeZone, 'persisted approval and maintenance window');
  assert.deepEqual(scheduled.window, window);
  await nativeReload(gui!, page, guiNavigation);
  await openAdvanced(page);
  await assertSwitch(page, 'Use a maintenance window', true);
  assert.equal(await page.getByRole('textbox', { name: 'Time zone', exact: true }).inputValue(), timeZone);
  assert.match(await page.getByRole('combobox', { name: 'Start time', exact: true }).innerText(), /23:00/);
  assert.match(await page.getByRole('combobox', { name: 'Window length', exact: true }).innerText(), /3 hours/);
  assert.deepEqual((await update()).window, window);
  await page.getByRole('button', { name: "Don't update yet", exact: true }).click();
  const cancelled = await waitFor(update, value => value.phase === 'ready' && value.approved === false, 'cancelled scheduled activation');
  assert.equal(cancelled.window, undefined);
  await assertSwitch(page, 'Use a maintenance window', false);
}
async function request(session: ServiceSession, route: string, body?: object, method = body ? 'POST' : 'GET') {
  return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const request = https.request(`${session.origin}${route}`, { ca: fs.readFileSync(getCaCertPath()), method, headers: { authorization: `Bearer ${session.token}`, 'content-type': 'application/json' } }, response => {
      let data = ''; response.on('data', chunk => { data += chunk; }); response.on('end', () => { try { resolve({ status: response.statusCode!, body: JSON.parse(data) }); } catch (error) { reject(error); } });
    }); request.on('error', reject); request.end(body && JSON.stringify(body));
  });
}
async function assertMalformedRequestsRejected(session: ServiceSession) {
  // Send raw, unauthenticated targets. URL/fetch helpers normalize these and
  // would miss a parser exception before the application's auth boundary.
  for (const target of ['//', '//[']) {
    const status = await new Promise<number>((resolve, reject) => {
      const probe = https.request(session.origin, { ca: fs.readFileSync(getCaCertPath()), path: target }, response => {
        response.resume(); response.on('end', () => resolve(response.statusCode!));
      });
      probe.setTimeout(5000, () => probe.destroy(new Error('Malformed request probe timed out')));
      probe.on('error', reject); probe.end();
    });
    assert.equal(status, 400);
  }
  assert.equal((await serviceStatus())?.runId, session.runId, 'Malformed traffic must not restart the controller');
  assert.equal((await request(session, '/api/health')).status, 200);
}
async function main() {
try {
  console.info('Staging the first runtime');
  const first = stageRuntime(source);
  console.info('Preparing the candidate runtime and appended migration');
  const candidate = path.join(temporary, 'candidate');
  fs.cpSync(source, candidate, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
  const pkg = path.join(candidate, 'server/package.json');
  // One patch past the staged runtime, so the fixture is always newer. A fixed
  // version stops being an update once Ri ships past it, and the check stays idle.
  const staged = JSON.parse(fs.readFileSync(pkg, 'utf8'));
  const [major, minor, patch] = String(staged.version).split('-')[0].split('.').map(Number);
  const candidateVersion = `${major}.${minor}.${patch + 1}`;
  fs.writeFileSync(pkg, JSON.stringify({ ...staged, version: candidateVersion }));
  const journalFile = path.join(candidate, 'server/drizzle/meta/_journal.json');
  const journal = JSON.parse(fs.readFileSync(journalFile, 'utf8'));
  const last = journal.entries.at(-1);
  const tag = `${String(last.idx + 1).padStart(4, '0')}_desktop_update_smoke`;
  journal.entries.push({ idx: last.idx + 1, version: last.version, when: last.when + 1000, tag, breakpoints: true });
  fs.writeFileSync(journalFile, JSON.stringify(journal));
  fs.writeFileSync(path.join(candidate, 'server/drizzle', `${tag}.sql`), 'CREATE TABLE desktop_update_smoke (id INTEGER PRIMARY KEY, value TEXT NOT NULL);\n');
  const manifest = createRuntimeManifest(candidate);
  archive = path.join(temporary, 'runtime.tar.gz');
  console.info('Compressing the signed update fixture');
  await tar.c({ file: archive, cwd: candidate, gzip: true, portable: true, noMtime: true }, ['node', 'server', 'runtime-manifest.json']);
  const ca = await generateCaPair({ years: 1, clockSkewMs: 1000 });
  const leaf = await generateLeafPair({ caCertPem: ca.certPem, caKeyPem: ca.keyPem, sans: [{ type: 'dns', value: 'localhost' }], days: 1, clockSkewMs: 1000 });
  const caFile = path.join(temporary, 'fixture-ca.pem'); fs.writeFileSync(caFile, ca.certPem);
  server = https.createServer({ key: leaf.keyPem, cert: leaf.certPem }, (req, res) => {
    // The channel's pointer and the release's own file, as desktop/publish-release.mjs
    // writes them. The updater checks the version's file again just before it downloads.
    if ([`/feed/stable-${process.platform}-${process.arch}.json`, `/feed/${manifest.version}-${process.platform}-${process.arch}.json`].includes(req.url!)) res.end(JSON.stringify(envelope));
    else if (req.url === '/feed/keys.json') res.end(JSON.stringify(keysEnvelope));
    else if (req.url === '/runtime.tar.gz') fs.createReadStream(archive).pipe(res);
    else { res.statusCode = 404; res.end(); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `https://localhost:${(server.address() as { port: number }).port}`;
  // A root key vouching for one online key, as desktop/release-keys.mjs makes them.
  const root = generateKeyPairSync('ed25519');
  const online = generateKeyPairSync('ed25519');
  keysEnvelope = signKeys(1, [online.publicKey], root.privateKey);
  const release = { format: 1, sequence: 1, version: manifest.version, channel: 'stable', publishedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(), platform: process.platform, arch: process.arch, minimumUpdater: 1, apiProtocol: 1, configFormat: 1, withdrawn: false, notes: 'Isolated updater smoke', migrationHistory: fileDigest(journalFile), runtime: { id: manifest.id, url: `${origin}/runtime.tar.gz`, sha256: fileDigest(archive), size: fs.statSync(archive).size, unpackedSize: manifest.files.reduce((sum, file) => sum + (file.sha256 ? fs.statSync(path.join(candidate, file.name)).size : 0), 0) + fs.statSync(path.join(candidate, 'runtime-manifest.json')).size } };
  envelope = signEnvelope(release, online.privateKey);
  fs.writeFileSync(releasePolicyFile(), JSON.stringify({ format: 2, feed: `${origin}/feed/`, rootKey: root.publicKey.export({ type: 'spki', format: 'pem' }) }));
  // Off and limited, so this fixture controls the actual large download below.
  writeOrigin({ auto: false, metered: true });
  console.info('Starting the standalone service');
  const initial = await ensureService({ repo: first.repo, node: first.node, env: { ...process.env, NODE_EXTRA_CA_CERTS: caFile } });
  const httpsReadiness = await waitForHttpsReady({ origin: initial.origin, ca: fs.readFileSync(getCaCertPath()), token: initial.token });
  console.info(`Standalone HTTPS ready after ${httpsReadiness.elapsedMs} ms across ${httpsReadiness.attempts} request(s)`);
  await assertMalformedRequestsRejected(initial);
  const created = await request(initial, '/api/notes', { body: 'Keep this note across the update.' });
  assert.equal(created.status, 201);
  const noteId = created.body.id;
  assert.equal(typeof noteId, 'string');
  if (guiPackage) {
    console.info('Attaching the packaged GUI to the same service');
    await request(initial, '/api/user-state', { onboardedAt: new Date().toISOString() }, 'PATCH');
    gui = await _electron.launch({ executablePath: desktopPackageLayout(guiPackage).executable, env: { ...process.env, RI_DESKTOP_ROOT: process.env.RI_ROOT!, RI_DESKTOP_SMOKE: '1' }, timeout: 240_000 });
    const page = await gui.firstWindow();
    await page.waitForURL(url => url.origin === initial.origin, { timeout: 240_000 });
    assert.equal(await page.evaluate(() => typeof window.riDesktop?.notifications), 'function', 'Local Home update smoke requires native notifications');
    const notifications = await page.evaluate(() => window.riDesktop!.notifications!('status'));
    assert.equal(notifications.enabled, false);
    assert.equal(notifications.error, undefined);
    await nativeNavigate(page, `${initial.origin}/?settings=updates`, guiNavigation);
    await exerciseDownloadPreferences(page);
  }
  const unpublished = path.join(process.env.RI_ROOT!, 'unpublished.txt'); fs.writeFileSync(unpublished, 'unpublished work');
  console.info('Downloading a publisher-verified release');
  if (gui) {
    const page = await gui.firstWindow();
    await openAdvanced(page);
    await page.getByRole('button', { name: 'Check for updates', exact: true }).click();
  }
  else await action('check');
  await waitFor(update, v => ['available', 'failed'].includes(v.phase), 'release discovery');
  assert.equal((await update()).phase, 'available');
  if (gui) await (await gui.firstWindow()).getByRole('button', { name: 'Download update', exact: true }).click();
  else await action('download');
  // After the transfer, preparing the release reads its 2.5 GB of small files
  // several times (src/lib/service/release.ts: list, extract, hash, stage, hash).
  // That took 2.5 min on the Linux runners, 7 min on macos-15 and over 10 min on
  // macos-15-intel, so the budget leaves the slowest runner room.
  const downloadStarted = Date.now();
  const downloaded = await waitFor(update, v => ['ready', 'failed'].includes(v.phase), 'verified download', UPDATE_PREPARATION_MS);
  const downloadSeconds = Math.round((Date.now() - downloadStarted) / 1000);
  assert.equal(downloaded.phase, 'ready', downloaded.error);
  if (gui) {
    const page = await gui.firstWindow();
    await exerciseMaintenanceWindow(page);
    await nativeNavigate(page, `${initial.origin}/note/${noteId}`, guiNavigation);
    const title = noteTitleField(page);
    await title.waitFor(); await title.fill('An open desktop survives this update');
    await page.evaluate(() => { (window as unknown as { riUpdateSmokeMarker?: boolean }).riUpdateSmokeMarker = true; });
  }
  console.info('Applying the SQLite migration and handing off the controller');
  await action('apply');
  await waitFor(serviceStatus, v => !!v && v.phase === 'running' && v.runId !== initial.runId, 'new controller', 240_000);
  const current = await serviceRequest<ServiceSession>('/session');
  assert.equal(current.version, candidateVersion); assert.equal(current.origin, initial.origin); assert.notEqual(current.pid, initial.pid);
  assert.equal(installedRuntime()?.id, manifest.id);
  const record = await update(); assert.equal(record.phase, 'committed'); assert(record.checkpoint);
  // The update's snapshot (src/lib/service/snapshot.ts): this Home's database
  // and config from before the update, named for the releases it moved between.
  const snapshot = readSnapshot(record.checkpoint);
  assert.equal(snapshot.from, first.id); assert.equal(snapshot.to, manifest.id);
  const before = new Database(path.join(record.checkpoint, 'database.sqlite'), { readonly: true, fileMustExist: true });
  try {
    assert.equal(before.pragma('integrity_check', { simple: true }), 'ok');
    assert.equal(before.prepare("SELECT name FROM sqlite_master WHERE name='desktop_update_smoke'").get(), undefined, 'The snapshot was taken after the migration');
    assert(before.prepare('SELECT id FROM notes WHERE id = ?').get(noteId), 'The snapshot lacks the note written before the update');
  } finally { before.close(); }
  const db = new Database(path.join(process.env.RI_ROOT!, 'data.db'), { readonly: true });
  try { assert(db.prepare("SELECT name FROM sqlite_master WHERE name='desktop_update_smoke'").get()); }
  finally { db.close(); }
  const note = await request(current, `/api/notes/${noteId}`);
  assert.equal(note.status, 200); assert.equal(note.body.body, 'Keep this note across the update.');
  if (gui) {
    assert.equal(note.body.title, 'An open desktop survives this update');
    const page = await gui.firstWindow();
    await page.waitForFunction(() => !(window as unknown as { riUpdateSmokeMarker?: boolean }).riUpdateSmokeMarker, undefined, { timeout: 60_000 });
    await page.waitForURL(url => url.origin === current.origin && url.pathname === `/note/${noteId}`, { timeout: 60_000 });
    await noteTitleField(page).waitFor();
    assert.equal(await noteTitleField(page).inputValue(), note.body.title);
    // The renderer can observe the new controller before the native helper's
    // two-second monitor refreshes its private capability. Verify that real
    // bridge recovery completes, without assuming both observers are atomic.
    const bridgeStarted = Date.now(); let bridgeAttempts = 0;
    const bridge = await waitFor(async () => {
      bridgeAttempts++;
      return page.evaluate(async () => {
        try { return { ok: true as const, status: await window.riDesktop!.notifications!('status') }; }
        catch (error) { return { ok: false as const, error: String(error) }; }
      });
    }, value => value.ok, 'native notification capability after controller replacement', 15_000);
    assert(bridge.ok);
    assert.equal(bridge.status.enabled, false);
    assert.equal(bridge.status.error, undefined, 'Desktop notification capability did not recover after controller replacement');
    guiNavigation.notificationReconnect = { attempts: bridgeAttempts, elapsedMs: Date.now() - bridgeStarted };
  }
  const after = await request(current, '/api/notes', { body: 'New data after upgrade.' }); assert.equal(after.status, 201);
  assert.equal(fs.readFileSync(unpublished, 'utf8'), 'unpublished work');
  assert(fs.existsSync(first.repo));
  result = { passed: true, httpsReadiness, guiAttached: !!gui, notificationBridgeReconnected: !!gui, guiNavigation, malformedRequestsRejected: true, downloadPreferencesVerified: !!gui, maintenanceWindowVerified: !!gui, originStable: true, publisherVerified: true, migrated: true, controllerReplaced: true, priorRuntimeRetained: true, newWritesAccepted: true, snapshotVerified: true, downloadSeconds, temporary };
} finally {
  if (!result) {
    try {
      const state = JSON.parse(fs.readFileSync(path.join(getRuntimeInstallDir(), 'update.json'), 'utf8'));
      console.info('Incomplete updater state before cleanup:', JSON.stringify({ phase: state.phase, bytes: state.bytes, size: state.release?.runtime?.size, error: state.error }));
    } catch { /* Earlier failures may not have created an update journal. */ }
  }
  if (gui) {
    await Promise.all([
      gui.waitForEvent('close', { timeout: 30_000 }),
      gui.evaluate(({ app }) => { app.quit(); }),
    ]).catch(() => { gui?.process().kill('SIGKILL'); });
  }
  await stopFixtureService().catch(error => console.error('Isolated service cleanup:', error.message));
  server?.closeAllConnections(); await new Promise<void>(resolve => server ? server.close(() => resolve()) : resolve());
  // An assertion thrown here would replace the error that ended the run.
  let leftRunning: Awaited<ReturnType<typeof serviceStatus>> = null;
  try { leftRunning = await serviceStatus(); }
  catch (error) {
    if (result) throw error;
    console.error('Unable to read fixture cleanup status:', (error as Error).message);
  }
  if (result) assert.equal(leftRunning, null, 'Update fixture service was left running');
  else if (leftRunning) console.error(`Update fixture service was left running (pid ${leftRunning.pid}) after the failure below`);
  if (result) {
    // Keep the database, checkpoint, update journal and logs. Successful
    // rehearsals need not retain duplicate GBs of immutable runtime bytes.
    for (const file of [path.join(temporary, 'candidate'), path.join(temporary, 'runtime.tar.gz'),
      path.join(getRuntimeInstallDir(), 'releases'), path.join(getRuntimeInstallDir(), 'downloads')]) {
      fs.rmSync(file, { recursive: true, force: true });
    }
    Object.assign(result, { serviceStopped: true, fixtureRuntimeCopiesRemoved: true });
  }
}
console.info(JSON.stringify(result));

}
void main().catch(error => { console.error(error); process.exitCode = 1; });

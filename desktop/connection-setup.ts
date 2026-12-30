/** Trusted ordinary-Node setup operations. Never expose this module to a remote renderer. */
import { z } from 'zod';
import { PAIRING_CODE_FRAGMENT_KEY, PAIRING_TOKEN_FRAGMENT_KEY } from '../src/constants/app';
import { getInstallationRole } from '../src/lib/config/role';
import { readConnection, writeConnection, rememberDeviceId, rememberedDeviceId, type ConnectionConfig } from '../src/lib/connection/config';
import { fingerprintOfLink, keyFromPairingLink, parsePairingLink, previewPairingLink } from '../src/lib/connection/connect';
import { homeFetch, HomeRequestError, type HomeSummary } from '../src/lib/connection/home-client';
import { fetchHomeApi } from '../src/lib/coordinator/legacy-names';
import { PAIR_PATH } from '../src/lib/devices/pairing-link';
import { thisDeviceFacts } from '../src/lib/home/device-name';
import { readWorkerConfig, writeWorkerConfig } from '../src/lib/worker/config';
import { resolveServiceRole, type ServiceRole } from '../src/lib/service/role';
import { hasDesktopHomeIntent, writeDesktopHomeIntent } from '../src/lib/service/desktop-role-intent';
import { serviceStatus } from '../src/lib/service/client';
import { acquireWorkerLock } from '../src/lib/worker/lock';
import { retireWorkerEnrollment } from '../src/lib/worker/retire-enrollment';
import { exclusiveDatabaseAccess } from '../src/lib/service/maintenance';
import { WORKER_PROTOCOL } from '../src/lib/workers/protocol';
import { runtimeReleaseIdentity, runtimePeerRelease } from '../src/lib/releases/runtime-identity';
import path from 'node:path';
import { createTeamHere, inspectTeamLink, joinTeamWithLink, parseDesktopTeamLink, startTeamHere, type HostedTeam, type JoinedTeam, type TeamLinkSummary } from './team-setup';

const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('inspect') }).strict(),
  z.object({ action: z.literal('create-home') }).strict(),
  z.object({ action: z.literal('connect'), pairingLink: z.string().min(1).max(8192) }).strict(),
  z.object({ action: z.literal('enable-worker'), consent: z.literal(true) }).strict(),
  z.object({ action: z.literal('session') }).strict(),
  // Teams (desktop/team-setup.ts). Reading and joining touch nothing here.
  // Creating and starting a team run with that team's own root.
  z.object({ action: z.literal('inspect-link'), link: z.string().min(1).max(8192) }).strict(),
  z.object({ action: z.literal('join-team'), link: z.string().min(1).max(8192), name: z.string().max(200).optional() }).strict(),
  z.object({
    action: z.literal('create-team'),
    hostedWithPersonalHome: z.boolean().optional(),
    creationId: z.string().regex(/^[A-Za-z0-9_-]{8,80}$/),
    teamName: z.string().max(200),
    ownerName: z.string().max(200),
    port: z.number().int().min(1024).max(65535).optional(),
  }).strict(),
  z.object({ action: z.literal('start-team') }).strict(),
]);
export type ConnectionSetupRequest = z.infer<typeof requestSchema>;
export interface ConnectionSetupStatus {
  role: ServiceRole['role'];
  homeSelected: boolean;
  home: { id: string; url: string; name: string; hostName: string | null } | null;
  deviceId: string | null;
  workerEnrolled: boolean;
  reason?: string;
}
/** This credential is for Electron main only. It must never enter setup renderer state or logs. */
export interface ConnectedViewerSession {
  /** The app bridge versions this Home's pages can use, when it says. */
  nativeBridge?: number[];
  homeUrl: string; homeId: string; homeName: string; deviceId: string | null; signInKey: string;
  /** The Home's key for sign-ins, as its pairing link had it. */
  fingerprint?: string | null;
}
/** A pairing link's destination, verified, before anything is saved. */
export interface PersonalLinkSummary { kind: 'personal'; origin: string; name: string; hostName: string | null }
export type ConnectionSetupResult = ConnectionSetupStatus | ConnectedViewerSession | PersonalLinkSummary | TeamLinkSummary
  | JoinedTeam | Omit<HostedTeam, 'origin'> | { origin: string; certificate: string };
export type ConnectionSetupReply = { ok: true; result: ConnectionSetupResult } | { ok: false; error: string };

/** Desktop accepts only a trusted HTTPS origin, or an explicitly enabled loopback development origin. */
export function parseDesktopPairingLink(raw: string, development = false) {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { throw new Error('Paste the complete pairing link from Devices settings in your Ri.'); }
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(url.hostname);
  if (url.username || url.password || (url.protocol !== 'https:' && !(development && url.protocol === 'http:' && loopback))) {
    throw new Error('Use the HTTPS pairing link from your Ri. Plain HTTP is supported only for local development.');
  }
  // One secret and nothing else: a one-time code on the pair page, or a key at the root (an older Home's link).
  const keys = [...new URLSearchParams(url.hash.slice(1)).keys()];
  const expected = url.pathname === PAIR_PATH ? PAIRING_CODE_FRAGMENT_KEY : url.pathname === '/' ? PAIRING_TOKEN_FRAGMENT_KEY : null;
  if (url.search || keys.length !== 1 || keys[0] !== expected) {
    throw new Error('Use the unmodified pairing link from Devices settings in your Ri.');
  }
  const parsed = parsePairingLink(raw);
  const secret = 'code' in parsed ? parsed.code : parsed.token;
  if (secret.length > 4096 || /[\s\u0000-\u001f\u007f]/.test(secret)) throw new Error('That pairing link is invalid.');
  return parsed;
}

function checkedAddress(connection: ConnectionConfig, development: boolean) {
  // Use the same origin validation for stored records before releasing a credential.
  const parsed = parseDesktopPairingLink(`${connection.homeUrl}/#${PAIRING_TOKEN_FRAGMENT_KEY}=${encodeURIComponent(connection.credential)}`, development);
  if (parsed.homeUrl !== connection.homeUrl) throw new Error('The saved address for your Ri is invalid. Connect it again.');
}

async function jsonAtHome(connection: ConnectionConfig, route: string, body?: unknown): Promise<unknown> {
  // A home on an older release serves its actions at their old address (legacy-names.ts).
  const response = await fetchHomeApi(route, (path) => homeFetch(connection, path, {
    redirect: 'error', ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  }));
  // Never echo an untrusted response, which could contain the credential we sent.
  if (!response.ok) throw new HomeRequestError(response.status >= 500 || response.status === 408 || response.status === 429 ? 'unreachable' : 'error',
    `Your Ri could not complete setup (HTTP ${response.status}). Check its version and device access, then retry.`, response.status);
  const length = Number(response.headers.get('content-length'));
  if (length > 64 * 1024) throw new Error('Your Ri returned an oversized setup response.');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Your Ri returned an empty setup response.');
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 64 * 1024) throw new Error('Your Ri returned an oversized setup response.');
      chunks.push(value);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new Error('Your Ri returned an invalid setup response.'); }
  } finally { await reader.cancel().catch(() => {}); }
}

/**
 * What a one-time link leads to, checked without using it. Everything about
 * this Home and the link's device that could refuse this computer is refused
 * here, since the link can't be used again after it's exchanged for a key.
 */
async function verifiedOffer(link: { homeUrl: string; code: string }, expectedId?: string) {
  const preview = await previewPairingLink(link);
  const home = checkedHome(preview.home, expectedId);
  refuseHostLink(preview.device.id === home.host.id);
  refuseOtherKinds(preview.device.kind);
  return { home, deviceId: preview.device.id, activeDeviceIds: preview.activeDeviceIds };
}

const homeSchema = z.object({ id: z.string().min(1).max(200), kind: z.literal('personal'), name: z.string().min(1).max(200), host: z.object({ id: z.string().min(1), name: z.string(), platform: z.string().nullable() }) });
async function verifiedHome(connection: ConnectionConfig, development: boolean, expectedId?: string): Promise<HomeSummary> {
  checkedAddress(connection, development);
  return checkedHome(await jsonAtHome(connection, '/api/home'), expectedId);
}
function checkedHome(answer: unknown, expectedId?: string): HomeSummary {
  const parsed = homeSchema.safeParse(answer);
  if (!parsed.success) throw new Error('This address did not answer as a personal Ri.');
  if (expectedId && parsed.data.id !== expectedId) throw new Error('This address now belongs to a different Ri. Your saved connection was left unchanged.');
  return parsed.data;
}
function refuseHostLink(isHost: boolean) {
  if (isHost) throw new Error('That link belongs to the computer running your Ri. Make a separate pairing link for this computer in Devices settings.');
}
function refuseOtherKinds(kind: string) {
  if (kind !== 'computer') throw new Error('That pairing link belongs to a phone or another kind of device. Make a separate computer pairing link in Devices settings.');
}

const devicesSchema = z.array(z.object({ id: z.string(), kind: z.string(), status: z.enum(['active', 'revoked']), isHome: z.boolean(), keys: z.array(z.object({ role: z.string(), current: z.boolean() })) }));
async function verifySignInDevice(connection: ConnectionConfig, home: HomeSummary, includeRevoked = false) {
  const devices = devicesSchema.safeParse(await jsonAtHome(connection, `/api/devices${includeRevoked ? '?includeRevoked=1' : ''}`));
  if (!devices.success) throw new Error('Your Ri returned an invalid device list. Check its version and device access, then retry.');
  const current = devices.data.filter(device => device.keys.some(key => key.current));
  if (current.length !== 1 || current[0].status !== 'active') throw new Error('This pairing key does not identify an active device. Make a new pairing link in Devices settings.');
  const device = current[0];
  refuseHostLink(device.isHome || device.id === home.host.id);
  if (!device.keys.some(key => key.current && key.role === 'sign_in')) throw new Error('Use a device sign-in link to connect. A worker credential cannot sign in to the desktop.');
  refuseOtherKinds(device.kind);
  return { deviceId: device.id, devices: devices.data };
}

function inspect(): ConnectionSetupStatus {
  const role = resolveServiceRole();
  const connection = readConnection();
  return {
    role: role.role, homeSelected: hasDesktopHomeIntent(),
    home: connection ? { id: connection.homeId, url: connection.homeUrl, name: connection.homeName, hostName: connection.homeHostName } : null,
    deviceId: connection?.deviceId ?? null, workerEnrolled: role.role === 'worker',
    ...('message' in role ? { reason: role.message } : {}),
  };
}

const registeredSchema = z.object({ ok: z.literal(true), result: z.object({ device: z.object({ id: z.string().min(1) }) }) });
async function registerDevice(connection: ConnectionConfig, home: HomeSummary, preferredId: string | null) {
  const response = registeredSchema.safeParse(await jsonAtHome(connection, '/api/home/actions/register_device', { ...thisDeviceFacts(), deviceId: preferredId }));
  if (!response.success) throw new Error('Your Ri did not register this device. Make a pairing link for this computer in Devices settings.');
  const deviceId = response.data.result.device.id;
  if (deviceId === home.host.id) throw new Error('That link belongs to the computer running your Ri. Make a separate pairing link for this computer in Devices settings.');
  if (preferredId && preferredId !== deviceId) throw new Error('Your Ri could not keep this computer’s existing device identity. Its enrollment was left unchanged.');
  return deviceId;
}

async function connect(pairingLink: string, development: boolean): Promise<ConnectionSetupStatus> {
  const role = resolveServiceRole();
  if (!['first-run', 'retired', 'worker', 'viewer'].includes(role.role)) throw new Error('This installation already has its own Ri. Setup never replaces it or moves its data.');
  const previous = readConnection();
  const link = parseDesktopPairingLink(pairingLink, development);
  const candidate: ConnectionConfig = { version: 1, homeId: '', homeName: 'your Ri', homeUrl: link.homeUrl, homeHostName: null, credential: '', connectedAt: previous?.connectedAt ?? new Date().toISOString(), deviceId: null, fingerprint: fingerprintOfLink(link) };
  let home: HomeSummary;
  let signIn: Awaited<ReturnType<typeof verifySignInDevice>> | null = null;
  /** The device the link signs in, null when that's a new one, and the devices still on this Ri. */
  let offered: { deviceId: string | null; activeDeviceIds: string[] };
  if ('code' in link) {
    const offer = await verifiedOffer(link, previous?.homeId);
    home = offer.home; offered = offer;
  } else {
    candidate.credential = link.token;
    home = await verifiedHome(candidate, development, previous?.homeId);
    signIn = await verifySignInDevice(candidate, home, true);
    offered = { deviceId: signIn.deviceId, activeDeviceIds: signIn.devices.filter(device => device.status === 'active').map(device => device.id) };
  }
  const priorWorker = readWorkerConfig();
  if (priorWorker && priorWorker.homeId !== home.id) throw new Error('This installation has an enrollment for another Ri. Disable it before connecting elsewhere.');
  const preferred = priorWorker?.deviceId ?? previous?.deviceId ?? rememberedDeviceId(home.id);
  // Removal revokes identity as well as keys. A new pairing is the owner's
  // authorization for a replacement, never permission to revive the old id.
  const replacing = preferred && preferred !== offered.deviceId && !offered.activeDeviceIds.includes(preferred);
  const changingAddress = priorWorker && previous && previous.homeUrl !== candidate.homeUrl;
  const change = replacing ? 'reconnecting this removed device' : 'changing the address of your Ri';
  let workerLock: Awaited<ReturnType<typeof acquireWorkerLock>> | undefined;
  if (replacing || changingAddress) {
    const owner = await serviceStatus();
    // Stop is a deliberate local action. A momentarily idle worker could receive
    // new work immediately, so an idle snapshot cannot authorize replacement.
    if ((changingAddress && owner && (owner.worker?.enabled !== false || owner.worker.pid)) || (owner?.worker && (owner.worker.enabled || owner.worker.pid))) throw new Error(`Stop local execution before ${change}. Saved work stays here, and you can enable local execution after reconnecting.`);
    try { workerLock = await acquireWorkerLock(); }
    catch { throw new Error(`Stop the worker running on this device before ${change}.`); }
  }
  try {
    // Nothing on this computer refuses the link now, so it's used.
    if ('code' in link) candidate.credential = await keyFromPairingLink(link);
    signIn ??= await verifySignInDevice(candidate, home, true);
    candidate.homeId = home.id; candidate.homeName = home.name; candidate.homeHostName = home.host.name;
    candidate.deviceId = await registerDevice(candidate, home, replacing ? signIn.deviceId : preferred ?? signIn.deviceId);
    await verifiedHome(candidate, development, home.id);
    const registered = await verifySignInDevice(candidate, home, true);
    if (registered.deviceId !== candidate.deviceId || (replacing && registered.devices.some(device => device.id === preferred && device.status === 'active'))) throw new Error('The device identity changed during setup. Your saved connection was left unchanged. Retry with a pairing link for this computer.');
    // Recheck immediately before publishing. The access lock excludes a managed
    // Home boot; comparison also catches another CLI changing the connection.
    const expectedRole = previous ? 'connected' : 'fresh';
    if (getInstallationRole() !== expectedRole || JSON.stringify(readConnection()) !== JSON.stringify(previous) || JSON.stringify(readWorkerConfig()) !== JSON.stringify(priorWorker)) throw new Error('This installation changed during setup. Nothing was saved.');
    if (replacing) retireWorkerEnrollment(home.id, preferred);
    rememberDeviceId(home.id, candidate.deviceId);
    writeConnection(candidate);
    return inspect();
  } finally { workerLock?.release(); }
}

async function enableWorker(development: boolean): Promise<ConnectionSetupStatus> {
  if (getInstallationRole() !== 'connected') throw new Error('Connect this device to your Ri before enabling local execution.');
  const connection = readConnection()!;
  const home = await verifiedHome(connection, development, connection.homeId);
  const { deviceId: signInDeviceId } = await verifySignInDevice(connection, home);
  const existing = readWorkerConfig();
  if (existing) {
    if (existing.homeId !== connection.homeId || existing.deviceId !== signInDeviceId || (connection.deviceId && existing.deviceId !== connection.deviceId)) throw new Error('This installation has a different worker enrollment. Stop and resolve it before enrolling again.');
    // Never rotate an enrolled worker's key or strand its pending journal on retry.
    return inspect();
  }
  const deviceId = await registerDevice(connection, home, connection.deviceId ?? rememberedDeviceId(home.id));
  const registered = writeConnection({ ...connection, deviceId });
  rememberDeviceId(home.id, deviceId);
  const grant = z.object({ code: z.string().min(1), device: z.object({ id: z.string() }) }).safeParse(await jsonAtHome(registered, '/api/workers/grants', { deviceId }));
  if (!grant.success || grant.data.device.id !== deviceId) throw new Error('Your Ri did not authorize local execution for this device.');
  const enrolled = z.object({ homeId: z.string(), deviceId: z.string(), deviceName: z.string().optional(), workerKey: z.string().min(1) }).safeParse(await jsonAtHome(registered, '/api/workers/enroll', {
    code: grant.data.code, ...thisDeviceFacts(), protocol: WORKER_PROTOCOL,
    version: runtimeReleaseIdentity().version, compatibility: runtimePeerRelease(),
  }));
  if (!enrolled.success || enrolled.data.homeId !== home.id || enrolled.data.deviceId !== deviceId) throw new Error('Your Ri returned an enrollment for a different device. Nothing was enabled.');
  writeWorkerConfig({ homeId: home.id, deviceId, deviceName: enrolled.data.deviceName ?? thisDeviceFacts().name, workerKey: enrolled.data.workerKey, enrolledAt: new Date().toISOString() });
  return inspect();
}

/** Inspect is read-only. Mutations exclude another setup and managed DB boot without opening user data. */
export async function connectionSetup(raw: unknown, options: { development?: boolean } = {}): Promise<ConnectionSetupResult> {
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success) throw new Error('Invalid desktop setup request.');
  const request = parsed.data;
  const development = options.development === true;
  if (request.action === 'inspect') return inspect();
  if (request.action === 'inspect-link') {
    if (parseDesktopTeamLink(request.link, development)) return inspectTeamLink(request.link, development);
    const link = parseDesktopPairingLink(request.link, development);
    const home = 'code' in link
      ? (await verifiedOffer(link)).home
      : await verifiedHome({ version: 1, homeId: '', homeName: 'your Ri', homeUrl: link.homeUrl, homeHostName: null, credential: link.token, connectedAt: new Date().toISOString(), deviceId: null }, development);
    return { kind: 'personal', origin: link.homeUrl, name: home.name, hostName: home.host.name };
  }
  if (request.action === 'join-team') return joinTeamWithLink(request.link, request.name, development);
  if (process.platform === 'win32' && (request.action === 'create-team' || request.action === 'start-team')) {
    throw new Error('Hosting a team is not available in this Windows preview. Start a personal Ri or join a team hosted on another computer.');
  }
  if (request.action === 'start-team') {
    return startTeamHere({ repo: process.env.RI_RUNTIME_REPO ?? path.resolve(__dirname, '../..'), node: process.execPath });
  }
  // Making a team opens its new database, so it takes no exclusive access
  // lock: it's retry-safe by its creation id instead (desktop/team-setup.ts).
  if (request.action === 'create-team') return createTeamHere(request);
  if (request.action === 'session') {
    if (getInstallationRole() !== 'connected') throw new Error('This installation is not connected to a Ri.');
    const connection = readConnection()!;
    const home = await verifiedHome(connection, development, connection.homeId);
    const { deviceId } = await verifySignInDevice(connection, home);
    const localWorker = readWorkerConfig();
    const expectedDeviceId = connection.deviceId ?? (localWorker?.homeId === home.id ? localWorker.deviceId : null);
    if (expectedDeviceId && deviceId !== expectedDeviceId) throw new Error('This sign-in key belongs to a different device. Update the connection to your Ri with a pairing link for this computer before opening it.');
    // A Home too old to say has bridge 1, and a slow answer here isn't a reason to refuse it.
    const version = await jsonAtHome(connection, '/api/version').catch(() => null) as { nativeBridge?: number[] } | null;
    return { homeUrl: connection.homeUrl, homeId: home.id, homeName: home.name, deviceId, signInKey: connection.credential, fingerprint: connection.fingerprint, nativeBridge: version?.nativeBridge };
  }
  let release: () => void;
  try { release = exclusiveDatabaseAccess(); } catch { throw new Error('This installation is busy. Finish its current setup or stop its Ri before changing its role.'); }
  try {
    if (request.action === 'create-home') { writeDesktopHomeIntent(); return inspect(); }
    if (request.action === 'connect') return await connect(request.pairingLink, development);
    return await enableWorker(development);
  } finally { release(); }
}

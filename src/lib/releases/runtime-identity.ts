/** Installation identity, without opening Home data or trusting npm's environment. */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import packageJson from '../../../package.json';
import { CURRENT_COMPATIBILITY, RuntimeCompatibilitySchema, type PeerRelease, type RuntimeCompatibility, localFormatReasons } from './compatibility';

export function runtimeRepository(): string {
  if (process.env.RI_RUNTIME_REPO) return process.env.RI_RUNTIME_REPO;
  // Installed entries sit in server/dist/<cli|service|desktop>. Source
  // invocations keep the project cwd. No home-path guessing or DB access.
  // A global link (`pnpm add -g link:<checkout>`) runs the entry through a
  // symlink, so resolve it to the checkout it points at.
  const entry = process.argv[1];
  if (entry && /[/\\]dist[/\\](?:cli|service|desktop)[/\\]/.test(entry)) return path.resolve(fs.realpathSync(/* turbopackIgnore: true */ path.dirname(entry)), '../..');
  return process.cwd();
}

/** Resolves packages from the installation, not the bundle: what a worker
 * thread loads itself (pdf.js, libheif). */
export function runtimeRequire(): NodeJS.Require {
  return createRequire(path.join(/* turbopackIgnore: true */ runtimeRepository(), 'package.json'));
}
export function readRuntimeCompatibility(repo: string): RuntimeCompatibility | null {
  const file = path.join(repo, 'ri-compatibility.json');
  if (!fs.existsSync(file)) return null;
  return RuntimeCompatibilitySchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}
declare global { var __riServedRelease: PeerRelease | undefined; }
/** The Home's server pins what it is as it starts. Agents rebuild a source
 * Home's checkout in place while the server keeps running, and every open
 * viewer reloads when the release it's told changes (ServiceConnection). Read
 * per request, one `pnpm build` would reload them for a server that hasn't
 * changed. */
export function pinServedRelease(repo = runtimeRepository()): PeerRelease {
  return globalThis.__riServedRelease ??= runtimePeerRelease(repo);
}
const identities = new Map<string, { stamp: string; release: PeerRelease['release'] }>();
/** Without a repo: this process's release, pinned in the Home's server. With
 * one: that installation as it is on disk now. */
export function runtimeReleaseIdentity(repo?: string): PeerRelease['release'] {
  if (repo === undefined && globalThis.__riServedRelease) return globalThis.__riServedRelease.release;
  repo ??= runtimeRepository();
  const file = path.join(repo, '..', 'runtime-manifest.json');
  if (fs.existsSync(file)) {
    const stat = fs.statSync(file);
    const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
    const cached = identities.get(file);
    if (cached?.stamp === stamp) return cached.release;
    const { id, ...manifest } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (manifest.format !== 1 || typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)
      || typeof manifest.version !== 'string' || createHash('sha256').update(JSON.stringify(manifest)).digest('hex') !== id) {
      throw new Error('The bundled runtime identity is invalid. Repair this installation.');
    }
    const release = { version: manifest.version as string, build: id as string, source: 'packaged' as const };
    identities.set(file, { stamp, release });
    return release;
  }
  // A checkout is known by the interface last built in it (scripts/build-interface.mjs).
  const built = path.join(repo, 'dist/interface/current');
  return { version: packageJson.version, build: `source:${fs.existsSync(built) ? fs.readFileSync(built, 'utf8').trim() : packageJson.version}`, source: 'source' };
}
export function runtimePeerRelease(repo?: string): PeerRelease {
  if (repo === undefined && globalThis.__riServedRelease) return globalThis.__riServedRelease;
  repo ??= runtimeRepository();
  return { release: runtimeReleaseIdentity(repo), compatibility: readRuntimeCompatibility(repo) ?? CURRENT_COMPATIBILITY };
}
export function workerUpdateCompatibility(repo: string): string[] {
  const candidate = readRuntimeCompatibility(repo);
  return candidate ? localFormatReasons(candidate) : ['This release has no worker compatibility metadata. Install a bridge release before updating this device.'];
}

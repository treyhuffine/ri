/**
 * `<app> connect [link]` and `<app> disconnect`.
 *
 * Connect this device to your existing Ri (docs/homes-spec.md §3.1). The
 * link is the pairing link from your home's Devices settings, the same one
 * its QR code opens for a phone. Without a link argument it is asked for with
 * hidden input, so it stays out of your shell history. A connected
 * device keeps no data of its own: it opens your home, runs `ri` commands
 * against it, and keeps only its own agent folders' setups.
 */

import { confirm, isCancel, log, outro, password } from '@clack/prompts';
import pc from 'picocolors';
import { Command } from 'commander';
import { APP_SHORT_ID } from '@/constants/app';
import { getInstallationRole } from '@/lib/config/role';
import {
  readConnection,
  rememberDeviceId,
  rememberedDeviceId,
  removeConnection,
  writeConnection,
  type ConnectionConfig,
} from '@/lib/connection/config';
import { changeHomeAddress, ConnectError, keyFromPairingLink, parsePairingLink, saveConnection, verifyPairingLink } from '@/lib/connection/connect';
import { homeFetch } from '@/lib/connection/home-client';
import type { Pairing } from '@/lib/devices/pairing';
import { pairingLink } from '@/lib/devices/pairing-link';
import { thisDeviceFacts } from '@/lib/home/device-name';
import { describeHomeUse, setAsideUnusedHome } from '@/lib/home/set-aside';
import { readLiveServerRuntime } from '@/lib/server-runtime/record';
import { openBrowser } from '../lib/browser';
import { dispatchAction } from '../lib/dispatch';

export interface ConnectOptions {
  insecureHttp?: boolean;
  open?: boolean;
  yes?: boolean;
}

async function askForLink(): Promise<string | null> {
  if (!process.stdin.isTTY) return null;
  const value = await password({
    message: "Paste the pairing link from your Ri's Settings, Devices (hidden)",
    mask: '•',
  });
  return isCancel(value) ? null : String(value);
}

/**
 * Connect, register this device with the home, and open it. Returns false
 * when it didn't connect. Nothing on this device changes until the home
 * has accepted the link: a bad link leaves everything as it was.
 */
export async function runConnect(linkArg: string | undefined, opts: ConnectOptions): Promise<boolean> {
  const role = getInstallationRole();
  if (role === 'connected') {
    const current = readConnection();
    log.error(`This device is already connected to ${current?.homeName} at ${current?.homeUrl}. Run \`${APP_SHORT_ID} disconnect\` first to connect it elsewhere.`);
    return false;
  }
  if (role === 'home') {
    if (readLiveServerRuntime()) {
      log.error('Ri is running from this folder. Stop it first (Ctrl-C where it runs), then connect.');
      return false;
    }
    if (!describeHomeUse().unused) {
      log.error(
        'This folder holds a Ri with data in it, so it stays as it is. To use your other Ri here, move what you ' +
          `need into that one, then retire this one (\`${APP_SHORT_ID} home retire\`, which keeps its data here) and connect.`,
      );
      return false;
    }
  }

  const raw = linkArg ?? (await askForLink());
  if (!raw) {
    log.error(`Pass the pairing link: \`${APP_SHORT_ID} connect '<link>'\`, or run it in a terminal to paste it.`);
    return false;
  }
  let link: ReturnType<typeof parsePairingLink>;
  let home: Awaited<ReturnType<typeof verifyPairingLink>>;
  try {
    link = parsePairingLink(raw);
    home = await verifyPairingLink(link, { allowInsecureHttp: opts.insecureHttp });
  } catch (err) {
    if (err instanceof ConnectError) {
      log.error(err.message);
      return false;
    }
    throw err;
  }

  if (role === 'home') {
    let yes = opts.yes === true;
    if (!yes && process.stdin.isTTY) {
      const answer = await confirm({
        message: `This folder has a new, empty Ri. Set it aside (nothing is deleted) and connect to ${home.name} instead?`,
      });
      yes = answer === true;
    }
    if (!yes) {
      log.info('Nothing changed.');
      return false;
    }
  }

  // The link works once, so it's used only now, when nothing here can still refuse.
  let credential: string;
  try {
    credential = await keyFromPairingLink(link);
  } catch (err) {
    if (err instanceof ConnectError) {
      log.error(err.message);
      return false;
    }
    throw err;
  }
  if (role === 'home') log.info(pc.dim(`Set aside in ${setAsideUnusedHome()}`));

  const connection = saveConnection(link.homeUrl, credential, home);
  const registered = await dispatchAction('register_device', {
    ...thisDeviceFacts(),
    deviceId: rememberedDeviceId(home.id),
  });
  let deviceId: string | null = null;
  if (registered.ok) {
    deviceId = (registered.result as { device: { id: string } }).device.id;
    writeConnection({ ...connection, deviceId });
    rememberDeviceId(home.id, deviceId);
  }
  log.success(`Connected to ${pc.bold(home.name)} on ${home.host.name}, at ${connection.homeUrl}`);
  log.info(
    pc.dim(
      `Your data stays in ${home.name}. Its device, ${home.host.name}, needs to be awake and reachable for this device and your phone to use it.`,
    ),
  );
  if (opts.open ?? true) {
    // An older home's link holds a key and makes no one-time links: it opens as it always did.
    const signIn = 'code' in link && deviceId ? await browserLink(connection, deviceId) : null;
    await openBrowser(signIn ?? connection.homeUrl);
  }
  return true;
}

/**
 * A link of its own for this computer's browser, which signs in apart from
 * the CLI. The one just used is spent, so without this the browser would ask
 * for another. Null when the home doesn't give one: the browser asks then.
 */
async function browserLink(connection: ConnectionConfig, deviceId: string): Promise<string | null> {
  try {
    const res = await homeFetch(connection, `/api/devices/${encodeURIComponent(deviceId)}/keys`, { method: 'POST', body: '{}' });
    const pairing = (await res.json()) as Partial<Extract<Pairing, { type: 'link' }>>;
    return res.ok && pairing.type === 'link' && pairing.code ? pairingLink(connection.homeUrl, pairing.code) : null;
  } catch {
    return null;
  }
}

export function registerConnectCommands(program: Command) {
  program
    .command('connect [link]')
    .description('Connect this device to your existing Ri, with a pairing link from its Devices settings')
    .option('--insecure-http', 'allow a plain http:// address on a home network you trust')
    .option('--no-open', "don't open your Ri in the browser")
    .option('-y, --yes', 'set aside an unused new Ri in this folder without asking')
    .option('--address <url>', 'your Ri answers at a new address: follow it, keeping this device as it is')
    .action(async (link: string | undefined, opts: ConnectOptions & { address?: string }) => {
      if (opts.address) {
        const current = readConnection();
        if (!current) {
          log.error(`This device isn't connected yet. Connect with a pairing link: \`${APP_SHORT_ID} connect '<link>'\`.`);
          process.exitCode = 1;
          return;
        }
        try {
          const moved = await changeHomeAddress(current, opts.address, { allowInsecureHttp: opts.insecureHttp });
          outro(`Following ${moved.homeName} at ${moved.homeUrl}. Restart the worker here if one runs.`);
        } catch (err) {
          if (err instanceof ConnectError) {
            log.error(err.message);
            process.exitCode = 1;
            return;
          }
          throw err;
        }
        return;
      }
      const ok = await runConnect(link, opts);
      if (!ok) process.exitCode = 1;
      else outro('Connected');
    });

  program
    .command('disconnect')
    .description('Disconnect this device from your Ri. Your data stays there.')
    .action(() => {
      const connection = readConnection();
      if (getInstallationRole() !== 'connected' || !connection) {
        console.error('This device is not connected to a Ri.');
        process.exitCode = 1;
        return;
      }
      removeConnection();
      console.log(`Disconnected from ${connection.homeName} (${connection.homeUrl}). Your data stays there.`);
      console.log(pc.dim("This device's agent folders keep their setup files, ready if it connects again."));
    });
}

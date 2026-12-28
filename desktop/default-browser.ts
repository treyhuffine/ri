/**
 * Being the computer's browser. Installing Ri only makes it one of the
 * choices (desktop/package.mjs, desktop/windows-installer.nsh). Choosing it is
 * the person's, from Settings here or in the system's own settings.
 */
import type { App, Shell } from 'electron';

export type DefaultBrowserStatus = 'yes' | 'no' | null;

const SCHEMES = ['http', 'https'] as const;
/** How long the person has to answer the Mac's question. */
const ANSWER_MS = 120_000;
/** The name Windows lists it under (desktop/windows-installer.nsh). */
const WINDOWS_SETTINGS = 'ms-settings:defaultapps?registeredAppUser=Ri';

export interface DefaultBrowserOptions {
  app: Pick<App, 'isPackaged' | 'isDefaultProtocolClient' | 'setAsDefaultProtocolClient' | 'getApplicationInfoForProtocol' | 'getPath'>;
  shell: Pick<Shell, 'openExternal'>;
  platform: NodeJS.Platform;
}

export function createDefaultBrowser({ app, shell, platform }: DefaultBrowserOptions) {
  /** Windows keeps the person's choice apart from what an app registers, and only this asks it. */
  const opensOnWindows = async (scheme: string) => {
    const { path } = await app.getApplicationInfoForProtocol(`${scheme}://`).catch(() => ({ path: '' }));
    return path.toLowerCase() === app.getPath('exe').toLowerCase();
  };
  const isFor = (scheme: string) => (platform === 'win32' ? opensOnWindows(scheme) : Promise.resolve(app.isDefaultProtocolClient(scheme)));

  let asking: ReturnType<typeof setInterval> | undefined;

  return {
    /** Null where it can't be: a copy run from a checkout isn't an app the system knows. */
    async status(): Promise<DefaultBrowserStatus> {
      if (!app.isPackaged) return null;
      return (await Promise.all(SCHEMES.map(isFor))).every(Boolean) ? 'yes' : 'no';
    },
    /** Ask for it. macOS puts its own question to the person, and Windows only lets them choose in its settings. */
    async choose(): Promise<void> {
      if (!app.isPackaged) throw new Error('Only an installed copy of Ri can be your default browser.');
      if (platform === 'win32') return shell.openExternal(WINDOWS_SETTINGS);
      const missing: string[] = [];
      for (const scheme of SCHEMES) if (!(await isFor(scheme))) missing.push(scheme);
      // A Mac asks the person each time, so `https` waits for a yes to `http`, as in Chrome. By then it doesn't ask again.
      const [first, ...rest] = missing;
      for (const scheme of platform === 'darwin' ? [first] : missing) {
        if (scheme && !app.setAsDefaultProtocolClient(scheme)) throw new Error('This computer didn\'t let Ri change it. Choose Ri under default apps in your system settings.');
      }
      if (platform !== 'darwin' || !first || !rest.length) return;
      if (asking) clearInterval(asking);
      const until = Date.now() + ANSWER_MS;
      asking = setInterval(() => {
        const yes = app.isDefaultProtocolClient(first);
        if (!yes && Date.now() < until) return;
        clearInterval(asking);
        if (yes) for (const scheme of rest) if (!app.isDefaultProtocolClient(scheme)) app.setAsDefaultProtocolClient(scheme);
      }, 1_000);
      asking.unref?.();
    },
  };
}

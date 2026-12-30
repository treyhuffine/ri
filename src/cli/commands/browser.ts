/**
 * `ri browser` commands: the operational surface for the agent browser.
 *
 *   open <url>   open a headed window so you can sign into a site (alias: login)
 *   profiles     list the profiles, and which share your sign-ins
 *   import       macOS: import a site's cookies from Chrome/Brave
 *   status       what is running, the configured browser, profiles, activity
 *   doctor       readiness checks
 *   stop         the kill switch: close the browser, whoever is using it
 *
 * The agent-facing verbs (browser_read, browser_act) are Ri actions,
 * reachable as `ri agent browser_read ...`. These commands are for the human.
 *
 * A profile has its own tabs. Yours ("agent", used when you omit --profile) and
 * your agents' are open in one browser and signed in to the same sites. Each
 * profile you made, by its name, and any other name is a separate browser.
 */

import type { Command } from 'commander';
import pc from 'picocolors';
import { dispatchAction } from '@/cli/lib/dispatch';
import { runBrowserDoctor } from '@/lib/browser/doctor';

function printEnvelope(label: string, env: { ok: boolean; result?: unknown; error?: { message: string; suggestion?: string } }) {
  if (env.ok) {
    console.log(pc.green('✓') + ` ${label}`);
    if (env.result !== undefined) console.log(pc.dim(JSON.stringify(env.result, null, 2)));
    return;
  }
  console.log(pc.red('✗') + ` ${label}: ${env.error?.message ?? 'failed'}`);
  if (env.error?.suggestion) console.log(pc.dim(env.error.suggestion));
  process.exitCode = 1;
}

export function registerBrowserCommands(program: Command): void {
  const browser = program.command('browser').description('Control the agent browser');

  browser
    .command('open [url]')
    .alias('login')
    .description('Open a headed window so you can sign into a site (persists to the profile)')
    .option('--profile <name>', 'profile to open (default: the configured default)')
    .action(async (url: string | undefined, opts: { profile?: string }) => {
      const env = await dispatchAction('browser_open', { url, headless: false, profile: opts.profile });
      const profile = (env.result as { profile?: string })?.profile ?? opts.profile ?? 'default';
      printEnvelope(`Opened agent browser (profile: ${profile})`, env);
      if (env.ok) {
        console.log(
          pc.dim(
            url
              ? `Sign in at ${url} in the window that opened. The session is saved to the "${profile}" profile.`
              : `Navigate and sign in. The session is saved to the "${profile}" profile.`,
          ),
        );
      }
    });

  browser
    .command('profiles')
    .description('List the profiles, and which share your sign-ins')
    .action(async () => {
      const env = await dispatchAction('browser_profiles', {});
      printEnvelope('Browser profiles', env);
    });

  browser
    .command('import <domain>')
    .description('Copy a site\'s sign-in from another browser on this computer, so your agents are signed in')
    .option('--source <source>', 'chrome, safari, firefox, edge, brave, arc, zen, vivaldi, opera or chromium', 'chrome')
    .option('--chrome-profile <name>', 'which profile of that browser (default: its default one)')
    .option('--profile <name>', 'target agent profile to import into (default: the configured default)')
    .action(async (domain: string, opts: { source: string; chromeProfile?: string; profile?: string }) => {
      const env = await dispatchAction(
        'browser_import_cookies',
        { domain, source: opts.source, chrome_profile: opts.chromeProfile, profile: opts.profile },
      );
      printEnvelope(`Imported cookies for ${domain}`, env);
    });

  browser
    .command('status')
    .description('Show whether the agent browser is running, the configured browser, profiles, and activity')
    .option('--profile <name>', 'profile to check (default: the configured default)')
    .action(async (opts: { profile?: string }) => {
      const env = await dispatchAction('browser_status', { profile: opts.profile });
      printEnvelope('Browser status', env);
    });

  browser
    .command('doctor')
    .description('Run agent browser readiness checks')
    .action(async () => {
      const checks = await runBrowserDoctor();
      for (const c of checks) {
        const icon = c.ok ? pc.green('✓') : pc.red('✗');
        console.log(`${icon} ${c.name}${c.detail ? pc.dim(`: ${c.detail}`) : ''}`);
      }
      process.exit(checks.every((c) => c.ok) ? 0 : 1);
    });

  browser
    .command('stop')
    .description('Close the agent browser (the kill switch)')
    .option('--profile <name>', 'profile to close (default: the configured default)')
    .action(async (opts: { profile?: string }) => {
      const env = await dispatchAction('browser_close', { profile: opts.profile });
      printEnvelope('Stopped agent browser', env);
    });
}

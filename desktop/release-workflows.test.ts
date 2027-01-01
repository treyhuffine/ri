import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { REPOSITORIES } from './aur-package.mjs';
import { NIGHTLY_FEED } from './nightly-version.mjs';

// The two workflows that publish (docs/publishing.md, docs/alpha-builds.md). They hold the
// signing keys, so what they may run and write is pinned here.
type Step = { id?: string, name?: string, uses?: string, run?: string, if?: string, with?: Record<string, string>, env?: Record<string, string> };
type Job = { 'timeout-minutes'?: string | number, uses?: string, permissions?: Record<string, string>, environment?: string, needs?: string | string[], if?: string, 'runs-on'?: string, steps: Step[], strategy?: { 'fail-fast'?: boolean, matrix: { include?: Record<string, string>[] } } };
type Workflow = { on: { workflow_dispatch?: { inputs: Record<string, { type: string, default: unknown }> } }, permissions: Record<string, string>, env?: Record<string, string>, jobs: Record<string, Job> };

const read = (name: string) => fs.readFileSync(path.resolve(__dirname, '../.github/workflows', name), 'utf8');
const RELEASE = read('release.yml');
const ALPHA = read('alpha.yml');
const release = parse(RELEASE) as Workflow;
const alpha = parse(ALPHA) as Workflow;
const steps = (workflow: Workflow, job: string) => workflow.jobs[job].steps;
const runs = (workflow: Workflow, job: string) => steps(workflow, job).map(step => step.run ?? '').join('\n');
const APPLE_SECRETS = ['APPLE_CERTIFICATE', 'APPLE_CERTIFICATE_PASSWORD', 'APPLE_TEAM_ID', 'KEYCHAIN_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'];

describe.each([['release.yml', RELEASE], ['alpha.yml', ALPHA]])('%s', (name, text) => {
  it('pins external actions and uses the native qualifier from the same commit', () => {
    const uses = [...text.matchAll(/^\s*-?\s*uses:\s*(.+)$/gm)].map(match => match[1].trim());
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) {
      if (line === './.github/workflows/desktop.yml') {
        expect(name).toBe('release.yml');
        continue;
      }
      expect(line).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    }
  });

  it('signs with the Apple secrets, and hands the build only the notarization setup checked', () => {
    const workflow = parse(text) as Workflow;
    const build = steps(workflow, 'build');
    // Every Apple name is a repository secret, and the identity comes from the certificate.
    expect(text).not.toMatch(/vars\.(APPLE|CSC)_|secrets\.CSC_/);
    expect(build.find(step => step.run === 'bash desktop/mac-signing.sh setup')!.env).toEqual(Object.fromEntries(APPLE_SECRETS.map(name => [name, `\${{ secrets.${name} }}`])));
    const packaging = build.find(step => step.env?.CSC_NAME)!;
    expect(packaging.env).toMatchObject({
      CSC_NAME: '${{ steps.apple.outputs.identity }}',
      CSC_KEYCHAIN: '${{ steps.apple.outputs.keychain }}',
      APPLE_TEAM_ID: "${{ steps.apple.outputs.identity && secrets.APPLE_TEAM_ID || '' }}",
      APPLE_ID: "${{ steps.apple.outputs.notary == 'apple-id' && secrets.APPLE_ID || '' }}",
      APPLE_APP_SPECIFIC_PASSWORD: "${{ steps.apple.outputs.notary == 'apple-id' && secrets.APPLE_APP_SPECIFIC_PASSWORD || '' }}",
      APPLE_API_KEY: '${{ steps.apple.outputs.api_key }}',
      APPLE_API_KEY_ID: "${{ steps.apple.outputs.notary == 'api-key' && secrets.APPLE_API_KEY_ID || '' }}",
      APPLE_API_ISSUER: "${{ steps.apple.outputs.notary == 'api-key' && secrets.APPLE_API_ISSUER || '' }}",
    });
    // The certificate's password and the keychain's stay with setup.
    for (const step of build) {
      if (step.run === 'bash desktop/mac-signing.sh setup') continue;
      expect(Object.values(step.env ?? {}).join('\n')).not.toMatch(/secrets\.(APPLE_CERTIFICATE|KEYCHAIN_PASSWORD)/);
    }
    expect(build.find(step => step.run?.startsWith('bash desktop/mac-signing.sh verify'))).toMatchObject({
      run: 'bash desktop/mac-signing.sh verify release/desktop/mac*/Ri.app release/desktop/*.dmg',
      env: { APPLE_TEAM_ID: '${{ secrets.APPLE_TEAM_ID }}' },
    });
    expect(build.find(step => step.run === 'bash desktop/mac-signing.sh cleanup')!.if).toMatch(/^always\(\) && runner.os == 'macOS'/);
  });

  it('rebuilds the website after publishing, and skips that when there is no hook', () => {
    expect(text).toContain('VERCEL_DEPLOY_HOOK: ${{ secrets.VERCEL_DEPLOY_HOOK }}');
    expect(text).toContain('if [ -z "$VERCEL_DEPLOY_HOOK" ]; then');
  });
});

describe('release.yml', () => {
  it('lets each platform finish, and publishes only when every one passed', () => {
    // A failed platform doesn't cancel the rest, so re-running the failed jobs rebuilds only it.
    expect(release.jobs.build.strategy!['fail-fast']).toBe(false);
    // Both matrices must succeed, with no always() or failure() bypass.
    expect(release.jobs.publish.needs).toEqual(['build', 'qualify']);
    expect(release.jobs.qualify).toMatchObject({
      uses: './.github/workflows/desktop.yml', needs: 'keys',
      if: "github.event_name == 'push'", permissions: { contents: 'read' },
    });
    expect(release.jobs.qualify.environment).toBeUndefined();
    expect(release.jobs.qualify).not.toHaveProperty('secrets');
    expect(parse(read('desktop.yml')).on).toHaveProperty('workflow_call');
    expect(release.jobs.publish.if).toBeUndefined();
  });

  it('publishes every release build and excludes qualification artifacts', () => {
    const download = steps(release, 'publish').find(step => step.uses?.startsWith('actions/download-artifact@'))!;
    const pattern = download.with!.pattern;
    expect(pattern).toBeTruthy();
    for (const target of release.jobs.build.strategy!.matrix.include!) {
      expect(path.matchesGlob(`ri-${target.platform}-${target.arch}`, pattern)).toBe(true);
      expect(path.matchesGlob(`ri-qualification-${target.platform}-${target.arch}`, pattern)).toBe(false);
    }
  });

  it('writes to the repository only from the jobs that publish, and attests only there', () => {
    expect(release.permissions).toEqual({ contents: 'read' });
    expect(release.jobs.build.permissions).toBeUndefined();
    expect(release.jobs.publish.permissions).toEqual({ contents: 'write', 'id-token': 'write', attestations: 'write' });
    expect(release.jobs.maintain.permissions).toEqual({ contents: 'write' });
    // Both sign with the release key, which can be scoped to this environment.
    expect(release.jobs.publish.environment).toBe('release');
    expect(release.jobs.maintain.environment).toBe('release');
  });

  it('checks the signing key is listed before building, and signs with it only beside the root public key', () => {
    // Hours of building wait on the check, which runs where the key is.
    expect(release.jobs.keys).toMatchObject({ if: "github.event_name == 'push'", environment: 'release' });
    expect(release.jobs.keys.permissions).toBeUndefined();
    expect(release.jobs.build.needs).toBe('keys');
    expect(runs(release, 'keys')).toContain('node desktop/publish-release.mjs check --existing feed-now');
    for (const job of ['keys', 'publish', 'maintain']) {
      const signing = steps(release, job).filter(step => step.env?.RI_RELEASE_SIGNING_KEY);
      expect(signing.length).toBeGreaterThan(0);
      for (const step of signing) {
        expect(step.env!.RI_RELEASE_SIGNING_KEY).toBe('${{ secrets.RI_RELEASE_SIGNING_KEY }}');
        // The root's public half, a variable. Its private half is never in GitHub.
        expect(step.env!.RI_RELEASE_PUBLIC_KEY).toBe('${{ vars.RI_RELEASE_PUBLIC_KEY }}');
      }
    }
    expect(RELEASE).not.toMatch(/secrets\.RI_RELEASE_ROOT|RI_RELEASE_ROOT_KEY/);
  });

  it('puts the keys file on the feed before the files it vouches for', () => {
    for (const job of ['publish', 'maintain']) {
      const script = runs(release, job);
      const keys = script.indexOf('gh release upload feed feed-next/keys.json --clobber');
      expect(keys).toBeGreaterThan(-1);
      expect(keys).toBeLessThan(script.indexOf('gh release upload feed feed-next/* --clobber'));
    }
  });

  it('pins installations, and the install script, to releases.ri.app', () => {
    expect(release.env).toEqual({ RI_RELEASE_FEED: 'https://releases.ri.app/' });
    expect(runs(release, 'publish')).toContain('--feed "$RI_RELEASE_FEED"');
    // Only the Mac and Linux builds carry the feed. Nothing on Windows reads one yet.
    expect(steps(release, 'build').find(step => step.name === 'Build')!.env).not.toHaveProperty('RI_RELEASE_FEED');
  });

  it('builds Windows, attaching its installer with no feed entry', () => {
    expect(release.jobs.build.strategy!.matrix.include).toContainEqual({ os: 'windows-2025', platform: 'win32', arch: 'x64' });
    expect(runs(release, 'build')).toContain('Windows) RI_RELEASE_FEED= RI_RELEASE_PUBLIC_KEY_FILE= bash desktop/windows-package.sh --share ;;');
    expect(steps(release, 'build').find(step => step.name === "Describe this platform's release")!.if).toBe("runner.os != 'Windows'");
    const upload = steps(release, 'build').find(step => step.uses?.startsWith('actions/upload-artifact@'))!;
    expect(upload.with!.path.split('\n')).toEqual(expect.arrayContaining(['release/build.json', 'release/desktop/*.exe', '!release/ri-runtime-*-win32-*.tar.gz']));
    // Optional signing runs only when its secret exists.
    const signing = steps(release, 'build').find(step => step.name === 'Sign the Windows installer (optional)')!;
    expect(signing.if).toBe("runner.os == 'Windows' && env.WINDOWS_SIGNING == 'true'");
  });

  it('builds and attaches the Linux deb beside the AppImage, with no feed entry', () => {
    const upload = steps(release, 'build').find(step => step.uses?.startsWith('actions/upload-artifact@'))!;
    expect(upload.with!.path.split('\n')).toEqual(expect.arrayContaining(['release/desktop/*.AppImage', 'release/desktop/*.deb']));
    expect(runs(release, 'build')).toContain('set -- release/desktop/*.deb');
    expect(runs(release, 'publish')).toContain("-o -name '*.deb'");
    // The feed's metadata names one shell file per platform, the AppImage, never the deb.
    expect(runs(release, 'build')).toContain('for candidate in release/desktop/*.zip release/desktop/*.AppImage; do');
  });

  it('uploads only the files it gathered, from a folder the checkout does not have', () => {
    // v0.1.0's first publish uploaded assets/*, which swept in the repository's own
    // assets/brand folder and failed after the feed was signed.
    const publish = runs(release, 'publish');
    const created = /gh release create "v\$VERSION" (\S+)\/\* /.exec(publish);
    expect(created?.[1]).toBe('release-files');
    expect(fs.existsSync(path.resolve(__dirname, '..', created![1]))).toBe(false);
    expect(publish).toContain(`mkdir -p payloads ${created![1]}`);
  });

  it('attaches the source of the FFmpeg build it ships, stable and alpha', () => {
    const publish = steps(release, 'publish');
    const source = publish.findIndex(step => step.run === 'assets/audio-decoder/build.sh --source release-files');
    expect(source).toBeGreaterThan(-1);
    expect(source).toBeLessThan(publish.findIndex(step => step.run?.includes('gh release create "v$VERSION"')));
    const rolling = steps(alpha, 'publish');
    expect(rolling.find(step => step.uses?.startsWith('actions/checkout@'))!.with!['sparse-checkout']).toContain('assets/audio-decoder/build.sh');
    expect(runs(alpha, 'publish')).toContain('gh release upload nightly "$RUNNER_TEMP"/source/* --clobber');
  });

  it('checksums, attests, then publishes each version with its downloads list', () => {
    const publish = steps(release, 'publish');
    const order = (match: (step: Step) => boolean) => publish.findIndex(match);
    const gather = order(step => step.run?.includes('release-downloads.mjs version') ?? false);
    const attest = order(step => step.uses?.startsWith('actions/attest-build-provenance@') ?? false);
    const upload = order(step => step.run?.includes('gh release create "v$VERSION"') ?? false);
    expect(gather).toBeGreaterThan(-1);
    expect(gather < attest && attest < upload).toBe(true);
    expect(publish[attest].with).toEqual({ 'subject-checksums': 'release-files/SHA256SUMS' });
    expect(runs(release, 'publish')).toContain('release-downloads.mjs channel --record release-files/downloads.json --channel latest --out feed-next');
    const maintain = runs(release, 'maintain');
    expect(maintain).toContain('release-downloads.mjs channel --record record/downloads.json --channel stable --out feed-next');
    expect(maintain).toContain('release-downloads.mjs withdraw --existing feed-now --version "$VERSION" > stale.txt');
    expect(maintain).toContain('gh release delete-asset feed "$name" --yes');
  });
});

describe('desktop.yml', () => {
  const target = parse(read('desktop-target.yml')) as Workflow;
  const desktop = parse(read('desktop.yml')) as Workflow;

  it('tries each app out as soon as it is built, whatever its tests say', () => {
    expect(desktop.jobs.build.uses).toBe('./.github/workflows/desktop-target.yml');
    expect(desktop.jobs.build.strategy!['fail-fast']).toBe(false);
    expect(Object.fromEntries(Object.entries(target.jobs).map(([name, job]) => [name, job.needs]))).toEqual({
      tests: undefined, package: undefined, service: 'package', app: 'package',
    });
  });

  it('leaves computers out only when a run by hand asks, never for a release', () => {
    const { workflow_call, workflow_dispatch } = desktop.on as { workflow_call: unknown } & Workflow['on'];
    expect(workflow_call).toBeNull();
    expect(workflow_dispatch!.inputs.only).toMatchObject({ type: 'choice', default: 'all' });
    expect((desktop.jobs.build as unknown as { with: Record<string, string> }).with.wanted).toMatch(/^\$\{\{ !inputs\.only \|\| inputs\.only == 'all' \|\| startsWith\(/);
    for (const job of ['tests', 'package']) expect(target.jobs[job].if).toBe('inputs.wanted');
    for (const job of ['service', 'app']) expect(target.jobs[job].if).toBeUndefined();
  });

  it('runs every packaged walkthrough once', () => {
    const smokes = (...jobs: string[]) => jobs.flatMap(job => {
      // Linux and Mac run the same ones, through a virtual display or not.
      const names = steps(target, job).flatMap(step => [...new Set([...(step.run ?? '').matchAll(/([a-z-]+)-smoke\b|scripts\/smoke-([a-z-]+)/g)].map(match => match[1] ?? match[2]))]);
      return names.map(name => `${job}: ${name}`);
    });
    expect(smokes('tests', 'package', 'service', 'app')).toEqual([
      'service: search', 'service: voice-engine', 'service: service-lifecycle', 'service: service-lifecycle', 'service: recovery', 'service: recovery', 'service: update', 'service: phone-web-app',
      'app: companion', 'app: version', 'app: interaction', 'app: endurance', 'app: oauth', 'app: notifications', 'app: background', 'app: multi-window', 'app: native-features', 'app: capture', 'app: voice',
    ]);
  });

  it('skips the types in its own build only, beside the job that checks them', () => {
    expect(steps(target, 'package').find(step => step.env?.RI_SKIP_BUILD_TYPES)!.run).toContain('pnpm desktop:package');
    expect(runs(target, 'tests')).toContain('pnpm ts');
    // What people install, and what pull requests wait on, is still built with them.
    for (const name of ['release.yml', 'alpha.yml', 'checks.yml']) expect(read(name)).not.toContain('RI_SKIP_BUILD_TYPES');
  });

  it('hands the app its walkthroughs every file they open', () => {
    // The companion and recovery walkthroughs also run the checkout's own copy of Ri.
    expect(runs(target, 'package')).toContain('"${{ inputs.package }}" dist .next-desktop |');
  });

  it('asks for a computer again only when GitHub had none, a few times, and never for a release', () => {
    const retry = parse(read('desktop-retry.yml')) as Workflow & { on: { workflow_run: { workflows: string[], types: string[] } }, name: string };
    expect(retry.on).toEqual({ workflow_run: { workflows: [(desktop as unknown as { name: string }).name, (alpha as unknown as { name: string }).name], types: ['completed'] } });
    expect(retry.permissions).toEqual({ actions: 'write', checks: 'read' });
    // A run someone cancelled ends as "cancelled", and one that lost a computer as "failure".
    expect(retry.jobs.retry.if).toBe("github.event.workflow_run.conclusion == 'failure' && github.event.workflow_run.run_attempt < 4");
    expect(steps(retry, 'retry').filter(step => step.uses)).toEqual([]);
    expect(runs(retry, 'retry')).toContain('$reason == *"not acquired by Runner"*');
  });

  it('can only read the repository, and leaves nothing publishing would pick up', () => {
    expect(target.permissions).toEqual({ contents: 'read' });
    expect(desktop.permissions).toEqual({ contents: 'read' });
    expect(read('desktop-target.yml')).not.toMatch(/secrets[.:]/);
    const published = [steps(release, 'publish'), steps(alpha, 'publish')].map(list => list.find(step => step.uses?.startsWith('actions/download-artifact@'))!.with!.pattern);
    const names = Object.keys(target.jobs).flatMap(job => steps(target, job)).filter(step => step.uses?.startsWith('actions/upload-artifact@')).map(step => step.with!.name);
    expect(new Set(names).size).toBe(names.length);
    for (const { platform, arch } of desktop.jobs.build.strategy!.matrix.include!) for (const name of names) {
      const uploaded = name.replace('${{ inputs.platform }}', platform).replace('${{ inputs.arch }}', arch);
      expect(uploaded).not.toContain('$');
      for (const pattern of published) expect(path.matchesGlob(uploaded, pattern)).toBe(false);
    }
  });
});

describe('release notes', () => {
  const folder = path.resolve(__dirname, 'release-notes');
  it('uses a version\'s own notes when it has them, and the feat and fix subjects otherwise', () => {
    const script = runs(release, 'publish');
    const own = script.indexOf('if [ -f "desktop/release-notes/$VERSION.txt" ]; then cp "desktop/release-notes/$VERSION.txt" notes.txt');
    expect(own).toBeGreaterThan(-1);
    expect(script.indexOf("grep -E '^(feat|fix)(\\(|:)' > notes.txt")).toBeGreaterThan(own);
    expect(own).toBeLessThan(script.indexOf('publish-release.mjs publish'));
  });
  it.each(fs.readdirSync(folder))('keeps %s plain, short and in the site voice', file => {
    expect(file).toMatch(/^\d+\.\d+\.\d+\.txt$/);
    const text = fs.readFileSync(path.join(folder, file), 'utf8');
    const lines = text.trimEnd().split('\n');
    // The update card shows three lines, and publishing keeps the first 10,000 characters.
    expect(text.length).toBeLessThan(2000);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const line of lines) {
      expect(line.trim()).not.toBe('');
      expect(line).not.toMatch(/^\s*(#|[-*] )/);
      expect(line).not.toMatch(/[\u2014\u2013;]/);
    }
  });
});

describe('alpha.yml', () => {
  it('schedules complete nightly previews and serializes runs on each branch', () => {
    const workflow = alpha as Workflow & { on: { schedule: { cron: string }[] }, concurrency: { group: string, 'cancel-in-progress': boolean } };
    expect(workflow.on.schedule).toEqual([{ cron: '47 3 * * *' }]);
    expect(workflow.concurrency).toEqual({ group: 'alpha-${{ github.ref }}', 'cancel-in-progress': false });
    const planner = steps(alpha, 'targets').find(step => step.id === 'select')!;
    expect(planner).toMatchObject({ run: 'node desktop/alpha-plan.mjs', env: { GH_TOKEN: '${{ github.token }}', NIGHTLY: "${{ github.event_name == 'schedule' || inputs.nightly }}" } });
    expect(alpha.on.workflow_dispatch!.inputs.nightly).toMatchObject({ type: 'boolean', default: false });
    expect(alpha.jobs.build.if).toBe("needs.targets.outputs.needed == 'true'");
    expect(alpha.jobs.publish.needs).toEqual(['targets', 'build']);
    expect(alpha.jobs.publish.if).toContain("needs.targets.outputs.nightly_version != '' && needs.build.result == 'success'");
    expect(alpha.jobs.publish.if).toContain("needs.targets.outputs.needed == 'true'");
    expect(alpha.jobs.publish.if).toContain("github.ref == 'refs/heads/main'");
    expect(alpha.jobs.build['timeout-minutes']).toBe("${{ needs.targets.outputs.installer_checks == 'true' && 240 || 150 }}");
    const versionStep = steps(alpha, 'build').find(step => step.name === 'Set the nightly version')!;
    expect(versionStep.if).toBe("needs.targets.outputs.nightly_version != ''");
    expect(versionStep.env!.RI_NIGHTLY_VERSION).toBe('${{ needs.targets.outputs.nightly_version }}');
    expect(steps(alpha, 'build').indexOf(versionStep)).toBeGreaterThan(steps(alpha, 'build').findIndex(step => step.name === 'Check desktop contracts'));
    expect(steps(alpha, 'build').indexOf(versionStep)).toBeGreaterThan(steps(alpha, 'build').findIndex(step => step.name === 'Check native Windows contracts'));
    const publisher = steps(alpha, 'build').find(step => step.name === 'Configure the normal release feed for Nightly')!;
    expect(publisher.if).toBe("needs.targets.outputs.nightly_version != '' && runner.os != 'Windows'");
    expect(publisher.env!.RI_RELEASE_PUBLIC_KEY).toBe('${{ vars.RI_RELEASE_PUBLIC_KEY }}');
    // The same feed the installer check looks for in a nightly.
    expect(publisher.run).toContain(`RI_RELEASE_FEED=${NIGHTLY_FEED}`);
    expect(publisher.run).toContain('RI_RELEASE_PUBLIC_KEY_FILE=$RUNNER_TEMP/release-public.pem');
    const build = steps(alpha, 'build');
    for (const name of ['Exercise Windows install, chat, quit, reopen, upgrade and uninstall', 'Exercise macOS install and persistence', 'Exercise Linux install, persistence, AppImage and uninstall']) {
      expect(build.find(step => step.name === name)!.if).toContain("needs.targets.outputs.installer_checks == 'true'");
    }
    expect(build.find(step => step.name === 'Build desktop installers')!.env!.UPGRADE_TEST).toContain("needs.targets.outputs.installer_checks == 'true' && '--upgrade-test'");
    expect(steps(alpha, 'publish').find(step => step.id === 'publish')!.env!.RI_ALPHA_INSTALLER_CHECKS).toBe('${{ needs.targets.outputs.installer_checks }}');
  });
  it('writes and attests only from the publish job', () => {
    expect(alpha.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(alpha.jobs.build.permissions).toBeUndefined();
    expect(alpha.jobs.publish.permissions).toEqual({ contents: 'write', actions: 'read', 'id-token': 'write', attestations: 'write' });
    const attest = steps(alpha, 'publish').find(step => step.uses?.startsWith('actions/attest-build-provenance@'))!;
    expect(attest).toMatchObject({ if: "steps.publish.outputs.published == 'true'", with: { 'subject-checksums': '${{ steps.publish.outputs.subjects }}' } });
  });

  it('packages Windows through the wrapper that lets Node\'s abort on exit through', () => {
    expect(runs(alpha, 'build')).toContain('if [ "$RUNNER_OS" = Windows ]; then bash desktop/windows-package.sh "${args[@]}"');
    expect(runs(alpha, 'build')).toContain('args=(--share --skip-build)');
  });

  it('records each build for the downloads list, and checks out what publishing reads', () => {
    expect(runs(alpha, 'build')).toContain('node desktop/release-downloads.mjs build --out release/build.json');
    const upload = steps(alpha, 'build').find(step => step.uses?.startsWith('actions/upload-artifact@') && step.with?.name === 'ri-alpha-${{ matrix.platform }}-${{ matrix.arch }}')!;
    expect(upload.with!.path.split('\n')).toContain('release/build.json');
    const checkout = steps(alpha, 'publish')[0];
    expect(checkout.with!['sparse-checkout'].trim().split('\n')).toEqual(['assets/audio-decoder/build.sh', 'desktop/alpha-release.mjs', 'desktop/release-downloads.mjs', 'package.json']);
  });

  it('checks the Apple signing secrets on their own, building and publishing nothing', () => {
    expect(alpha.on.workflow_dispatch!.inputs.signing_check).toMatchObject({ type: 'boolean', default: false });
    const signing = alpha.jobs.signing;
    expect(signing).toMatchObject({ if: '${{ inputs.signing_check }}', 'runs-on': 'macos-15' });
    expect(signing.permissions).toBeUndefined();
    expect(signing.needs).toBeUndefined();
    // Only the script is checked out, so nothing else runs beside the secrets.
    expect(signing.steps[0]).toMatchObject({ uses: expect.stringMatching(/^actions\/checkout@/), with: { 'sparse-checkout': 'desktop/mac-signing.sh' } });
    expect(signing.steps.slice(1)).toEqual([
      { name: 'Check the certificate, identity and notarization sign-in', env: Object.fromEntries(APPLE_SECRETS.map(name => [name, `\${{ secrets.${name} }}`])), run: 'bash desktop/mac-signing.sh check' },
      { name: 'Remove the Developer ID from this runner', if: 'always()', run: 'bash desktop/mac-signing.sh cleanup' },
    ]);
    // The builds wait on targets, and publishing on the builds, so neither starts.
    expect(alpha.jobs.targets.if).toBe('${{ !inputs.signing_check }}');
    expect(alpha.jobs.build.needs).toBe('targets');
    expect(alpha.jobs.publish.if).toContain('!inputs.signing_check');
  });
});

describe('aur.yml', () => {
  const AUR = read('aur.yml');
  const aur = parse(AUR) as Workflow & { on: Record<string, unknown> };

  it('pins every action to a full commit, with its version beside it', () => {
    const uses = [...AUR.matchAll(/^\s*-?\s*uses:\s*(.+)$/gm)].map(match => match[1].trim());
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) expect(line).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  });

  it('can only read the repository, from every job', () => {
    expect(aur.permissions).toEqual({ contents: 'read' });
    for (const job of Object.values(aur.jobs)) expect(job.permissions).toBeUndefined();
  });

  it('publishes only from main, through the aur environment that holds the key', () => {
    const publish = aur.jobs.publish;
    expect(publish.environment).toBe('aur');
    for (const guard of ["github.event_name != 'pull_request'", "(github.repository == 'treyhuffine/ri' || github.repository == 'dynamismlabs/ri')", "github.ref == 'refs/heads/main'", "startsWith(needs.package.outputs.result, 'publish ')"]) expect(publish.if).toContain(guard);
    // The key reaches only the step that pushes, in the job that never builds or runs the package.
    expect(AUR.match(/secrets\.AUR_SSH_PRIVATE_KEY/g)).toHaveLength(1);
    expect(publish.steps.find(step => step.env?.AUR_SSH_PRIVATE_KEY)!.run).toContain('git push origin HEAD:master');
    expect(JSON.stringify(aur.jobs.package)).not.toContain('secrets.');
  });

  it("trusts only the AUR's published host key, and refuses an AUR that moved since planning", () => {
    const push = runs(aur, 'publish');
    expect(push).toContain("echo 'aur.archlinux.org ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEuBKrPzbawxA/k2g6NcyV5jmqwJ2s+zpgZGZ7tpLIcN'");
    expect(push).toContain('StrictHostKeyChecking=yes');
    expect(push).not.toContain('ssh-keyscan');
    expect(push).toMatch(/\[ "\$head" = "\$PLANNED_HEAD" \] \|\| \{/);
  });

  it("checks each deb against its signing certificate, not the attestation's own claims", () => {
    const download = runs(aur, 'package');
    expect(download).toContain('--repo "$2" --signer-workflow "$2/.github/workflows/release.yml" --source-ref "refs/tags/v$VERSION"');
    // Only Ri's own repository, where it is now or was: if neither built the deb, the step fails.
    expect([...download.matchAll(/built_by "\$deb" (\S+)/g)].map(match => match[1])).toEqual(REPOSITORIES);
    expect(download).toContain(REPOSITORIES.map(repo => `built_by "$deb" ${repo}`).join(' || ') + '\n');
    expect(download).not.toContain('statement.predicate');
  });

  it('reads the stable channel from its signed entry, with the release root key', () => {
    const decide = aur.jobs.decide.steps.find(step => step.run?.includes('aur-package.mjs decide'))!;
    expect(decide.env!.RI_RELEASE_PUBLIC_KEY).toBe('${{ vars.RI_RELEASE_PUBLIC_KEY }}');
  });

  it('installs the package, opens its window as an ordinary user with the sandbox, and removes it', () => {
    const checks = runs(aur, 'package');
    expect(checks).toContain('pacman -U --noconfirm pkg/ri-bin-*.pkg.tar.zst');
    expect(checks).toMatch(/su tester -c '.*node desktop\/aur\/window-smoke\.mjs/);
    expect(checks).toContain('pacman -R --noconfirm ri-bin');
    expect(fs.readFileSync(path.resolve(__dirname, 'aur/window-smoke.mjs'), 'utf8')).toContain('chromiumSandbox: true');
  });
});

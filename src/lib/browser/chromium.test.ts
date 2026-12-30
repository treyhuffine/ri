import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it, expect } from 'vitest';
import { ordinaryUserAgent, resolveChromium } from './chromium';

describe('resolveChromium', () => {
  it('honors a configured path that exists', () => {
    // This test file exists, so it is a valid stand-in for a pinned binary path.
    const resolved = resolveChromium(__filename);
    expect(resolved?.executablePath).toBe(__filename);
  });

  it('ignores a configured path that does not exist and falls back to autodetect', () => {
    // Falls back to whatever is installed (or null). Either way it must not
    // return the bogus configured path.
    const resolved = resolveChromium('/definitely/not/a/real/browser/binary');
    expect(resolved?.executablePath).not.toBe('/definitely/not/a/real/browser/binary');
  });
});

describe('ordinaryUserAgent', () => {
  let folder = '';
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));
  const browser = (answer: string) => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-chromium-'));
    const file = path.join(folder, 'browser');
    fs.writeFileSync(file, `#!/bin/sh\n${answer}\n`, { mode: 0o755 });
    return file;
  };

  it.skipIf(process.platform === 'win32')('is the one it has with a window, by the version it says it is', async () => {
    expect(await ordinaryUserAgent(browser('echo "Brave Browser 151.1.93.138 "'), 'darwin')).toBe('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36');
    expect(await ordinaryUserAgent(browser('echo "Chromium 98.0.4758.102 snap"'), 'linux')).toMatch(/\(X11; Linux x86_64\).* Chrome\/98\.0\.0\.0 /);
  });

  it.skipIf(process.platform === 'win32')('is left alone when the version can\'t be told', async () => {
    expect(await ordinaryUserAgent(browser('echo "Something 7.5"'), 'darwin')).toBeNull();
    expect(await ordinaryUserAgent(browser('exit 3'), 'darwin')).toBeNull();
    expect(await ordinaryUserAgent('/definitely/not/here', 'linux')).toBeNull();
  });

  it('is by the newest version installed on Windows, without starting it', async () => {
    const file = browser('exit 1');
    for (const version of ['99.0.4844.51', '151.0.7922.34', '150.0.7871.12', 'SetupMetrics']) fs.mkdirSync(path.join(folder, version));
    expect(await ordinaryUserAgent(file.replaceAll('\\', '/'), 'win32')).toMatch(/\(Windows NT 10\.0; Win64; x64\).* Chrome\/151\.0\.0\.0 /);
  });
});

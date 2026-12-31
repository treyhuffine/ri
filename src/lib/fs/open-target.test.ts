import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ detect: vi.fn(), spawn: vi.fn() }));
vi.mock('./detect-apps', () => ({ detectInstalledApp: mocks.detect }));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));

import { openInTarget } from './open-target';

beforeEach(() => {
  mocks.detect.mockReset();
  mocks.spawn.mockReset().mockImplementation(() => Object.assign(new EventEmitter(), { unref: vi.fn() }));
});

describe('opening a detected editor', () => {
  it('uses the exact detected launcher with project and file arguments intact', async () => {
    const command = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code';
    mocks.detect.mockResolvedValue({ target: 'vscode', command });
    const result = await openInTarget('vscode', '/project with spaces/a.ts', { line: 12, column: 3, projectDir: '/project with spaces' });
    expect(result).toEqual({ ok: true });
    expect(mocks.spawn).toHaveBeenCalledWith(command, ['/project with spaces', '--goto', '/project with spaces/a.ts:12:3'], expect.objectContaining({ detached: true, stdio: 'ignore' }));
  });

  it('opens Cursor in its IDE even when its Agents Window is active', async () => {
    mocks.detect.mockResolvedValue({ target: 'cursor', command: '/opt/cursor/resources/app/bin/cursor' });
    await openInTarget('cursor', '/project');
    expect(mocks.spawn).toHaveBeenCalledWith('/opt/cursor/resources/app/bin/cursor', ['--classic', '/project'], expect.any(Object));
  });

  it('reports a missing editor without falling back to an unchecked PATH command', async () => {
    mocks.detect.mockResolvedValue(null);
    expect(await openInTarget('zed', '/project')).toMatchObject({ ok: false, reason: 'not_installed' });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('launches a detected Windows executable directly with no command shell', async () => {
    const command = 'C:\\Program Files\\Microsoft VS Code\\Code.exe';
    mocks.detect.mockResolvedValue({ target: 'vscode', command });
    await openInTarget('vscode', 'C:\\project\\a & b.ts');
    expect(mocks.spawn).toHaveBeenCalledWith(command, ['C:\\project\\a & b.ts'], expect.not.objectContaining({ shell: true }));
  });

  it('does not run an Electron editor as Node when Ri inherited that mode', async () => {
    const previous = process.env.ELECTRON_RUN_AS_NODE;
    process.env.ELECTRON_RUN_AS_NODE = '1';
    try {
      mocks.detect.mockResolvedValue({ target: 'vscode', command: 'C:\\Editors\\Code.exe' });
      await openInTarget('vscode', '/project');
      expect(mocks.spawn.mock.calls[0][2].env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = previous;
    }
  });

  it('preserves the missing-install result if an editor disappears after detection', async () => {
    mocks.detect.mockResolvedValue({ target: 'antigravity', command: '/opt/antigravity-ide/bin/antigravity-ide' });
    mocks.spawn.mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
      queueMicrotask(() => child.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' })));
      return child;
    });
    expect(await openInTarget('antigravity', '/project')).toMatchObject({ ok: false, reason: 'not_installed' });
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamEvent } from '@agentex/agent';
import { ONE_SHOT_ARGS } from '@/lib/harness/one-shot-args';
import { KNOWN_HARNESS_IDS } from '@/lib/harness/registry';
import { askAppModel, CODEX_FEATURES_OFF, codexFeatureNames, ModelUnavailableError } from './app-model';

/** A few lines as Codex 0.177 prints them. */
const LISTING = `apps                                     stable             true
guardianv2.thread_context                removed            false
js_repl                                  removed            false
memories                                 stable             false
multi_agent_v2_dynamic_tools             under development  false
shell_tool                               stable             true
unified_exec                             stable             true
view_image                               stable             true
`;

interface Call { cwd: string; system?: string; prompt: string; maxTurns?: number; requiredHarness?: string; allowedTools?: string[]; skipPermissions?: boolean; extraArgs?: string[]; signal?: AbortSignal; onEvent?: (event: StreamEvent) => void }
let harness: string;
let listing: string | Error;
let calls: Call[];
/** What the model does before it answers. */
let events: Partial<StreamEvent>[];

vi.mock('@/lib/harness/one-shot', () => ({
  resolveBackgroundHarness: () => harness,
  runHarnessText: async (options: Call) => {
    calls.push(options);
    for (const event of events) options.onEvent?.(event as StreamEvent);
    return { text: 'A field that is never left alone forgets how to begin.' };
  },
}));
vi.mock('@/lib/harness/runtime', () => ({ runtimeContextForHarness: async () => ({}) }));
vi.mock('@agentex/agent', () => ({ findBinary: async () => ({ bin: '/fake/codex', prefixArgs: [] }) }));
vi.mock('node:child_process', () => ({
  execFile: (_bin: string, _args: string[], _options: unknown, done: (error: Error | null, output?: { stdout: string; stderr: string }) => void) => {
    if (listing instanceof Error) done(listing); else done(null, { stdout: listing, stderr: '' });
  },
}));

beforeEach(() => { harness = 'codex'; listing = LISTING; calls = []; events = []; });
afterEach(() => { vi.clearAllMocks(); });

const signal = new AbortController().signal;
const ask = { label: 'test', system: 'Answer with the result only.', prompt: 'Write out the text.', cwd: '/scratch/one', timeoutSec: 60 };
const photo = { ...ask, photo: 'photo.jpg' };
const item = (type: string, edge = 'item.started') => ({ type: 'unknown', subtype: edge, raw: { type: edge, item: { type } } }) as Partial<StreamEvent>;

describe('Codex', () => {
  it('is handed the photo, with everything it could reach with off', async () => {
    expect(await askAppModel(photo, signal)).toContain('A field');
    const args = calls[0].extraArgs!;
    // `--image` takes every word up to the next flag, and agentex puts the prompt's `-` last.
    expect(args.slice(args.indexOf('--image'), args.indexOf('--image') + 3)).toEqual(['--image', 'photo.jpg', '--sandbox']);
    expect(args[args.indexOf('--sandbox') + 1]).toBe('read-only');
    for (const flag of ['--ephemeral', '--ignore-user-config', '--ignore-rules']) expect(args).toContain(flag);
    expect(args).toContain('web_search="disabled"');
    expect(calls[0]).toMatchObject({ allowedTools: [], skipPermissions: false, requiredHarness: 'codex' });
    expect(calls[0].system).toMatch(/^Look at the attached photo/);
  });

  it('passes no flag every one-shot run already has, since Codex refuses one given twice', async () => {
    await askAppModel(photo, signal);
    // These two may repeat, and everything else that starts with a dash may not.
    const flags = [...ONE_SHOT_ARGS.codex, ...calls[0].extraArgs!].filter((arg) => arg.startsWith('-') && arg !== '-c' && arg !== '--disable');
    expect(flags).toContain('--skip-git-repo-check');
    expect(new Set(flags).size).toBe(flags.length);
  });

  it('switches off only what the installed Codex has, since it won\'t start over a name it doesn\'t know', async () => {
    await askAppModel(ask, signal);
    const args = calls[0].extraArgs!;
    const off = args.filter((_, index) => args[index - 1] === '--disable');
    expect(off.sort()).toEqual(['apps', 'js_repl', 'memories', 'shell_tool', 'unified_exec', 'view_image']);
    expect(args).not.toContain('--image');
    expect(CODEX_FEATURES_OFF).toContain('shell_tool');
  });

  it('answers nothing when it can\'t tell what is on', async () => {
    listing = new Error('unrecognized subcommand');
    await expect(askAppModel(photo, signal)).rejects.toThrow(ModelUnavailableError);
    listing = 'something else entirely';
    await expect(askAppModel(photo, signal)).rejects.toThrow(/Update Codex/);
    expect(calls).toEqual([]);
  });

  it.each([
    ['a command', { type: 'tool_call', name: 'command_execution' }],
    ['a connected account', { type: 'tool_result', toolName: 'mcp' }],
    ['a web search', item('web_search')],
    ['a file change', item('file_change', 'item.completed')],
    ['another agent', item('collab_tool_call')],
  ] as [string, Partial<StreamEvent>][])('throws the answer away after %s', async (_name, event) => {
    events = [event];
    await expect(askAppModel(photo, signal)).rejects.toThrow();
    expect(calls[0].signal?.aborted).toBe(true);
  });

  it('keeps an answer that came with only a notice, a thought and a turn', async () => {
    events = [item('error', 'item.completed'), { type: 'thinking', text: 'Reading' } as Partial<StreamEvent>, { type: 'unknown', subtype: 'turn.started', raw: {} } as Partial<StreamEvent>];
    expect(await askAppModel(photo, signal)).toContain('A field');
  });

  it('reads the names it lists', () => {
    expect([...codexFeatureNames(LISTING)]).toEqual(['apps', 'js_repl', 'memories', 'multi_agent_v2_dynamic_tools', 'shell_tool', 'unified_exec', 'view_image']);
  });
});

describe('Claude', () => {
  beforeEach(() => { harness = 'claude'; });

  it('gets the Read tool for a photo and no tool for text', async () => {
    await askAppModel(photo, signal);
    await askAppModel(ask, signal);
    expect(calls.map((call) => call.extraArgs?.slice(0, 2))).toEqual([['--tools', 'Read'], ['--tools', '']]);
    expect(calls.map((call) => call.maxTurns)).toEqual([3, 1]);
    // Anything outside the folder needs a permission nobody is there to give.
    expect(calls[0]).toMatchObject({ allowedTools: [], skipPermissions: false, requiredHarness: 'claude' });
    expect(calls[0].system).toContain('./photo.jpg');
  });

  it('may open the photo, and loses its answer over anything else', async () => {
    const read = (file_path?: unknown) => ({ type: 'tool_call', name: 'Read', input: { file_path } }) as Partial<StreamEvent>;
    for (const file of ['/scratch/one/photo.jpg', './photo.jpg', 'photo.jpg']) {
      events = [read(file)];
      expect(await askAppModel(photo, signal)).toContain('A field');
      await expect(askAppModel(ask, signal)).rejects.toThrow();
    }
    // Reading is only for the photo. Another file loses the answer even if Claude Code would have let it through.
    for (const event of [read('/scratch/one/other.txt'), read('/scratch/one/photo.jpg/../../two/photo.jpg'), read('/etc/hosts'), read(undefined), { type: 'tool_call', name: 'Read' } as Partial<StreamEvent>, { type: 'tool_call', name: 'Bash', input: { file_path: '/scratch/one/photo.jpg' } } as Partial<StreamEvent>]) {
      events = [event];
      await expect(askAppModel(photo, signal)).rejects.toThrow();
    }
  });

  it('knows the photo by either name of a folder behind a link', async () => {
    const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-app-model-')));
    const link = `${real}-link`;
    fs.symlinkSync(real, link);
    try {
      for (const folder of [real, link]) {
        events = [{ type: 'tool_call', name: 'Read', input: { file_path: path.join(folder, 'photo.jpg') } } as Partial<StreamEvent>];
        expect(await askAppModel({ ...photo, cwd: link }, signal)).toContain('A field');
      }
    } finally { fs.rmSync(link); fs.rmSync(real, { recursive: true }); }
  });
});

it('refuses a harness with no switch for its own tools, before it runs', async () => {
  for (const other of KNOWN_HARNESS_IDS.filter((id) => id !== 'claude' && id !== 'codex')) {
    harness = other;
    await expect(askAppModel(photo, signal)).rejects.toThrow(/Claude or Codex/);
  }
  expect(calls).toEqual([]);
});

it('stops with the caller', async () => {
  const caller = new AbortController();
  events = [];
  await askAppModel(photo, caller.signal);
  caller.abort();
  expect(calls[0].signal?.aborted).toBe(true);
});

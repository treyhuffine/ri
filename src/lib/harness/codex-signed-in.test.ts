import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getProvider } from '@agentex/agent';
import { afterEach, describe, expect, it } from 'vitest';

// Guards the Codex part of patches/@agentex__agent (patches/README.md). A new
// Ri sends Codex one short request before it runs on it, and Codex logs every
// MCP server of the person's that wants signing in to the same place it logs
// its own errors.
const MCP_LOG = [
  '2026-12-29T20:30:03.761245Z ERROR rmcp::transport::worker: worker quit with fatal: AuthRequired(AuthRequiredError { www_authenticate_header: "Bearer" })',
  '2026-12-29T20:30:03.763188Z  WARN codex_mcp_startup: MCP server unavailable server_name="example" reason="authentication required; sign in to the MCP server"',
].join('\n');
const answer = (text: string) => [
  { type: 'thread.started', thread_id: 'thread-1' },
  { type: 'item.completed', item: { type: 'agent_message', text } },
  { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } },
].map((line) => JSON.stringify(line)).join('\n');

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true }); });

/** Runs a stand-in for `codex` that logs, answers and exits as told. */
function run({ log, output = '', exitCode = 0 }: { log: string; output?: string; exitCode?: number }) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-codex-'));
  folders.push(folder);
  fs.writeFileSync(path.join(folder, 'log'), `${log}\n`);
  fs.writeFileSync(path.join(folder, 'output'), `${output}\n`);
  const command = path.join(folder, 'codex');
  fs.writeFileSync(command, `#!/bin/sh\ncat > /dev/null\ncat "${folder}/log" >&2\ncat "${folder}/output"\nexit ${exitCode}\n`, { mode: 0o755 });
  return getProvider('codex').execute({ prompt: "Respond with 'ok'.", cwd: folder, config: { command } });
}

it.skipIf(process.platform === 'win32')('keeps why a run failed, and completes one that reconnected', async () => {
  const limit = { type: 'turn.failed', error: { message: 'You’ve hit your usage limit.' } };
  expect(await run({ log: '', output: JSON.stringify(limit), exitCode: 1 })).toMatchObject({ status: 'failed', errorMessage: 'You’ve hit your usage limit.' });
  const reconnected = `${JSON.stringify({ type: 'error', message: 'Reconnecting... 1/5' })}\n${answer('ok')}`;
  expect(await run({ log: '', output: reconnected })).toMatchObject({ status: 'completed', summary: 'ok' });
});

describe.skipIf(process.platform === 'win32')('whether Codex is signed in', () => {
  it('is not decided by an MCP server that isn’t', async () => {
    expect(await run({ log: MCP_LOG, output: answer('ok') })).toMatchObject({ status: 'completed', summary: 'ok', errorCode: null });
  });

  it('is not decided by an answer about signing in', async () => {
    expect(await run({ log: '', output: answer('401 Unauthorized means authentication is required.') })).toMatchObject({ status: 'completed', errorCode: null });
  });

  it('is not decided by an MCP server when the run fails for another reason, however that’s logged', async () => {
    const result = await run({ log: `${MCP_LOG}\nMCP server unavailable: authentication required\nstream error: usage limit reached`, exitCode: 1 });
    expect(result.status).toBe('failed');
    expect(result.errorCode).not.toBe('auth_required');
  });

  it('is no when its key is refused, which it says inside the failed turn', async () => {
    const refused = { type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized: Incorrect API key provided' } };
    expect(await run({ log: '', output: JSON.stringify(refused), exitCode: 1 })).toMatchObject({ status: 'failed', errorCode: 'auth_required' });
  });

  it('is no when Codex itself says so', async () => {
    const result = await run({ log: `${MCP_LOG}\nError: Not logged in. Run \`codex login\` or set CODEX_API_KEY.`, exitCode: 1 });
    expect(result).toMatchObject({ status: 'failed', errorCode: 'auth_required' });
    expect(result.errorMessage).toMatch(/codex login/);
  });
});

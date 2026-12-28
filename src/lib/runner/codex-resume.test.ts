import { getProvider } from '@agentex/agent';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

// Exercise the package Ri actually installs. A fake AgentSession would
// bypass the resume request and miss a dropped dependency patch.
it('resumes a saved Codex thread without requesting its full history', async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'ri-codex-resume-'));
  try {
    const script = path.join(cwd, 'codex.cjs');
    writeFileSync(script, `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id == null) return;
  if (method === 'thread/resume' || method === 'thread/start') {
    appendFileSync('requests.jsonl', line + '\\n');
  }
  const result = method === 'thread/resume' ? { thread: { id: params.threadId, turns: [] } } : {};
  console.log(JSON.stringify({ id, result }));
});
`, { mode: 0o700 });
    const command = process.platform === 'win32' ? path.join(cwd, 'codex.cmd') : script;
    if (command !== script) writeFileSync(command, '@node "%~dp0codex.cjs" %*\r\n');
    const session = await getProvider('codex').createSession!({
      cwd, config: { command }, env: { CODEX_HOME: cwd }, sessionParams: { sessionId: 'saved-thread' },
    });
    try {
      expect(session.sessionId).toBe('saved-thread');
      const requests = readFileSync(path.join(cwd, 'requests.jsonl'), 'utf8').trim().split('\n');
      expect(requests).toHaveLength(1);
      expect(JSON.parse(requests[0])).toMatchObject({
        method: 'thread/resume', params: { threadId: 'saved-thread', excludeTurns: true },
      });
    } finally {
      await session.close();
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

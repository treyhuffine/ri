import { describe, expect, it } from 'vitest';
import type { ChatEventRecord } from '@/lib/api/dto/records';
import { waitingUntil } from './waiting';

const START = Date.parse('2026-12-24T15:10:00.000Z');
let next = 0;
const row = (source: string, fields: Partial<ChatEventRecord> = {}) => ({
  source, toolName: null, toolInput: null, externalToolCallId: null, externalParentToolCallId: null,
  createdAt: new Date(START + next++).toISOString(), ...fields,
}) as ChatEventRecord;
const sleep = (ms: unknown, fields: Partial<ChatEventRecord> = {}) => row('tool_call', {
  toolName: 'sleep', toolInput: { duration_ms: ms }, externalToolCallId: 'sleep-1', createdAt: new Date(START).toISOString(), ...fields,
});

describe('waitingUntil', () => {
  it('is when the sleep the agent is in ends', () => {
    expect(waitingUntil([row('user'), row('agent'), sleep(30 * 60_000)])).toBe('2026-12-24T15:40:00.000Z');
  });

  it('is nothing once the sleep ends, or the person wakes it', () => {
    expect(waitingUntil([sleep(30 * 60_000), row('tool_result', { externalToolCallId: 'sleep-1' })])).toBeNull();
    expect(waitingUntil([sleep(30 * 60_000), row('user')])).toBeNull();
    expect(waitingUntil([sleep(30 * 60_000), row('result')])).toBeNull();
  });

  it('looks past what the main agent did not do', () => {
    expect(waitingUntil([sleep(30 * 60_000), row('system'), row('tool_call', { toolName: 'Bash', externalParentToolCallId: 'agent-1' })]))
      .toBe('2026-12-24T15:40:00.000Z');
  });

  it('reads a short sleep, another tool or an unknown length as working', () => {
    expect(waitingUntil([sleep(20_000)])).toBeNull();
    expect(waitingUntil([row('tool_call', { toolName: 'command_execution', toolInput: { command: 'sleep 600' } })])).toBeNull();
    expect(waitingUntil([sleep(null)])).toBeNull();
    expect(waitingUntil([])).toBeNull();
  });
});

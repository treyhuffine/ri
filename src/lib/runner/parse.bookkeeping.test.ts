/**
 * Records Claude Code keeps in its transcript file for itself never become
 * chat rows. New kinds appear with its releases, so they are told by shape
 * (no subtype, no text, no id), not by name.
 */
import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '@agentex/agent';
import { parseStreamEvent } from './parse';

const unknown = (subtype: string, raw: Record<string, unknown>, eventId: string | null = null) =>
  ({ type: 'unknown', providerType: 'claude', subtype, eventId, raw }) as unknown as StreamEvent;

describe("Claude's own records", () => {
  it.each(['data-flow-records', 'api-request-blob', 'atis-latch', 'a-kind-from-next-month'])('drops %s', (type) => {
    expect(parseStreamEvent('chat', unknown(type, { type, sessionId: 's' }))).toBeNull();
  });

  it('keeps what names a subtype, says something, or has an id', () => {
    expect(parseStreamEvent('chat', unknown('system', { type: 'system', subtype: 'compact_boundary' }))).toMatchObject({ source: 'recap' });
    expect(parseStreamEvent('chat', unknown('note', { type: 'note', content: 'Back online' }))).toMatchObject({ source: 'system' });
    expect(parseStreamEvent('chat', unknown('tool_progress', { type: 'tool_progress' }, 'e1'))).toMatchObject({ source: 'system', content: 'tool_progress' });
  });

  it("leaves other harnesses' unknown events alone", () => {
    const event = { type: 'unknown', providerType: 'codex', subtype: 'x', eventId: null, raw: { method: 'item/new' } } as unknown as StreamEvent;
    expect(parseStreamEvent('chat', event)).toMatchObject({ source: 'system', content: 'item/new' });
  });
});

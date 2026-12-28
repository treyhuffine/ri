import { beforeEach, describe, expect, it, vi } from 'vitest';

const workspaces = new Map<string, { id: string; name: string; status: string; purpose: string | null }>();
vi.mock('@/lib/db/queries', () => ({
  getTask: (id: string) => (id === 't1' ? { id, title: 'Fix deploy', status: 'todo', description: null, body: null } : undefined),
  getNote: () => undefined,
  getChatSession: () => undefined,
  getWorkspace: (id: string) => workspaces.get(id),
  getTeamConnection: (id: string) => (id === 'team-1' ? { id, name: 'Ball "Coach"' } : undefined),
  getTaskProjection: (teamId: string, id: string) => (teamId === 'team-1' && id === 'copied' ? { id: 't1' } : null),
  getNoteProjection: () => null,
}));

const { expandEntityMarkers, expandScratchpadMarkers } = await import('./expand-markers');

/**
 * What a chat receives for an `@agent` mention: enough to know who was
 * meant and how to reach it (docs/agent-coordination.md), never its folder.
 */
describe('expandEntityMarkers for agents', () => {
  beforeEach(() => {
    workspaces.clear();
    workspaces.set('ws-ri', { id: 'ws-ri', name: 'Ri', status: 'active', purpose: '  Builds the Ri app.  ' });
    workspaces.set('ws-bare', { id: 'ws-bare', name: 'Notes "&" <drafts>', status: 'active', purpose: null });
    workspaces.set('ws-old', { id: 'ws-old', name: 'Old site', status: 'archived', purpose: 'The 2024 site.' });
  });

  it('names the agent, gives its coordination address, and says what it is for', () => {
    expect(expandEntityMarkers('Ask [[agent:ws-ri]] why the build fails')).toBe(
      'Ask <agent id="ws-ri" name="Ri" address="agent:ws-ri">\nBuilds the Ri app.\n</agent> why the build fails',
    );
  });

  it('closes the tag when the agent has no purpose, escaping its name', () => {
    expect(expandEntityMarkers('[[agent:ws-bare]]')).toBe(
      '<agent id="ws-bare" name="Notes &quot;&amp;&quot; &lt;drafts>" address="agent:ws-bare" />',
    );
  });

  it('says an archived agent is archived, since a send to it is refused', () => {
    expect(expandEntityMarkers('[[agent:ws-old]]')).toBe(
      '<agent id="ws-old" name="Old site" address="agent:ws-old" status="archived">\nThe 2024 site.\n</agent>',
    );
  });

  it('leaves an unknown agent as its marker, beside the other kinds', () => {
    expect(expandEntityMarkers('[[agent:ws-gone]] and [[task:t1]]')).toBe(
      '[[agent:ws-gone]] and <task id="t1" title="Fix deploy" status="todo" />',
    );
  });
});

/** A send never waits on a team, so a team's record arrives as how to read it. */
describe('expandEntityMarkers for a record in a connected team', () => {
  it('says how to read it, by the Home that holds it', () => {
    expect(expandEntityMarkers('Look at [[task:team-1/abc]]')).toBe(
      'Look at <task id="abc" target_home_id="team-1" team="Ball &quot;Coach&quot;" read_with="get_task" />',
    );
    expect(expandEntityMarkers('[[area:team-1/abc]]')).toBe(
      '<area id="abc" target_home_id="team-1" team="Ball &quot;Coach&quot;" read_with="get_area" />',
    );
  });

  it('inlines a shared copy, which is already here', () => {
    expect(expandEntityMarkers('[[task:team-1/copied]]')).toBe('<task id="t1" title="Fix deploy" status="todo" />');
  });

  it('leaves a link to an unknown Home as written', () => {
    expect(expandEntityMarkers('[[task:team-9/abc]]')).toBe('[[task:team-9/abc]]');
  });
});

/**
 * `@scratchpad` gives the agent the pad as the person shared it with the
 * message, never the live pad, and nothing for a message that shared none
 * (docs/scratchpad.md, "A workstream's pad").
 */
describe('expandEntityMarkers for the scratchpad', () => {
  it('inlines what the person shared, says when it was empty, and shares nothing without a share', () => {
    expect(expandEntityMarkers('See [[scratchpad]]', 'Ask about the fence quote')).toBe('See <scratchpad>\nAsk about the fence quote\n</scratchpad>');
    expect(expandEntityMarkers('[[scratchpad]]', '  ')).toBe('<scratchpad status="empty" />');
    // An agent writing the marker, or a message from before shares were kept.
    expect(expandEntityMarkers('Here is [[scratchpad]]')).toBe('Here is <scratchpad status="not shared" />');
  });
});

describe('expandScratchpadMarkers, for a team chat', () => {
  it('inlines only the pad, leaving task and note links for the team to resolve its own way', () => {
    expect(expandScratchpadMarkers('Use [[scratchpad]] for [[task:t1]]', 'Ask about the fence quote')).toBe('Use <scratchpad>\nAsk about the fence quote\n</scratchpad> for [[task:t1]]');
    expect(expandScratchpadMarkers('No mention here', 'Ask about the fence quote')).toBe('No mention here');
    expect(expandScratchpadMarkers('Agent wrote [[scratchpad]]', undefined)).toBe('Agent wrote <scratchpad status="not shared" />');
  });
});

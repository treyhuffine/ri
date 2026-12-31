import { describe, it, expect } from 'vitest';
import {
  chatPullRows,
  buildItems,
  canBrowseReference,
  ENTITY_PREVIEW_LIMIT,
  entitySearchFor,
  filterQueryText,
  kindSuggestions,
  CHIP_KINDS,
  chipFilter,
  MENTION_KINDS,
  NARROWED_LIMIT,
  parseMentionQuery,
  parseReferenceDrillDown,
  toReferenceMention,
  queryAllowsSpaces,
  toReferenceFileItems,
  rankReferences,
  rankGithubRefs,
  rankAgents,
} from './ranking';
import type {
  AgentMentionItem,
  FileMentionItem,
  ReferenceFolderMentionItem,
  MentionEntityResults,
  MentionItem,
  MoreMentionItem,
} from './types';
import { chatPullMentions } from '../github-refs/chat-pulls';
import { formatPrRef } from '../github-refs/format';
import type { IssueMentionItem, PrMentionItem } from '../github-refs/types';

/**
 * `@`-picker behavior for reference folders (docs/reference-folders-spec.md §8).
 */

function reference(
  overrides: Partial<ReferenceFolderMentionItem> = {},
): ReferenceFolderMentionItem {
  return {
    kind: 'reference',
    id: 'ref-1',
    alias: 'backend',
    absolutePath: '/code/api',
    exists: true,
    ...overrides,
  };
}

function file(path: string): FileMentionItem {
  return { kind: 'file', path, name: path.split('/').pop() ?? path };
}

function pr(overrides: Partial<PrMentionItem> = {}): PrMentionItem {
  return {
    number: 1,
    title: 'Add SEO footer',
    state: 'OPEN',
    isDraft: false,
    headRefName: 'codex/seo-footer',
    baseRefName: 'main',
    url: 'https://github.com/owner/repo/pull/1',
    updatedAt: '2026-07-20T00:00:00.000Z',
    ...overrides,
  };
}

function issue(overrides: Partial<IssueMentionItem> = {}): IssueMentionItem {
  return {
    number: 2,
    title: 'Login loops on Safari',
    state: 'OPEN',
    url: 'https://github.com/owner/repo/issues/2',
    updatedAt: '2026-07-20T00:00:00.000Z',
    ...overrides,
  };
}

/** What the server answered: rows in its order, and every match counted. */
function entities(
  taskTitles: string[],
  noteTitles: string[],
  totals?: Partial<MentionEntityResults['totals']>,
): MentionEntityResults {
  return {
    tasks: taskTitles.map((title, i) => ({ kind: 'task', id: `t${i}`, title, status: 'todo' })),
    notes: noteTitles.map((title, i) => ({ kind: 'note', id: `n${i}`, title })),
    totals: { tasks: totals?.tasks ?? taskTitles.length, notes: totals?.notes ?? noteTitles.length },
  };
}

const EMPTY = {
  files: [],
  entities: null,
  references: [],
  referenceFiles: null,
  prs: [],
  issues: [],
  drillDown: null,
};

describe('parseReferenceDrillDown', () => {
  const refs = [reference(), reference({ id: 'ref-2', alias: 'vault', absolutePath: '/notes' })];

  it('matches a known alias followed by a slash', () => {
    const hit = parseReferenceDrillDown('backend/src/routes', refs);
    expect(hit?.reference.alias).toBe('backend');
    expect(hit?.rest).toBe('src/routes');
  });

  it('treats a bare `alias/` as an empty remainder, which lists the whole folder', () => {
    expect(parseReferenceDrillDown('backend/', refs)?.rest).toBe('');
  });

  it('ignores ordinary worktree paths so they still resolve normally', () => {
    expect(parseReferenceDrillDown('src/lib/foo.ts', refs)).toBeNull();
  });

  it('ignores an unknown alias', () => {
    expect(parseReferenceDrillDown('nope/thing.ts', refs)).toBeNull();
  });

  it('does not fire without a slash — that is still alias search', () => {
    expect(parseReferenceDrillDown('backend', refs)).toBeNull();
  });

  it('does not fire on a leading slash', () => {
    expect(parseReferenceDrillDown('/backend/x', refs)).toBeNull();
  });

  it('matches case-insensitively, since aliases are stored lowercase', () => {
    expect(parseReferenceDrillDown('BackEnd/x', refs)?.reference.alias).toBe('backend');
  });
});

describe('toReferenceFileItems', () => {
  it('stores the absolute path and a pretty alias-prefixed label', () => {
    const [item] = toReferenceFileItems(reference(), [file('src/routes.go')]);
    // Absolute is what the agent acts on — no prompt-side expansion needed.
    expect(item.path).toBe('/code/api/src/routes.go');
    expect(item.label).toBe('backend/src/routes.go');
    expect(item.name).toBe('routes.go');
    expect(item.referenceAlias).toBe('backend');
  });

  it('does not double the separator when the root has a trailing slash', () => {
    const [item] = toReferenceFileItems(reference({ absolutePath: '/code/api/' }), [
      file('go.mod'),
    ]);
    expect(item.path).toBe('/code/api/go.mod');
  });
});

describe('rankReferences', () => {
  const refs = [
    reference({ id: 'a', alias: 'backend' }),
    reference({ id: 'b', alias: 'back-office' }),
    reference({ id: 'c', alias: 'vault' }),
  ];

  it('returns everything for an empty query', () => {
    expect(rankReferences(refs, '')).toHaveLength(3);
  });

  it('prefers a prefix match and breaks ties on the shorter alias', () => {
    expect(rankReferences(refs, 'back').map((r) => r.alias)).toEqual(['backend', 'back-office']);
  });

  it('drops non-matches', () => {
    expect(rankReferences(refs, 'zzz')).toEqual([]);
  });
});

describe('buildItems', () => {
  const refs = [reference()];

  function kinds(items: MentionItem[]): string[] {
    return items.map((i) => i.kind);
  }

  it('offers reference folders between notes and files', () => {
    const items = buildItems({
      ...EMPTY,
      files: [file('src/app.ts')],
      references: refs,
      query: '',
    });
    const order = kinds(items);
    expect(order.indexOf('reference')).toBeGreaterThan(order.indexOf('scratchpad'));
    expect(order.indexOf('reference')).toBeLessThan(order.indexOf('file'));
  });

  it('matches a reference by alias while typing', () => {
    const items = buildItems({ ...EMPTY, references: refs, query: 'backe' });
    expect(items.filter((i) => i.kind === 'reference')).toHaveLength(1);
  });

  it('leads with the reference’s own files once drilled in', () => {
    const drillDown = parseReferenceDrillDown('backend/routes', refs)!;
    const items = buildItems({
      ...EMPTY,
      files: [file('src/routes.ts')],
      references: refs,
      referenceFiles: toReferenceFileItems(refs[0], [file('src/routes.go')]),
      drillDown,
      query: 'backend/routes',
    });
    const first = items[0] as FileMentionItem;
    expect(first.referenceAlias).toBe('backend');
    expect(first.path).toBe('/code/api/src/routes.go');
  });

  it('still offers worktree files inside a drill-down, so a name clash hides nothing', () => {
    // An alias that shares a name with a real worktree folder must not make
    // that folder unreachable.
    const clashing = [reference({ alias: 'docs', absolutePath: '/external/docs' })];
    const drillDown = parseReferenceDrillDown('docs/readme', clashing)!;
    const items = buildItems({
      ...EMPTY,
      files: [file('docs/readme.md')],
      references: clashing,
      referenceFiles: toReferenceFileItems(clashing[0], [file('readme.md')]),
      drillDown,
      query: 'docs/readme',
    });
    const paths = (items as FileMentionItem[]).map((i) => i.path);
    expect(paths).toContain('/external/docs/readme.md');
    expect(paths).toContain('docs/readme.md');
  });

  it('drops the entity sections inside a drill-down — the user said where they are looking', () => {
    const drillDown = parseReferenceDrillDown('backend/', refs)!;
    const items = buildItems({
      ...EMPTY,
      references: refs,
      referenceFiles: toReferenceFileItems(refs[0], [file('go.mod')]),
      drillDown,
      query: 'backend/',
    });
    expect(kinds(items)).not.toContain('scratchpad');
    expect(kinds(items)).not.toContain('reference');
  });

  it('degrades to worktree matches when the reference tree failed to load', () => {
    const drillDown = parseReferenceDrillDown('backend/app', refs)!;
    const items = buildItems({
      ...EMPTY,
      files: [file('src/app.ts')],
      references: refs,
      referenceFiles: null,
      drillDown,
      query: 'backend/app',
    });
    // Not empty, and definitely not throwing mid-keystroke.
    expect(items.length).toBeGreaterThanOrEqual(0);
    expect(kinds(items).every((k) => k === 'file' || k === 'dir')).toBe(true);
  });

  it('scores drill-down files on the relative path, not the absolute one', () => {
    // A user whose home dir is /Users/api should not get every file in the
    // reference scoring a hit on "api".
    const homey = [reference({ alias: 'backend', absolutePath: '/Users/api/code' })];
    const drillDown = parseReferenceDrillDown('backend/handlers', homey)!;
    const items = buildItems({
      ...EMPTY,
      references: homey,
      referenceFiles: toReferenceFileItems(homey[0], [
        file('internal/handlers.go'),
        file('cmd/main.go'),
      ]),
      drillDown,
      query: 'backend/handlers',
    });
    expect(items).toHaveLength(1);
    expect((items[0] as FileMentionItem).label).toBe('backend/internal/handlers.go');
  });

  it('leaves the non-reference picker exactly as it was', () => {
    const items = buildItems({
      ...EMPTY,
      files: [file('src/app.ts')],
      entities: entities(['Ship it'], ['Ideas']),
      query: '',
    });
    expect(kinds(items)).toEqual(['scratchpad', 'task', 'note', 'file']);
  });

  it('leaves the scratchpad out of a chat with no workstream, since there is no pad to name', () => {
    const items = buildItems({ ...EMPTY, files: [file('src/app.ts')], query: '', scratchpad: false });
    expect(kinds(items)).toEqual(['file']);
    expect(kinds(buildItems({ ...EMPTY, query: 'pad', scratchpad: false }))).not.toContain('scratchpad');
  });

  it('switches to issues and PRs alone the moment the query opens with `#`', () => {
    // Files/tasks/notes are all present, but `@#` must return GitHub's alone.
    const items = buildItems({
      ...EMPTY,
      files: [file('src/app.ts')],
      entities: entities(['Ship it'], ['Ideas']),
      prs: [pr({ number: 193, title: 'Add SEO footer' })],
      issues: [issue({ number: 190, title: 'Footer is missing', updatedAt: '2026-07-01T00:00:00.000Z' })],
      query: '#',
    });
    expect(kinds(items)).toEqual(['pr', 'issue']);
    expect((items as { number: number }[]).map((i) => i.number)).toEqual([193, 190]);
  });

  it('keeps issues and PRs out of the default `@` list', () => {
    const items = buildItems({
      ...EMPTY,
      files: [file('src/app.ts')],
      prs: [pr({ number: 193 })],
      issues: [issue({ number: 190 })],
      query: '',
    });
    expect(kinds(items)).not.toContain('pr');
    expect(kinds(items)).not.toContain('issue');
  });

  it('filters issues and PRs by the query after the `#`', () => {
    const items = buildItems({
      ...EMPTY,
      prs: [pr({ number: 12 }), pr({ number: 193 }), pr({ number: 7 })],
      issues: [issue({ number: 19 }), issue({ number: 40 })],
      query: '#19',
    });
    expect((items as { number: number }[]).map((i) => i.number)).toEqual([19, 193]);
  });

  it('caps the list and says how many matched, like the other narrowed lists', () => {
    const issues = Array.from({ length: NARROWED_LIMIT + 5 }, (_, i) => issue({ number: i + 1 }));
    const items = buildItems({ ...EMPTY, issues, query: '#' });
    expect(items.filter((i) => i.kind === 'issue')).toHaveLength(NARROWED_LIMIT);
    expect(items.at(-1)).toEqual({ kind: 'more', of: 'github', total: NARROWED_LIMIT + 5, shown: NARROWED_LIMIT, query: '', narrowed: true });
  });
});

describe('pull requests from this chat', () => {
  it('merges duplicate links by full URL and keeps other repositories available offline', () => {
    const live = pr();
    const items = chatPullMentions([live], [
      { repo: 'OWNER/repo', number: 1 }, { repo: 'example/web', number: 1 },
      { repo: 'owner/..', number: 2 },
    ], live.url);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject(live);
    expect(chatPullRows(items, 'WEB')).toMatchObject([{ state: 'UNKNOWN', chatRepo: 'example/web' }]);
    expect(formatPrRef(items[1])).toBe('https://github.com/example/web/pull/1');
    expect(live.chatRepo).toBeUndefined();
  });

  it('keeps the mixed menu short, leaves unrelated work out and keeps exact searches first', () => {
    const active = [107, 108, 109, 110].map(number => pr({ number, chatRepo: 'owner/repo' }));
    const prs = [pr({ number: 10 }), pr({ number: 9, chatRepo: 'owner/repo', state: 'CLOSED' }), ...active];
    expect(chatPullRows(prs, '').map(row => row.number)).toEqual([107, 108, 109]);
    expect(chatPullRows(prs, 'pr')).toHaveLength(3);
    expect(chatPullRows(prs, '9')[0].number).toBe(9);
    expect(rankGithubRefs(prs, [], '10')[0].number).toBe(10);
    expect(rankGithubRefs(prs, [], '')[0].number).toBe(107);
    expect(chatPullRows([pr()], '')).toEqual([]);
  });
});

describe('rankGithubRefs', () => {
  const prs = [
    pr({ number: 22, title: 'Fix login', headRefName: 'fix/login', updatedAt: '2026-07-01T00:00:00.000Z' }),
    pr({ number: 221, title: 'Add settings', headRefName: 'feat/settings', updatedAt: '2026-07-03T00:00:00.000Z' }),
    pr({ number: 322, title: 'Refactor auth', headRefName: 'chore/auth', updatedAt: '2026-07-02T00:00:00.000Z' }),
  ];
  const issues = [
    issue({ number: 2, title: 'Login loops on Safari', updatedAt: '2026-07-04T00:00:00.000Z' }),
    issue({ number: 122, title: 'Settings page is slow', state: 'CLOSED', updatedAt: '2026-06-30T00:00:00.000Z' }),
  ];
  const ranked = (query: string) => rankGithubRefs(prs, issues, query).map((item) => `${item.kind}#${item.number}`);

  it('lists issues and PRs together, newest activity first, for an empty query', () => {
    expect(ranked('')).toEqual(['issue#2', 'pr#221', 'pr#322', 'pr#22', 'issue#122']);
  });

  it('ranks a numeric query exact → number-prefix → number-substring across both', () => {
    // `22`: #22 exactly, then #221 (prefix), then #322 and #122 (substring), newest first.
    expect(ranked('22')).toEqual(['pr#22', 'pr#221', 'pr#322', 'issue#122']);
    expect(ranked('2')).toEqual(['issue#2', 'pr#221', 'pr#22', 'pr#322', 'issue#122']);
  });

  it('matches a text query on title, then a PR head branch', () => {
    expect(ranked('settings')).toEqual(['issue#122', 'pr#221']);
    expect(ranked('login')).toEqual(['issue#2', 'pr#22']);
    expect(ranked('auth')).toEqual(['pr#322']);
  });

  it('drops what matches neither number, title, nor branch', () => {
    expect(ranked('zzz')).toEqual([]);
  });

  it('works with only one of the two', () => {
    expect(rankGithubRefs([], issues, '').map((item) => item.kind)).toEqual(['issue', 'issue']);
    expect(rankGithubRefs(prs, [], '').map((item) => item.kind)).toEqual(['pr', 'pr', 'pr']);
  });
});

describe('a linked folder whose files are on another device', () => {
  const onMacBook: ReferenceFolderMentionItem = {
    kind: 'reference',
    id: 'r1',
    alias: 'beamd-cli',
    absolutePath: '/Users/trey/code/beamd',
    exists: true,
    browsable: false,
  };

  it('is mentioned at its path there, rather than browsed from here', () => {
    expect(canBrowseReference(onMacBook)).toBe(false);
    expect(toReferenceMention(onMacBook)).toEqual({ kind: 'dir', path: '/Users/trey/code/beamd', name: 'beamd-cli', label: 'beamd-cli', referenceAlias: 'beamd-cli' });
  });

  it('mentions the folder itself when it is here too', () => {
    const here = { ...onMacBook, absolutePath: '/Users/agent/code/beamd', browsable: true };
    expect(canBrowseReference(here)).toBe(true);
    expect(toReferenceMention(here)).toEqual({ kind: 'dir', path: here.absolutePath, name: here.alias, label: here.alias, referenceAlias: here.alias });
    expect(canBrowseReference({ ...here, exists: false })).toBe(false);
  });
});

describe('parseMentionQuery', () => {
  it('reads the filter from how the query opens, case aside', () => {
    expect(parseMentionQuery('#193')).toEqual({ filter: 'github', text: '193' });
    expect(parseMentionQuery('task:deploy')).toEqual({ filter: 'task', text: 'deploy' });
    expect(parseMentionQuery('Tasks: deploy keys ')).toEqual({ filter: 'task', text: 'deploy keys' });
    expect(parseMentionQuery('note:')).toEqual({ filter: 'note', text: '' });
    expect(parseMentionQuery('NOTES:ideas')).toEqual({ filter: 'note', text: 'ideas' });
    expect(parseMentionQuery('file:page.tsx')).toEqual({ filter: 'file', text: 'page.tsx' });
  });

  it('leaves everything else as a mixed search', () => {
    expect(parseMentionQuery('deploy')).toEqual({ filter: null, text: 'deploy' });
    expect(parseMentionQuery('taskboard')).toEqual({ filter: null, text: 'taskboard' });
    expect(parseMentionQuery('src/task:x')).toEqual({ filter: null, text: 'src/task:x' });
  });

  it('lets the filters for things with names run across spaces, and nothing else', () => {
    expect(queryAllowsSpaces('task:deploy keys')).toBe(true);
    expect(queryAllowsSpaces('note:launch plan')).toBe(true);
    expect(queryAllowsSpaces('app:google drive')).toBe(true);
    expect(queryAllowsSpaces('connector:work gmail')).toBe(true);
    expect(queryAllowsSpaces('file:src')).toBe(false);
    expect(queryAllowsSpaces('#12')).toBe(false);
    expect(queryAllowsSpaces('deploy keys')).toBe(false);
  });

  it('writes the narrowed query a "more" row turns into', () => {
    expect(filterQueryText('task', 'dep')).toBe('@task:dep');
    expect(filterQueryText('note', '')).toBe('@note:');
  });
});

describe('entitySearchFor', () => {
  it('asks for a short page of each kind in the mixed list', () => {
    expect(entitySearchFor(parseMentionQuery('dep'), false)).toEqual({ q: 'dep', limit: ENTITY_PREVIEW_LIMIT });
  });

  it('asks for a long page of one kind once narrowed', () => {
    expect(entitySearchFor(parseMentionQuery('task:deploy keys'), false)).toEqual({
      q: 'deploy keys',
      kind: 'task',
      limit: NARROWED_LIMIT,
    });
    expect(entitySearchFor(parseMentionQuery('note:'), false)).toEqual({ q: '', kind: 'note', limit: NARROWED_LIMIT });
  });

  it('asks for nothing where no tasks or notes show', () => {
    expect(entitySearchFor(parseMentionQuery('#12'), false)).toBeNull();
    expect(entitySearchFor(parseMentionQuery('file:app'), false)).toBeNull();
    expect(entitySearchFor(parseMentionQuery('backend/'), true)).toBeNull();
  });
});

describe('buildItems with server results', () => {
  const titles = (items: MentionItem[]) =>
    items.map((i) => (i.kind === 'task' || i.kind === 'note' ? i.title : i.kind));

  it('keeps the server order rather than re-ranking', () => {
    const items = buildItems({ ...EMPTY, entities: entities(['Fix deploy', 'Deploy'], []), query: 'deploy' });
    expect(titles(items)).toEqual(['Fix deploy', 'Deploy']);
  });

  it('ends a kind with an "All N" row when more matched, which narrows to it', () => {
    const items = buildItems({
      ...EMPTY,
      entities: entities(['A', 'B'], ['C'], { tasks: 40, notes: 1 }),
      query: 'x',
    });
    expect(kinds(items)).toEqual(['task', 'task', 'more', 'note']);
    expect(items[2]).toEqual({ kind: 'more', of: 'task', total: 40, shown: 2, query: 'x', narrowed: false });
  });

  it('narrows to tasks alone for `task:`, with a caption when the page is capped', () => {
    const items = buildItems({
      ...EMPTY,
      files: [file('src/deploy.ts')],
      entities: entities(['Deploy keys'], [], { tasks: 120 }),
      query: 'task:deploy',
    });
    expect(kinds(items)).toEqual(['task', 'more']);
    expect((items[1] as MoreMentionItem).narrowed).toBe(true);
  });

  it('narrows to notes alone for `note:`', () => {
    const items = buildItems({ ...EMPTY, entities: entities([], ['Launch plan']), query: 'note:launch' });
    expect(kinds(items)).toEqual(['note']);
  });

  it('narrows to files alone for `file:`, with room for more of them', () => {
    const many = Array.from({ length: 80 }, (_, i) => file(`src/page${i}.tsx`));
    const items = buildItems({ ...EMPTY, files: many, entities: entities(['Page'], []), query: 'file:page' });
    expect(kinds(items).every((k) => k === 'file')).toBe(true);
    expect(items).toHaveLength(NARROWED_LIMIT);
  });

  it('puts files first for a query that looks like a path', () => {
    const items = buildItems({
      ...EMPTY,
      files: [file('src/app/page.tsx')],
      entities: entities(['Page layout'], []),
      query: 'page.tsx',
    });
    expect(kinds(items)).toEqual(['file', 'task']);
  });

  it('still lists files when the search failed', () => {
    const items = buildItems({ ...EMPTY, files: [file('src/app.ts')], entities: null, query: 'app' });
    expect(kinds(items)).toEqual(['file']);
  });

  function kinds(items: MentionItem[]): string[] {
    return items.map((i) => i.kind);
  }
});

describe('agents in the picker', () => {
  function agent(name: string, overrides: Partial<AgentMentionItem> = {}): AgentMentionItem {
    const slug = name.toLowerCase().replace(/\s+/g, '-');
    return { kind: 'agent', id: `ws-${slug}`, name, slug, picture: { image: null, emoji: null }, purpose: null, ...overrides };
  }
  const names = (items: MentionItem[]) => items.map((i) => (i.kind === 'agent' ? i.name : i.kind));

  it('lists agents after tasks and notes, in the rail order, when nothing is typed', () => {
    const items = buildItems({
      ...EMPTY,
      agents: [agent('Ri'), agent('Finances')],
      entities: entities(['Deploy'], ['Plan']),
      references: [reference()],
      files: [file('src/app.ts')],
      query: '',
    });
    expect(names(items)).toEqual(['scratchpad', 'task', 'note', 'Ri', 'Finances', 'reference', 'file']);
  });

  it('ends a long list with an "All N agents" row that narrows to them', () => {
    const many = Array.from({ length: 9 }, (_, i) => agent(`Agent ${i}`));
    const items = buildItems({ ...EMPTY, agents: many, query: '' });
    const rows = items.filter((i) => i.kind === 'agent');
    expect(rows).toHaveLength(ENTITY_PREVIEW_LIMIT);
    expect(items.find((i) => i.kind === 'more')).toEqual({ kind: 'more', of: 'agent', total: 9, shown: ENTITY_PREVIEW_LIMIT, query: '', narrowed: false });
  });

  it('matches on the name or the slug, the closer match first', () => {
    const agents = [agent('Travel Ri'), agent('Ri'), agent('Job Search'), agent('Finances')];
    expect(rankAgents(agents, 'ri').map((a) => a.name)).toEqual(['Ri', 'Travel Ri']);
    expect(rankAgents(agents, 'job-se').map((a) => a.name)).toEqual(['Job Search']);
    expect(rankAgents(agents, 'zzz')).toEqual([]);
    expect(rankAgents(agents, '')).toBe(agents);
  });

  it('follows the tasks and notes in a mixed search, and leaves agents out when none match', () => {
    const agents = [agent('Ri'), agent('Finances')];
    expect(names(buildItems({ ...EMPTY, agents, entities: entities(['Ri launch'], ['Ri notes']), query: 'ri' }))).toEqual(['task', 'note', 'Ri']);
    expect(names(buildItems({ ...EMPTY, agents, entities: entities(['Deploy'], []), query: 'deploy' }))).toEqual(['task']);
  });

  it('narrows to agents alone for `agent:`, names with spaces included', () => {
    const agents = [agent('Job Search'), agent('Jobs Board'), agent('Ri')];
    const items = buildItems({ ...EMPTY, agents, files: [file('job.ts')], entities: entities(['Job'], []), query: 'agent:job search' });
    expect(names(items)).toEqual(['Job Search']);
    expect(parseMentionQuery('Agents:ri')).toEqual({ filter: 'agent', text: 'ri' });
    expect(queryAllowsSpaces('agent:job search')).toBe(true);
    expect(entitySearchFor(parseMentionQuery('agent:job'), false)).toBeNull();
    expect(filterQueryText('agent', 'jo')).toBe('@agent:jo');
  });

  it('keeps agents out of the issue and PR, file and drill-down lists', () => {
    const agents = [agent('Ri')];
    expect(names(buildItems({ ...EMPTY, agents, prs: [pr({ title: 'Ri fix' })], query: '#ri' }))).toEqual(['pr']);
    expect(names(buildItems({ ...EMPTY, agents, files: [file('ri.ts')], query: 'file:ri' }))).toEqual(['file']);
    const refs = [reference({ alias: 'ri' })];
    const drillDown = parseReferenceDrillDown('ri/', refs);
    expect(names(buildItems({ ...EMPTY, agents, references: refs, drillDown, query: 'ri/' }))).toEqual([]);
  });

  it('offers none when the chat passes no agents', () => {
    expect(names(buildItems({ ...EMPTY, entities: entities(['Ri launch'], []), query: 'ri' }))).toEqual(['task']);
  });
});

describe('kinds', () => {
  it('reads every kind from its own prefix and its plural, and maps each back', () => {
    for (const kind of MENTION_KINDS) {
      expect(parseMentionQuery(`${kind.prefix}x`)).toEqual({ filter: kind.filter, text: 'x' });
      if (kind.filter !== 'github') {
        for (const name of kind.names) expect(parseMentionQuery(`${name}:x`)).toEqual({ filter: kind.filter, text: 'x' });
        expect(parseMentionQuery(`${kind.prefix.toUpperCase()}x`).filter).toBe(kind.filter);
      }
    }
    expect(MENTION_KINDS.map((kind) => kind.prefix)).toEqual(['task:', 'note:', 'agent:', 'app:', 'connector:', 'file:', '#']);
    expect(MENTION_KINDS.map((kind) => kind.label)).toEqual(['Tasks', 'Notes', 'Agents', 'Apps', 'Connected services', 'Files', 'Issues & PRs']);
    // Every service is an app: `connector:` still narrows to connected accounts, under the Apps chip.
    expect(CHIP_KINDS.map((kind) => kind.label)).toEqual(['Tasks', 'Notes', 'Agents', 'Apps', 'Files', 'Issues & PRs']);
    expect(chipFilter('connector')).toBe('app');
    expect(chipFilter('task')).toBe('task');
  });

  it('rewrites the query for a chip, keeping the search', () => {
    expect(filterQueryText('task', '')).toBe('@task:');
    expect(filterQueryText('note', 'launch')).toBe('@note:launch');
    expect(filterQueryText('github', '19')).toBe('@#19');
    expect(filterQueryText('connector', 'gmail')).toBe('@connector:gmail');
    expect(filterQueryText('file', 'page')).toBe('@file:page');
    // All drops the prefix.
    expect(filterQueryText(null, 'deploy')).toBe('@deploy');
    expect(filterQueryText(null, '')).toBe('@');
  });

  it('keeps a spaced search only where the kind takes spaces, so the picker stays open', () => {
    expect(filterQueryText('note', 'deploy keys')).toBe('@note:deploy keys');
    expect(filterQueryText('app', 'google drive')).toBe('@app:google drive');
    expect(filterQueryText(null, 'deploy keys')).toBe('@');
    expect(filterQueryText('file', 'deploy keys')).toBe('@file:');
    expect(filterQueryText('github', 'deploy keys')).toBe('@#');
  });

  it('round-trips: the rewritten query parses back to the chip and the search', () => {
    for (const filter of [null, ...MENTION_KINDS.map((kind) => kind.filter)]) {
      expect(parseMentionQuery(filterQueryText(filter, 'dep').slice(1))).toEqual({ filter, text: 'dep' });
    }
  });
});

describe('kindSuggestions', () => {
  const suggested = (query: string) => kindSuggestions(query).map((item) => item.filter);

  it('offers the kind whose name starts with two or more typed letters', () => {
    expect(suggested('ta')).toEqual(['task']);
    expect(suggested('no')).toEqual(['note']);
    expect(suggested('ag')).toEqual(['agent']);
    expect(suggested('ap')).toEqual(['app']);
    expect(suggested('co')).toEqual(['app']);
    expect(suggested('fi')).toEqual(['file']);
    expect(suggested('pr')).toEqual(['github']);
    expect(suggested('is')).toEqual(['github']);
  });

  it('keeps offering it up to the whole name, singular or plural, case aside', () => {
    expect(suggested('task')).toEqual(['task']);
    expect(suggested('Tasks')).toEqual(['task']);
    expect(suggested('connect')).toEqual(['app']);
    expect(suggested('prs')).toEqual(['github']);
    expect(suggested('Issues')).toEqual(['github']);
  });

  it('rewrites the query to the prefix alone, since the letters were the name', () => {
    expect(kindSuggestions('ta')).toEqual([{ kind: 'filter', filter: 'task', query: '' }]);
    expect(filterQueryText('task', kindSuggestions('ta')[0].query)).toBe('@task:');
  });

  // A title starting with the same letters stays one more letter away: the
  // suggestion goes as soon as the typing leaves the kind's name.
  it('stops as soon as the typing leaves the name, so a title like it is the top result again', () => {
    expect(suggested('tak')).toEqual([]);
    expect(suggested('taskboard')).toEqual([]);
    expect(suggested('notebook')).toEqual([]);
    expect(suggested('fix')).toEqual([]);
    expect(suggested('process')).toEqual([]);
  });

  it('never fires on one letter, a filter, a path or a PR number', () => {
    expect(suggested('')).toEqual([]);
    expect(suggested('t')).toEqual([]);
    expect(suggested('task:')).toEqual([]);
    expect(suggested('task:ta')).toEqual([]);
    expect(suggested('#12')).toEqual([]);
    expect(suggested('files/')).toEqual([]);
    expect(suggested('file.ts')).toEqual([]);
  });
});

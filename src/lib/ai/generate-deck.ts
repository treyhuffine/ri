/**
 * Deck generation pipeline, callable from any server-side surface.
 *
 * Extracted from `POST /api/deck/generate` so the coordinator
 * `regenerate_deck` action (CLI + MCP) can run the pipeline directly
 * instead of bouncing through HTTP. The route stays as the thin
 * HTTP wrapper for the web UI.
 *
 * Three phases (see docs/deck-v2-spec.md):
 *   1. Deterministic context — DB queries for active/deadline/recurring
 *      tasks, areas, recent completions.
 *   2. AI context gathering — an agentic pass runs hybrid search over the
 *      knowledge base (plus read-only integration tools) for anything the
 *      task list alone doesn't surface.
 *   3. Structured generation — emits the ranked deck.
 *
 * Both AI phases run through the user's default subscription harness
 * (src/lib/harness/one-shot.ts) — no direct model-API billing. Phase 2's
 * tools attach as MCP servers when the harness supports it (Claude);
 * otherwise (Codex today) the call runs at the app root where the
 * installed AGENTS.md surface routes the same actions through the CLI.
 */

import type { McpServerConfig, StreamEvent } from '@agentex/agent';
import { getDb } from '@/lib/db';
import { tasks, areas, taskCompletions } from '@/lib/db/schema';
import type { DeckChange, DeckEntry, DeckOrigin } from '@/lib/db/schema';
import type { DeckRecord } from '@/db/types';
import { eq, and, desc, isNotNull, gte, inArray } from 'drizzle-orm';
import { getActiveDeckForDate, getLatestDeck, listPastDecks, subtaskChanges, supersedeAndInsertDeck, getUserState, listTeamConnections } from '@/lib/db/queries';
import { formatLocalDate } from '@/lib/dates';
import { openAsks, type DeckAsk } from '@/lib/deck/asks';
import { readyDeckCandidates } from '@/lib/deck/candidates';
import { todayLocalDate } from '@/lib/deck/date';
import { deckTasks } from '@/lib/deck/entries';
import { addDays, REST_LOOK_BACK_DAYS, restingToday, restKey, restTasks } from '@/lib/deck/rest';
import {
  readCalendarDay,
  computeFreeGaps,
  availableMinutes,
  formatGap,
} from '@/lib/deck/calendar';
import { readDeckInstructions } from '@/lib/deck/instructions';
import { getReadOnlyIntegrationToolNames } from '@/lib/deck/integration-tools';
import {
  runHarnessText,
  runHarnessJson,
  resolveBackgroundHarness,
  standardModelFor,
  harnessSupportsMcp,
} from '@/lib/harness/one-shot';
import {
  homeMcpServer,
  integrationsMcpServer,
  HOME_MCP_SERVER_NAME,
  INTEGRATIONS_MCP_SERVER_NAME,
} from '@/lib/coordinator/harness-surface';
import {
  DECK_SYSTEM_PROMPT,
  DECK_RESPONSE_SHAPE,
  DECK_MAX_CHATS,
  DECK_MAX_ITEMS,
  CHAT_ID_PREFIX,
  CONTEXT_GATHERING_PROMPT,
  type DeckGenerationContext,
  deckResponseSchema,
  buildDeckPrompt,
} from '@/lib/ai/deck-generation';

// ─── Collect search results from harness tool events ────────────

/**
 * Best-effort harvest of knowledge-base search hits out of a harness
 * tool_result payload. Two shapes appear in the wild:
 *   - MCP (Claude): Ri's `search` tool's result — a JSON array
 *     of hydrated hits, possibly wrapped in the action envelope.
 *   - CLI (Codex): shell output of `<cli> agent search`, which prints the
 *     same array as JSON on stdout.
 * Anything that doesn't parse into an array of {type,id,...} records is
 * silently ignored — this only feeds the fallback context block.
 */
function collectHitsFromToolContent(content: string, into: Record<string, unknown>[]): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return;
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const envelope = parsed as Record<string, unknown>;
    if (Array.isArray(envelope.result)) parsed = envelope.result;
  }
  if (!Array.isArray(parsed)) return;
  for (const entry of parsed) {
    if (entry && typeof entry === 'object' && 'type' in entry && 'id' in entry) {
      into.push(entry as Record<string, unknown>);
    }
  }
}

function renderSearchHits(results: Record<string, unknown>[]): string {
  if (results.length === 0) return '';

  // Deduplicate by entity id
  const seen = new Set<string>();
  const unique = results.filter((r) => {
    const id = r.id as string;
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });

  return unique
    .map((r) => {
      const rec = r as Record<string, unknown>;
      const type = rec.type as string;
      if (type === 'task') {
        return `- Task: "${rec.title}"${rec.description ? `: ${rec.description}` : ''}${rec.userContext ? ` (note: ${rec.userContext})` : ''}`;
      }
      if (type === 'note') {
        const body = rec.body as string | undefined;
        const snippet = body ? `: ${body.slice(0, 200)}${body.length > 200 ? '...' : ''}` : '';
        return `- Note: "${rec.title}"${snippet}`;
      }
      if (type === 'stream') {
        const text = rec.rawText as string | undefined;
        const snippet = text ? text.slice(0, 200) + (text.length > 200 ? '...' : '') : '';
        return `- Stream entry (${rec.createdAt}): ${snippet}`;
      }
      return null;
    })
    .filter(Boolean)
    .join('\n');
}

// ─── Pipeline ───────────────────────────────────────────────────

export async function generateDeck(
  generationContext: DeckGenerationContext,
  opts: { origin?: DeckOrigin } = {},
): Promise<DeckRecord> {
  const db = getDb();
  const now = new Date();
  const fiveDaysAgo = new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000).toISOString();

  // ═══════════════════════════════════════════════════════════════
  // Phase 1: Deterministic context (DB queries)
  // ═══════════════════════════════════════════════════════════════

  // What's been passed over three decks in a row rests, so the deck has room
  // for something else (docs/deck-chats.md).
  const today = todayLocalDate(now);
  const resting = restingToday(listPastDecks(addDays(today, -REST_LOOK_BACK_DAYS), today), today);
  // One they've put back on today's deck stays up for it.
  for (const entry of getActiveDeckForDate(today)?.items ?? []) if (entry.source === 'user') resting.delete(restKey(entry));
  const candidates = readyDeckCandidates(now);
  const { tasks: allTasks, rested } = restTasks(candidates, resting, today, DECK_MAX_ITEMS, subtaskChanges(candidates.map((task) => task.id)));
  const restedIds = new Set(rested.map(({ task }) => task.id));
  const taskMap = new Map(allTasks.map((t) => [t.id, t]));

  const parentIds = allTasks.map((t) => t.id);
  const allSubtasks =
    parentIds.length > 0
      ? db
          .select()
          .from(tasks)
          .where(and(inArray(tasks.status, ['todo', 'in_progress', 'consider']), isNotNull(tasks.parentId)))
          .all()
          .filter((s) => s.parentId && taskMap.has(s.parentId))
      : [];

  const completedSubtasks =
    parentIds.length > 0
      ? db
          .select()
          .from(tasks)
          .where(and(eq(tasks.status, 'done'), isNotNull(tasks.parentId)))
          .all()
          .filter((s) => s.parentId && taskMap.has(s.parentId))
      : [];

  const subtasksByParent = new Map<string, { id: string; title: string; completed: boolean }[]>();
  for (const s of [...allSubtasks, ...completedSubtasks]) {
    if (!s.parentId) continue;
    const list = subtasksByParent.get(s.parentId) ?? [];
    list.push({ id: s.id, title: s.title, completed: s.status === 'done' });
    subtasksByParent.set(s.parentId, list);
  }

  const activeAreas = db
    .select()
    .from(areas)
    .where(eq(areas.status, 'active'))
    .orderBy(areas.sortOrder)
    .all();

  const areaMap = new Map(activeAreas.map((a) => [a.id, a.name]));

  const recentCompletions = db
    .select({
      taskTitle: tasks.title,
      completedAt: taskCompletions.completedAt,
      areaId: tasks.areaId,
    })
    .from(taskCompletions)
    .innerJoin(tasks, eq(taskCompletions.taskId, tasks.id))
    .where(gte(taskCompletions.completedAt, fiveDaysAgo))
    .orderBy(desc(taskCompletions.completedAt))
    .limit(20)
    .all();

  // ─── Previous deck — for reconciliation (carry / defer / drop) ───
  // The most recent deck is "what the user was last looking at": yesterday's
  // on the first generation of the day, or today's current version on a
  // same-day regen (which we then supersede). Resolve each prior item's
  // current status so the model can decide carry/defer/drop.
  const previousDeck = getLatestDeck();
  let previousDeckItems: { taskId: string; title: string; status: 'done' | 'active' | 'gone' }[] =
    [];
  if (previousDeck) {
    // A chat needs no carrying: it's there for as long as it asks. Nor does what rests, which is decided already.
    const previousTasks = deckTasks(previousDeck.items).filter((i) => !restedIds.has(i.taskId));
    const prevIds = previousTasks.map((i) => i.taskId);
    if (prevIds.length > 0) {
      const rows = db
        .select({ id: tasks.id, title: tasks.title, status: tasks.status })
        .from(tasks)
        .where(inArray(tasks.id, prevIds))
        .all();
      const byId = new Map(rows.map((r) => [r.id, r]));
      previousDeckItems = previousTasks.map((it) => {
        const t = byId.get(it.taskId);
        const status: 'done' | 'active' | 'gone' = !t
          ? 'gone'
          : t.status === 'done'
            ? 'done'
            : 'active';
        return { taskId: it.taskId, title: t?.title ?? '(removed task)', status };
      });
    }
  }

  // TODO: Read from user_profile table or USER.md file when implemented
  const userProfile: string | undefined = undefined;

  const parentTitleMap = new Map<string, string>();
  for (const t of allTasks) parentTitleMap.set(t.id, t.title);
  const teamNames = new Map(listTeamConnections().map((c) => [c.id, c.name]));

  const promptTasks = allTasks.map((t) => ({
    id: t.id,
    title: t.title,
    description: t.description,
    outcome: t.outcome,
    parentId: t.parentId,
    parentTitle: t.parentId ? parentTitleMap.get(t.parentId) : undefined,
    areaName: t.areaId ? areaMap.get(t.areaId) : undefined,
    energy: t.energy,
    effort: t.effort,
    hardDeadline: t.hardDeadline,
    lastProgressAt: t.lastProgressAt,
    timesDeferred: t.timesDeferred,
    blockedOn: t.blockedOn,
    userContext: t.userContext,
    subtasks: subtasksByParent.get(t.id),
    personalPriority: t.sortKey,
    team: t.sourceTeamId ? { name: teamNames.get(t.sourceTeamId) ?? 'a team', area: t.source?.area?.name ?? null, assigned: !!t.source?.assigned, deliberatelyAdded: !!t.source?.addedAt } : null,
  }));

  const promptAreas = activeAreas.map((a) => ({
    id: a.id,
    name: a.name,
    userContext: a.userContext,
    status: a.status,
  }));

  const promptCompletions = recentCompletions.map((c) => ({
    taskTitle: c.taskTitle,
    completedAt: c.completedAt,
    areaName: c.areaId ? areaMap.get(c.areaId) : undefined,
  }));

  // ─── Today's time — sizing context ───
  // Calendar is empty until an integration registers a provider; until then this
  // degrades to "a full workday", and an explicit time budget (context or
  // user_state) still drives sizing.
  const forDate = today;
  const us = getUserState();
  const workdayStart = us?.workdayStart ?? '09:00';
  const workdayEnd = us?.workdayEnd ?? '18:00';
  const calendarRead = await readCalendarDay(forDate);
  const calendarBlocks = calendarRead.blocks;
  const gaps = computeFreeGaps(calendarBlocks, { workdayStart, workdayEnd, date: forDate });
  const calendarMinutes = availableMinutes(gaps);
  const effectiveMinutes = generationContext.availableMinutes ?? us?.availableMinutes ?? calendarMinutes;
  const timeContext = {
    availableMinutes: effectiveMinutes,
    workdayStart,
    workdayEnd,
    hasCalendar: calendarBlocks.length > 0,
    gaps: gaps.map((g) => ({ label: formatGap(g), minutes: g.minutes })),
    ...(calendarRead.availability !== 'known' ? { calendarAvailability: calendarRead.availability } : {}),
    ...(calendarRead.detail ? { calendarDetail: calendarRead.detail.slice(0, 300) } : {}),
  };

  // The user's plain-language source instructions (DECK.md), injected so the
  // gathering step knows which connected services to consult and how.
  const deckInstructions = readDeckInstructions() ?? undefined;

  const asks = (await openAsks().catch((err): DeckAsk[] => {
    console.warn('[deck] could not read the chats waiting on you, planning without them', err);
    return [];
  })).filter((ask) => !resting.has(restKey(ask)));

  const basePrompt = buildDeckPrompt({
    tasks: promptTasks,
    asks,
    areas: promptAreas,
    recentCompletions: promptCompletions,
    previousDeckItems,
    timeContext,
    generationContext,
    userProfile,
    deckInstructions,
  });

  // ═══════════════════════════════════════════════════════════════
  // Phase 2: AI context gathering (agentic — KB + calendar + the user's
  // connected, read-only tools, steered by their DECK.md instructions)
  // ═══════════════════════════════════════════════════════════════

  // The gathering pass runs through the default harness. Tools (the
  // Ri `search` + `get_day_shape` actions and the user's
  // read-only integration actions) attach as MCP servers when the harness
  // supports it; otherwise the run sits at the app root where the
  // installed AGENTS.md surface routes the same actions through the CLI
  // (Bash stays available on that path for exactly this reason).
  const providerType = resolveBackgroundHarness();
  // Recorded on the persisted deck: which harness/model generated it.
  const generationModel = `${providerType}/${standardModelFor(providerType) ?? 'default'}`;

  let gatheredBrief = '';
  let searchContext = '';
  try {
    const searchHits: Record<string, unknown>[] = [];
    const onEvent = (event: StreamEvent) => {
      if (event.type !== 'tool_result' || event.isError) return;
      collectHitsFromToolContent(event.content, searchHits);
    };

    let toolConfig: {
      mcpServers?: McpServerConfig[];
      allowedTools?: string[];
      disallowedTools?: string[];
      skipPermissions?: boolean;
    };
    if (harnessSupportsMcp(providerType)) {
      const servers = [homeMcpServer(), integrationsMcpServer()].filter(
        (s): s is McpServerConfig => s !== null,
      );
      const integrationAllow = (await getReadOnlyIntegrationToolNames()).map(
        (name) => `mcp__${INTEGRATIONS_MCP_SERVER_NAME}__${name}`,
      );
      toolConfig = {
        mcpServers: servers,
        // Gathering is strictly read-only: search, day shape, and the
        // non-mutating integration actions. Everything else is denied.
        allowedTools: [
          `mcp__${HOME_MCP_SERVER_NAME}__search`,
          `mcp__${HOME_MCP_SERVER_NAME}__get_day_shape`,
          ...integrationAllow,
        ],
        disallowedTools: ['Write', 'Edit', 'NotebookEdit', 'Bash'],
      };
    } else {
      toolConfig = {
        skipPermissions: true,
        disallowedTools: ['Write', 'Edit', 'NotebookEdit'],
      };
    }

    const contextResult = await runHarnessText({
      label: 'deck-context',
      tier: 'standard',
      maxTurns: 12,
      timeoutSec: 240,
      system: CONTEXT_GATHERING_PROMPT,
      prompt: basePrompt,
      onEvent,
      ...toolConfig,
    });
    gatheredBrief = contextResult.text;
    searchContext = renderSearchHits(searchHits);
  } catch (err) {
    // Gathering is best-effort — a tool/model hiccup must never block the deck.
    console.warn('[deck] context gathering failed, generating without live context', err);
  }

  // ═══════════════════════════════════════════════════════════════
  // Phase 3: Generate deck (structured output, guaranteed)
  // ═══════════════════════════════════════════════════════════════

  // Prefer the model's synthesized brief (it already folds in KB hits, calendar,
  // and any connected sources); fall back to raw KB hits.
  const liveContext = gatheredBrief
    ? `\n\n[Live Context]\nGathered from your connected tools and knowledge base:\n${gatheredBrief}`
    : searchContext
      ? `\n\n[Live Context]\nFrom your notes, stream entries, and related tasks:\n${searchContext}`
      : '';
  const enrichedPrompt = `${basePrompt}${liveContext}`;

  const aiResponse = await runHarnessJson({
    label: 'deck-generate',
    tier: 'standard',
    timeoutSec: 240,
    schema: deckResponseSchema,
    shape: DECK_RESPONSE_SHAPE,
    system: DECK_SYSTEM_PROMPT,
    prompt: enrichedPrompt,
  });

  // ═══════════════════════════════════════════════════════════════
  // Build the change log (carried / deferred / dropped / added)
  // ═══════════════════════════════════════════════════════════════

  // Revalidate + dedupe every model-returned id against the EXACT eligible set
  // (the authoritative Ready Todo tasks) before persistence — the model can
  // hallucinate or repeat an id, and only genuinely-eligible tasks belong in the
  // stack. This also naturally caps the stack at however many are eligible.
  const eligibleIds = new Set(allTasks.map((t) => t.id));
  const askById = new Map(asks.map((ask) => [`${CHAT_ID_PREFIX}${ask.chatId}`, ask]));
  const usedIds = new Set<string>();
  const left = { tasks: DECK_MAX_ITEMS, chats: DECK_MAX_CHATS };
  const deckItems: DeckEntry[] = aiResponse.items.flatMap((item): DeckEntry[] => {
    const ask = askById.get(item.taskId);
    if ((!ask && !eligibleIds.has(item.taskId)) || usedIds.has(item.taskId) || left[ask ? 'chats' : 'tasks'] <= 0) return [];
    usedIds.add(item.taskId);
    left[ask ? 'chats' : 'tasks'] -= 1;
    return [ask
      ? { chatId: ask.chatId, rationale: item.rationale, askedAt: ask.askedAt, source: 'ai' }
      : { taskId: item.taskId, rationale: item.rationale, continuityContext: item.continuityContext, source: 'ai' }];
  });

  // Alternatives are likewise eligible-only and never duplicate a stack item.
  const validatedAlternatives = (aiResponse.alternatives ?? []).filter((alt) => {
    if (!eligibleIds.has(alt.taskId) || usedIds.has(alt.taskId)) return false;
    usedIds.add(alt.taskId);
    return true;
  });

  const prevIdSet = new Set(previousDeckItems.map((p) => p.taskId));
  const newItemIds = new Set(deckTasks(deckItems).map((i) => i.taskId));
  const changes: DeckChange[] = [];

  // Title resolver — denormalize the task title into each change so the UI
  // renders even after a task is completed or deleted.
  const titleById = new Map<string, string>();
  for (const p of previousDeckItems) titleById.set(p.taskId, p.title);
  for (const t of allTasks) titleById.set(t.id, t.title);

  // Reconciliation decisions on the previous deck's items. Trust the deck
  // `items` array as ground truth: don't claim "carried" for something the
  // model left off, or "deferred/dropped" for something it actually kept.
  for (const r of aiResponse.reconciliation ?? []) {
    if (!prevIdSet.has(r.taskId)) continue;
    if (r.decision === 'carry') {
      if (!newItemIds.has(r.taskId)) continue;
      changes.push({
        kind: 'carried',
        taskId: r.taskId,
        title: titleById.get(r.taskId),
        reason: r.reason,
        source: 'reconcile',
      });
    } else {
      if (newItemIds.has(r.taskId)) continue;
      changes.push({
        kind: r.decision === 'defer' ? 'deferred' : 'dropped',
        taskId: r.taskId,
        title: titleById.get(r.taskId),
        reason: r.reason,
        source: 'reconcile',
      });
    }
  }

  // Anything new on today's deck that wasn't on the previous one. Only
  // meaningful when there *was* a previous deck (else everything is "new").
  if (previousDeck) {
    for (const item of deckTasks(deckItems)) {
      if (!prevIdSet.has(item.taskId)) {
        changes.push({
          kind: 'added',
          taskId: item.taskId,
          title: titleById.get(item.taskId),
          reason: item.rationale,
          source: 'reconcile',
        });
      }
    }
  }

  // What starts its rest today says so, once, among what moved off.
  for (const { task, rest, decks } of rested) {
    if (!rest.starts) continue;
    changes.push({
      kind: 'deferred',
      taskId: task.id,
      title: task.title,
      reason: `On the deck ${decks} days in a row without a start, so it rests until ${formatLocalDate(rest.until)}.`,
      source: 'reconcile',
    });
  }

  // ═══════════════════════════════════════════════════════════════
  // Persist as a new active version for today (supersedes the prior one)
  // ═══════════════════════════════════════════════════════════════

  return supersedeAndInsertDeck({
    forDate,
    context: generationContext.context ?? null,
    contextTags: generationContext.contextTags ?? [],
    framing: aiResponse.framing ?? null,
    items: deckItems,
    alternatives: validatedAlternatives,
    searchContext: gatheredBrief || searchContext || null,
    model: generationModel,
    origin: opts.origin ?? 'manual',
    changes,
    calendarSnapshot: calendarBlocks,
  });
}

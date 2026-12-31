"use client";
import { Callout } from '@/components/system/callout';

import { Button } from '@/components/system/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useDashboard } from '@/contexts/dashboard-context';
import type { DeckChange, DeckRecord, TaskRecord } from '@/db/types';
import { useAreas } from '@/hooks/use-areas';
import { useTaskLifecycle } from '@/hooks/use-task-lifecycle';
import { useCompleteTask, useTasks } from '@/hooks/use-tasks';
import type { DeckGenerationContext } from '@/lib/ai/deck-generation';
import { apiErrorBody, apiErrorStatus, apiErrorText } from '@/lib/api/client';
import type { TaskListDTO } from '@/lib/api/dto/entity-list';
import { calendarDaysUntil, formatLocalDate } from '@/lib/dates';
import { isClientReadyTodo } from '@/lib/deck/client-ready';
import { todayLocalDate } from '@/lib/deck/date';
import { deckTasks, isDeckChat } from '@/lib/deck/entries';
import { appendDeckItem, prependDeckItem, toPersistedDeckItems } from '@/lib/deck/quick-add';
import { pageStream } from '@/lib/realtime/page-stream';
import { trpcClient } from '@/lib/trpc/client';
import { rpcQuery } from '@/lib/trpc/request-options';
import type {
	AlternativeItem,
	DeckCard,
	DeckChangeView,
	DeckItem,
	DeckPlan,
	RoutineItem,
	WorkMode,
} from '@/types/dashboard';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CheckInIntake } from './check-in-intake';
import { CurrentWorkSection } from './current-work-section';
import { DeadlineBand } from './deadline-band';
import { DeckAddBar } from './deck-add-bar';
import { DeckConductor } from './deck-conductor';
import { DeckDayBar } from './deck-day-bar';
import { DeckEmpty } from './deck-empty';
import { DeckInterruptBanner } from './deck-interrupt-banner';
import { DeckMoreOptions } from './deck-more-options';
import { DeckTaskBrowser } from './deck-task-browser';
import { DeckToday } from './deck-today';
import type { DeckVersionSummary } from './deck-versions';

// ─── Helpers ────────────────────────────────────────────────────

const EFFORT_SHORT: Record<string, string> = {
  trivial: 'XS',
  small: 'S',
  medium: 'M',
  large: 'L',
  epic: 'XL',
};

/**
 * Only the fields this function actually reads. Declaring the narrow shape
 * lets it accept both a list row (a DTO, which carries an excerpt rather
 * than a body) and a freshly created task from quick-add (a full record).
 */
type DeckTaskSource = Omit<TaskRecord, 'body'>;

function taskToDeckItem(
  task: DeckTaskSource,
  areaMap: Map<string, string>,
  parentMap: Map<string, string>,
): DeckItem {
  return {
    id: task.id,
    title: task.title,
    parentTitle: task.parentId ? parentMap.get(task.parentId) : undefined,
    areaId: task.areaId ?? undefined,
    areaName: task.areaId ? areaMap.get(task.areaId) : undefined,
    sourceTeamId: task.sourceTeamId ?? null,
    sourceArea: task.source?.area ?? null,
    rationale: task.description || task.outcome || '',
    energy: task.energy ?? undefined,
    effort: task.effort ? EFFORT_SHORT[task.effort] ?? task.effort : undefined,
    hardDeadline: task.hardDeadline ?? undefined,
    taskId: task.id,
  };
}

// ─── Routines / habits ──────────────────────────────────────────
// Hidden until real tracking exists (no schema/queries yet). The day
// bar hides the habits pill whenever this is empty, so once routines
// are fetched from a real source the UI reappears automatically.
// Prior mock shape, kept for reference when wiring this up:
//   { id: 'rt1', title: 'Work out', completedCount: 3, targetCount: 4, period: 'this week', streak: 12, taskId: 'task-rt1' }
const MOCK_ROUTINES: RoutineItem[] = [];

// ─── Hydrate a persisted DeckRecord into a client DeckPlan ──────

function hydrateDeckRecord(
  record: DeckRecord,
  tasks: TaskListDTO[],
  areaMap: Map<string, string>,
  parentMap: Map<string, string>,
): DeckPlan {
  const taskById = new Map<string, TaskListDTO>();
  tasks.forEach(t => taskById.set(t.id, t));

  const items: DeckCard[] = [];
  for (const dbItem of record.items) {
    if (isDeckChat(dbItem)) {
      const { chatId, rationale, askedAt, source } = dbItem;
      items.push({ id: `chat:${chatId}`, chatId, rationale, askedAt, ...(source === 'user' && { manuallyAdded: true }) });
      continue;
    }
    const task = taskById.get(dbItem.taskId);
    if (!task) continue;
    const item = taskToDeckItem(task, areaMap, parentMap);
    item.rationale = dbItem.rationale;
    if (dbItem.continuityContext) item.continuityContext = dbItem.continuityContext;
    if (dbItem.source === 'user') item.manuallyAdded = true;

    const childTasks = tasks.filter(t => t.parentId === task.id);
    if (childTasks.length > 0) {
      item.subtasks = childTasks.map(ct => ({
        id: ct.id,
        title: ct.title,
        effort: ct.effort ? EFFORT_SHORT[ct.effort] ?? ct.effort : undefined,
        completed: ct.status === 'done',
      }));
    }
    items.push(item);
  }

  // Resolve the change log. Title is denormalized on the change record, so
  // these render even for tasks that have since been completed or deleted
  // (and so aren't in the active task list).
  const changes: DeckChangeView[] = [];
  for (const ch of ((record.changes ?? []) as DeckChange[])) {
    const task = taskById.get(ch.taskId);
    changes.push({
      kind: ch.kind,
      taskId: ch.taskId,
      title: ch.title ?? task?.title ?? 'Task',
      sourceTeamId: task?.sourceTeamId, sourceArea: task?.source?.area,
      areaName: task?.areaId ? areaMap.get(task.areaId) : undefined,
      reason: ch.reason,
      channel: ch.channel,
      source: ch.source,
    });
  }
  const bumpedIds = new Set(
    changes
      .filter(c => c.kind === 'deferred' || c.kind === 'dropped' || c.kind === 'bumped')
      .map(c => c.taskId),
  );

  const alternatives: AlternativeItem[] = [];
  for (const dbAlt of (record.alternatives as { taskId: string; reason: string }[])) {
    const task = taskById.get(dbAlt.taskId);
    if (!task) continue;
    // Don't double-list: a bumped item already shows in its own lane.
    if (bumpedIds.has(dbAlt.taskId)) continue;
    alternatives.push({
      id: task.id,
      title: task.title,
      parentTitle: task.parentId ? parentMap.get(task.parentId) : undefined,
      areaId: task.areaId ?? undefined,
      areaName: task.areaId ? areaMap.get(task.areaId) : undefined,
      sourceTeamId: task.sourceTeamId ?? null,
      sourceArea: task.source?.area ?? null,
      energy: task.energy ?? undefined,
      effort: task.effort ? EFFORT_SHORT[task.effort] ?? task.effort : undefined,
      reason: dbAlt.reason,
      taskId: task.id,
    });
  }

  return {
    deckId: record.id,
    forDate: record.forDate ?? undefined,
    framing: record.framing ?? undefined,
    items,
    alternatives,
    changes,
    radarItems: [],
    generatedAt: record.createdAt,
  };
}

/** One stored version of a deck. */
const deckStamp = (record: { id: string; updatedAt: string }) => `${record.id}:${record.updatedAt}`;

// ─── Main container ─────────────────────────────────────────────

type DeckPhase = 'intake' | 'deck';

export function DeckContainer() {
  const { enterFocusMode, activeDeckId, clearActiveDeckId } = useDashboard();

  // ─── Fetch real data ──────────────────────────────────────────

  // Every one of them: a card whose task isn't in here can't be drawn, and the next save would drop it from the deck.
  const { data: tasks } = useTasks({ status: 'active' });
  const { data: areas } = useAreas();
  const completeTask = useCompleteTask();
  const lifecycle = useTaskLifecycle();

  const areaMap = useMemo(() => {
    const m = new Map<string, string>();
    areas?.forEach(a => m.set(a.id, a.name));
    return m;
  }, [areas]);

  const parentMap = useMemo(() => {
    const m = new Map<string, string>();
    tasks?.forEach(t => m.set(t.id, t.title));
    return m;
  }, [tasks]);

  // ─── State ──────────────────────────────────────────────────

  const [phase, setPhase] = useState<DeckPhase>('intake');
  const [plan, setPlan] = useState<DeckPlan | null>(null);

  // Always-latest snapshot of the plan, so a persist retry (fired later from a
  // toast action) re-sends the current deck rather than a stale one — a retry
  // must never clobber changes the user made after the failed write.
  const planRef = useRef<DeckPlan | null>(null);
  planRef.current = plan;

  // Filter state
  const [areaFilter, setAreaFilter] = useState<string | null>(null);
  const [workMode, setWorkMode] = useState<WorkMode>(null);
  const [filterDueToday, setFilterDueToday] = useState(false);

  // Deck interaction state
  const [completedItems, setCompletedItems] = useState<DeckItem[]>([]);
  const [routines, setRoutines] = useState<RoutineItem[]>(MOCK_ROUTINES);
  const [moreOptionsCollapsed, setMoreOptionsCollapsed] = useState(true);
  const [taskBrowserOpen, setTaskBrowserOpen] = useState(false);

  // Tasks created via quick-add this session, held locally until the shared
  // tasks list refetches. `useCreateTask` deliberately doesn't insert a new row
  // into the active-tasks list (the server owns filter placement), so without
  // this overlay a freshly created task would be appended to the deck plan but
  // instantly filtered back out by the Ready gate until the list catches up —
  // the new card would blink and vanish. The overlay makes it Ready-eligible
  // immediately and is pruned the moment the authoritative list carries it.
  const [localTasks, setLocalTasks] = useState<DeckTaskSource[]>([]);

  // ─── Persist deck mutations ───────────────────────────────────
  // Write the whole items+alternatives array (never a delta) so every save
  // preserves the rest of the deck. A failed write is never swallowed: it
  // surfaces a toast with Retry, and the retry re-sends the *current* plan so
  // membership the user added can't silently vanish on reload.
  // Every save sends the whole deck, so a window must be showing the newest one
  // before it saves: another window's reorder is loaded as it happens (below).
  const savesInFlight = useRef(0);
  const shownStamp = useRef<string | null>(null);
  const persistDeck = useCallback((deckId: string, nextPlan: DeckPlan) => {
    const attempt = (p: DeckPlan) => {
      const body = {
        items: toPersistedDeckItems(p.items),
        alternatives: p.alternatives.map(alt => ({ taskId: alt.taskId, reason: alt.reason })),
      };
      savesInFlight.current += 1;
      trpcClient.deck.update.mutate({params: {id: deckId}, body: body}).then((saved) => {
        shownStamp.current = deckStamp(saved);
      }).finally(() => { savesInFlight.current -= 1; }).catch((err) => {
        console.error('Failed to persist deck:', err);
        toast.error('Could not save your deck', {
          description: apiErrorText(err),
          action: {
            label: 'Retry',
            onClick: () => attempt(planRef.current ?? p),
          },
        });
      });
    };
    attempt(nextPlan);
  }, []);

  // ─── Proactive load on mount ──────────────────────────────────

  const [initialLoadDone, setInitialLoadDone] = useState(false);
  const [activeDeckRecord, setActiveDeckRecord] = useState<DeckRecord | null>(null);
  const [interruptDismissed, setInterruptDismissed] = useState(false);
  const [versions, setVersions] = useState<DeckVersionSummary[]>([]);
  // There's no deck because there's nothing to put on one yet, as in a new Ri.
  const [nothingToPlan, setNothingToPlan] = useState(false);
  const hasReadyTask = useMemo(() => (tasks ?? []).some((t) => isClientReadyTodo(t)), [tasks]);

  // Fetch the day's version history (drives the revert control).
  const loadVersions = useCallback((forDate?: string) => {
    trpcClient.deck.versionsGet.query({query: rpcQuery(forDate ? { date: forDate } : undefined)})
      .then((rows) => {
        setVersions(
          rows.map((r) => ({
            id: r.id,
            createdAt: r.createdAt,
            origin: r.origin ?? 'manual',
            isActive: r.supersededAt == null,
          })),
        );
      })
      .catch((err) => console.error('Failed to load deck versions:', err));
  }, []);

  // The deck is proactive: the server ensures today's deck on this GET, so we
  // render whatever it returns directly — no intake gate. Intake only appears
  // as a fallback when there's no deck at all (e.g. generation unavailable).
  useEffect(() => {
    if (!tasks || initialLoadDone) return;

    trpcClient.deck.current.query({})
      .then((record) => {
        if (record) {
          const hydrated = hydrateDeckRecord(record, tasks, areaMap, parentMap);
          setPlan(hydrated);
          setActiveDeckRecord(record);
          setPhase('deck');
          loadVersions(record.forDate ?? undefined);
        } else {
          setNothingToPlan(!hasReadyTask);
        }
      })
      .catch(err => console.error('Failed to load deck:', err))
      .finally(() => setInitialLoadDone(true));
  }, [tasks, areaMap, parentMap, initialLoadDone, loadVersions, hasReadyTask]);

  // The first task starts the deck, wherever it was added.
  useEffect(() => {
    if (!nothingToPlan || !hasReadyTask) return;
    setNothingToPlan(false);
    setInitialLoadDone(false);
  }, [nothingToPlan, hasReadyTask]);

  // ─── Load specific deck when navigated from chat ────────────

  useEffect(() => {
    if (!activeDeckId || !tasks) return;

    // If we already have this deck loaded, just clear the trigger
    if (activeDeckRecord?.id === activeDeckId) {
      clearActiveDeckId();
      return;
    }

    trpcClient.deck.get.query({params: {id: activeDeckId}})
      .then((record) => {
        const hydrated = hydrateDeckRecord(record, tasks, areaMap, parentMap);
        setPlan(hydrated);
        setActiveDeckRecord(record);
        setPhase('deck');
        setInitialLoadDone(true);
        loadVersions(record.forDate ?? undefined);
      })
      .catch(err => console.error('Failed to load deck:', err))
      .finally(() => clearActiveDeckId());
  }, [activeDeckId, tasks, areaMap, parentMap, activeDeckRecord, clearActiveDeckId, loadVersions]);

  // ─── Follow changes made elsewhere ──────────────────────────
  // Another window reordering, or the morning refresh replacing the deck.
  // Our own save comes back here too, already shown. Changes aren't replayed
  // to a window that was hidden or asleep, so it asks on reconnecting.
  useEffect(() => {
    if (activeDeckRecord) shownStamp.current = deckStamp(activeDeckRecord);
  }, [activeDeckRecord]);
  // A task added in another window reaches the deck before it reaches our task
  // list. Until the list catches up the deck here is short of it, and a save
  // would drop it, so the deck is drawn again the moment the task is known.
  const awaited = useRef<{ record: DeckRecord; taskIds: string[] } | null>(null);
  useEffect(() => {
    const waiting = awaited.current;
    if (!waiting || !tasks || savesInFlight.current > 0) return;
    if (shownStamp.current !== deckStamp(waiting.record)) { awaited.current = null; return; }
    const known = new Set(tasks.map(t => t.id));
    const still = waiting.taskIds.filter(id => !known.has(id));
    if (still.length === waiting.taskIds.length) return;
    awaited.current = still.length ? { ...waiting, taskIds: still } : null;
    setPlan(hydrateDeckRecord(waiting.record, tasks, areaMap, parentMap));
  }, [tasks, areaMap, parentMap]);
  useEffect(() => {
    if (!tasks) return;
    return pageStream().subscribeGlobal((event, data) => {
      const change = data as { entity?: string; id?: string } | null;
      const reconnected = event === 'ready';
      if (!activeDeckRecord || (!reconnected && (event !== 'entity_updated' || change?.entity !== 'deck'))) return;
      // An older version opened from a chat stays as it is.
      const thisOne = reconnected ? !!activeDeckRecord.supersededAt : change?.id === activeDeckRecord.id;
      if (activeDeckRecord.supersededAt && !thisOne) return;
      const read = thisOne
        ? trpcClient.deck.get.query({ params: { id: activeDeckRecord.id } })
        : trpcClient.deck.current.query({});
      read.then((record) => {
        if (!record || savesInFlight.current > 0 || shownStamp.current === deckStamp(record)) return;
        const known = new Set(tasks.map(t => t.id));
        awaited.current = { record, taskIds: deckTasks(record.items).map(item => item.taskId).filter(id => !known.has(id)) };
        setPlan(hydrateDeckRecord(record, tasks, areaMap, parentMap));
        setActiveDeckRecord(record);
        loadVersions(record.forDate ?? undefined);
      }).catch((err) => console.error('Failed to refresh deck:', err));
    });
  }, [tasks, areaMap, parentMap, activeDeckRecord, loadVersions]);

  // ─── Filtered items ─────────────────────────────────────────

  // Tasks that are In progress are shown by Current Work above the stack; a
  // Reconcile the persisted Deck against Ready state on every render: a deck item
  // (stack or alternative) is only shown while its task is still Ready Todo. This
  // is the client half of the shared Ready predicate, so a task that has since
  // become In progress, Done, Archived, blocked, deferred (resurfaceAfter), or
  // future-recurring drops out immediately, in both the stack and alternatives.
  // A persisted item whose task is no longer in the active set (retired) drops.
  const readyTaskIds = useMemo(() => {
    const ids = new Set((tasks ?? []).filter(t => isClientReadyTodo(t)).map(t => t.id));
    // A quick-added task is Ready the instant it's created; keep it eligible
    // until the authoritative list carries it (then the pruning effect drops
    // the overlay entry and the real row's live status takes over).
    for (const t of localTasks) {
      if (isClientReadyTodo(t)) ids.add(t.id);
    }
    return ids;
  }, [tasks, localTasks]);

  // Drop overlay entries once the shared tasks list carries them, so the
  // server's copy (and its real, possibly-since-changed status) always wins.
  useEffect(() => {
    if (localTasks.length === 0 || !tasks) return;
    const known = new Set(tasks.map(t => t.id));
    if (localTasks.some(t => known.has(t.id))) {
      setLocalTasks(prev => prev.filter(t => !known.has(t.id)));
    }
  }, [tasks, localTasks]);

  // Chats pass: whether one still waits on you, and fits a filter, is told from the chat (DeckWithChats).
  const filteredItems = useMemo(() => {
    if (!plan) return [];
    return plan.items.filter(item => {
      if (isDeckChat(item)) return true;
      if (!readyTaskIds.has(item.taskId)) return false;
      if (areaFilter && item.areaId !== areaFilter) return false;
      if (workMode && item.energy !== workMode) return false;
      if (filterDueToday && calendarDaysUntil(item.hardDeadline) !== 0) return false;
      return true;
    });
  }, [plan, areaFilter, workMode, filterDueToday, readyTaskIds]);

  const dueTodayCount = useMemo(() => {
    if (!plan) return 0;
    return deckTasks(plan.items).filter(item => readyTaskIds.has(item.taskId) && calendarDaysUntil(item.hardDeadline) === 0).length;
  }, [plan, readyTaskIds]);

  const filteredAlternatives = useMemo(() => {
    if (!plan) return [];
    return plan.alternatives.filter(item => {
      if (!readyTaskIds.has(item.taskId)) return false;
      if (areaFilter && item.areaId !== areaFilter) return false;
      if (workMode && item.energy !== workMode) return false;
      return true;
    });
  }, [plan, areaFilter, workMode, readyTaskIds]);

  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo(0, 0);
  }, [phase]);

  // ─── Generate deck ──────────────────────────────────────────

  const [generating, setGenerating] = useState(false);

  const generateDeck = useCallback(async (generationContext: DeckGenerationContext = {}) => {
    if (!tasks) return;

    setGenerating(true);

    try {
      const record = await trpcClient.deck.generatePost.mutate({body: generationContext});
      const hydrated = hydrateDeckRecord(record, tasks, areaMap, parentMap);
      setPlan(hydrated);
      setActiveDeckRecord(record);
      setPhase('deck');
      loadVersions(record.forDate ?? undefined);
    } catch (err) {
      if (apiErrorStatus(err) !== undefined) {
        console.error('Deck generation failed:', apiErrorBody(err) ?? apiErrorText(err));
      } else {
        console.error('Deck generation error:', err);
      }
      generateDeckFallback();
    } finally {
      setGenerating(false);
    }
  }, [tasks, areaMap, parentMap, loadVersions]);

  // Fallback: simple client-side deck (no AI)
  const generateDeckFallback = useCallback(() => {
    if (!tasks) return;

    // Fallback draws from Ready Todo only, same as generation.
    const topLevel = tasks.filter(t => !t.parentId && isClientReadyTodo(t));
    const deckTasks = topLevel.slice(0, 7);
    const altTasks = topLevel.slice(7, 12);

    const items: DeckItem[] = deckTasks.map(t => taskToDeckItem(t, areaMap, parentMap));
    const alternatives: AlternativeItem[] = altTasks.map(t => ({
      id: t.id,
      title: t.title,
      parentTitle: t.parentId ? parentMap.get(t.parentId) : undefined,
      areaId: t.areaId ?? undefined,
      areaName: t.areaId ? areaMap.get(t.areaId) : undefined,
      sourceTeamId: t.sourceTeamId ?? null,
      sourceArea: t.source?.area ?? null,
      energy: t.energy ?? undefined,
      effort: t.effort ? EFFORT_SHORT[t.effort] ?? t.effort : undefined,
      reason: 'Lower in priority',
      taskId: t.id,
    }));

    setPlan({
      items,
      alternatives,
      radarItems: [],
      generatedAt: new Date().toISOString(),
    });
    setPhase('deck');
  }, [tasks, areaMap, parentMap]);

  // ─── Intake handlers ───────────────────────────────────────

  const handleIntakeSubmit = useCallback((context: string, chips: string[]) => {
    generateDeck({ context: context || undefined, contextTags: chips.length > 0 ? chips : undefined });
  }, [generateDeck]);

  const handleIntakeSkip = useCallback(() => {
    generateDeck();
  }, [generateDeck]);

  // Revert to an earlier version of today's deck (the escape hatch).
  const handleRevert = useCallback(async (deckId: string) => {
    if (!tasks) return;
    try {
      const record = await trpcClient.deck.revertPost.mutate({params: {id: deckId}});
      const hydrated = hydrateDeckRecord(record, tasks, areaMap, parentMap);
      setPlan(hydrated);
      setActiveDeckRecord(record);
      loadVersions(record.forDate ?? undefined);
    } catch (err) {
      console.error('Failed to revert deck:', err);
    }
  }, [tasks, areaMap, parentMap, loadVersions]);

  // Restore a bumped (deferred/dropped) task back onto today's deck.
  const handleRestore = useCallback((taskId: string) => {
    if (!tasks) return;
    const task = tasks.find(t => t.id === taskId);
    if (!task) return;
    const item = taskToDeckItem(task, areaMap, parentMap);
    item.manuallyAdded = true;
    setPlan(prev => {
      if (!prev) return null;
      if (deckTasks(prev.items).some(i => i.taskId === taskId)) return prev; // already there
      const updated: DeckPlan = {
        ...prev,
        items: [...prev.items, item],
        // Drop it from the bumped lane (the persisted change log stays as history).
        changes: prev.changes?.filter(c => c.taskId !== taskId),
      };
      if (prev.deckId) persistDeck(prev.deckId, updated);
      return updated;
    });
  }, [tasks, areaMap, parentMap, persistDeck]);

  // ─── Deck interaction handlers ──────────────────────────────

  const handleComplete = useCallback((id: string) => {
    if (!plan) return;
    const item = deckTasks(plan.items).find(i => i.id === id);
    if (!item) return;
    // Remove the card + persist the Deck ONLY after the completion actually
    // applies. If a confirmation (open children / running workstream) is
    // cancelled, the command never succeeds and the card stays put.
    completeTask.mutate({ id: item.taskId }, {
      onSuccess: () => {
        setCompletedItems(prev => [...prev, item]);
        const updated = { ...plan, items: plan.items.filter(i => i.id !== id) };
        setPlan(updated);
        if (plan.deckId) persistDeck(plan.deckId, updated);
      },
    });
  }, [plan, completeTask, persistDeck]);

  // Start a Ready-Todo deck item: move it to In progress (persisted). It leaves
  // the generated stack (it's no longer Ready Todo) and appears in Current Work.
  // The card leaves only after the Start actually applies.
  const handleStart = useCallback((id: string) => {
    if (!plan) return;
    const item = deckTasks(plan.items).find(i => i.id === id);
    if (!item) return;
    lifecycle.start(item.taskId, {
      onSuccess: () => {
        const updated = { ...plan, items: plan.items.filter(i => i.id !== id) };
        setPlan(updated);
        if (plan.deckId) persistDeck(plan.deckId, updated);
      },
    });
  }, [plan, lifecycle, persistDeck]);

  const handleNotToday = useCallback((id: string) => {
    if (!plan) return;
    const item = plan.items.find(i => i.id === id);
    if (item && isDeckChat(item)) {
      // It's on Board either way, so it has nowhere else to be kept.
      const updated = { ...plan, items: plan.items.filter(i => i.id !== id) };
      setPlan(updated);
      if (plan.deckId) persistDeck(plan.deckId, updated);
    } else if (item) {
      const alt: AlternativeItem = {
        id: item.id,
        title: item.title,
        parentTitle: item.parentTitle,
        areaId: item.areaId,
        areaName: item.areaName,
        sourceTeamId: item.sourceTeamId ?? null,
        sourceArea: item.sourceArea ?? null,
        energy: item.energy,
        effort: item.effort,
        reason: 'Moved from deck',
        taskId: item.taskId,
      };
      const updated = {
        ...plan,
        items: plan.items.filter(i => i.id !== id),
        alternatives: [alt, ...plan.alternatives],
      };
      setPlan(updated);
      if (plan.deckId) persistDeck(plan.deckId, updated);
    }
  }, [plan, persistDeck]);

  const handlePromote = useCallback((id: string, type: 'alternative' | 'radar') => {
    if (!plan) return;
    if (type === 'alternative') {
      const alt = plan.alternatives.find(a => a.id === id);
      if (alt) {
        const newItem: DeckItem = {
          id: alt.id,
          title: alt.title,
          parentTitle: alt.parentTitle,
          areaId: alt.areaId,
          areaName: alt.areaName,
          rationale: alt.reason,
          energy: alt.energy,
          effort: alt.effort,
          taskId: alt.taskId,
          manuallyAdded: true,
        };
        const updated = {
          ...plan,
          items: [...plan.items, newItem],
          alternatives: plan.alternatives.filter(a => a.id !== id),
        };
        setPlan(updated);
        if (plan.deckId) persistDeck(plan.deckId, updated);
      }
    } else {
      const radar = plan.radarItems?.find(r => r.id === id);
      if (radar) {
        const newItem: DeckItem = {
          id: radar.id,
          title: radar.title,
          areaName: radar.areaName,
          rationale: radar.reason,
          taskId: radar.taskId || radar.id,
          manuallyAdded: true,
        };
        setPlan(prev => prev ? {
          ...prev,
          items: [...prev.items, newItem],
          radarItems: prev.radarItems?.filter(r => r.id !== id),
        } : null);
      }
    }
  }, [plan, persistDeck]);

  // The new order of the cards on screen. Ones a filter hides keep their places among them.
  const handleReorder = useCallback((shown: DeckCard[]) => {
    const moved = new Set(shown.map(item => item.id));
    setPlan(prev => {
      if (!prev) return null;
      const next = shown.values();
      const updated = { ...prev, items: prev.items.map(item => (moved.has(item.id) ? next.next().value ?? item : item)) };
      if (prev.deckId) persistDeck(prev.deckId, updated);
      return updated;
    });
  }, [persistDeck]);

  const handleFocus = useCallback((id: string) => {
    if (!plan) return;
    const item = deckTasks(plan.items).find(i => i.id === id);
    if (item) {
      enterFocusMode({
        title: item.parentTitle ? `${item.parentTitle}: ${item.title}` : item.title,
        project: item.areaName ?? item.parentTitle ?? '',
        context: item.continuityContext ?? item.rationale,
        taskId: item.taskId,
      });
    }
  }, [plan, enterFocusMode]);

  const handleSubtaskComplete = useCallback((itemId: string, subtaskId: string) => {
    // Actually complete the child task (subtaskId IS the child task id), not just
    // mark it locally. Optimistically reflect it; the tasks invalidation
    // reconciles if the completion is rejected.
    completeTask.mutate({ id: subtaskId });
    setPlan(prev => {
      if (!prev) return null;
      return {
        ...prev,
        items: prev.items.map(item =>
          item.id === itemId && !isDeckChat(item) && item.subtasks
            ? { ...item, subtasks: item.subtasks.map(s => s.id === subtaskId ? { ...s, completed: true } : s) }
            : item
        ),
      };
    });
  }, [completeTask]);

  const handleSubtaskDefer = useCallback((itemId: string, subtaskId: string) => {
    setPlan(prev => {
      if (!prev) return null;
      return {
        ...prev,
        items: prev.items.map(item =>
          item.id === itemId && !isDeckChat(item) && item.subtasks
            ? { ...item, subtasks: item.subtasks.filter(s => s.id !== subtaskId) }
            : item
        ),
      };
    });
  }, []);

  const handleSubtaskFocus = useCallback((itemId: string, subtaskId: string) => {
    if (!plan) return;
    const item = deckTasks(plan.items).find(i => i.id === itemId);
    const subtask = item?.subtasks?.find(s => s.id === subtaskId);
    if (item && subtask) {
      enterFocusMode({
        title: subtask.title,
        project: item.parentTitle ? `${item.parentTitle}: ${item.title}` : item.title,
        context: item.rationale,
        taskId: subtaskId, // focus the CHILD task, not its parent
      });
    }
  }, [plan, enterFocusMode]);

  const handleRoutineComplete = useCallback((id: string) => {
    setRoutines(prev => prev.map(r =>
      r.id === id ? { ...r, completedCount: r.completedCount + 1 } : r
    ));
  }, []);

  // ─── Re-plan (optional manual steer) ────────────────────────
  // The proactive deck is the default; this opens the check-in so the user
  // can intentionally re-deal with context (energy, time, focus).

  const handleReplan = useCallback(() => {
    setCompletedItems([]);
    setAreaFilter(null);
    setWorkMode(null);
    setFilterDueToday(false);
    setMoreOptionsCollapsed(false);
    setTaskBrowserOpen(false);
    setPhase('intake');
  }, []);

  const handleViewAllTasks = useCallback(() => {
    setTaskBrowserOpen(true);
    setMoreOptionsCollapsed(true);
  }, []);

  const handleAddFromBrowser = useCallback((task: TaskListDTO) => {
    const item = taskToDeckItem(task, areaMap, parentMap);
    item.manuallyAdded = true;
    setPlan(prev => {
      if (!prev) return null;
      const items = appendDeckItem(prev.items, item);
      if (items === prev.items) return prev; // already on the deck — no-op
      const updated = { ...prev, items };
      if (prev.deckId) persistDeck(prev.deckId, updated);
      return updated;
    });
  }, [areaMap, parentMap, persistDeck]);

  const handleRemoveFromBrowser = useCallback((taskId: string) => {
    setPlan(prev => {
      if (!prev) return null;
      const updated = { ...prev, items: prev.items.filter(i => isDeckChat(i) || i.taskId !== taskId) };
      if (prev.deckId) persistDeck(prev.deckId, updated);
      return updated;
    });
  }, [persistDeck]);

  const handleQuickAdd = useCallback((task: DeckTaskSource) => {
    // Hold the fresh task locally so it passes the Ready gate immediately,
    // before the tasks list refetch lands.
    setLocalTasks(prev => (prev.some(t => t.id === task.id) ? prev : [...prev, task]));

    // Guarantee the new item is actually visible. A brand-new quick-add task
    // carries no area, energy, or deadline, so any active filter would hide the
    // very thing the user just chose to work on. Clear the filters so it shows;
    // they're one click to re-apply.
    setAreaFilter(null);
    setWorkMode(null);
    setFilterDueToday(false);

    const item = taskToDeckItem(task, areaMap, parentMap);
    item.manuallyAdded = true;
    item.rationale = '';
    setPlan(prev => {
      if (!prev) return prev;
      // A task you just added is one you mean to work on now: it lands at the
      // top of the stack, ready to start.
      const items = prependDeckItem(prev.items, item);
      if (items === prev.items) return prev; // already on the deck — no-op
      const updated = { ...prev, items };
      if (prev.deckId) persistDeck(prev.deckId, updated);
      return updated;
    });
  }, [areaMap, parentMap, persistDeck]);

  // Pulling an existing task in from the add bar is the same intent as creating
  // one ("I want to work on this now"), so it gets the same treatment: filters
  // that would hide it are cleared and it lands at the top of the stack. (The
  // full task browser under More options keeps appending.)
  const handlePullExisting = useCallback((task: TaskListDTO) => {
    setAreaFilter(null);
    setWorkMode(null);
    setFilterDueToday(false);

    const item = taskToDeckItem(task, areaMap, parentMap);
    item.manuallyAdded = true;
    setPlan(prev => {
      if (!prev) return prev;
      const items = prependDeckItem(prev.items, item);
      if (items === prev.items) return prev; // already on the deck — no-op
      const updated = { ...prev, items };
      if (prev.deckId) persistDeck(prev.deckId, updated);
      return updated;
    });
  }, [areaMap, parentMap, persistDeck]);

  const deckTaskIds = useMemo(() => {
    if (!plan) return new Set<string>();
    return new Set(deckTasks(plan.items).map(i => i.taskId));
  }, [plan]);

  // Items moved off today's deck (reconcile or calendar) — own lane, restorable.
  const bumpedItems = useMemo<DeckChangeView[]>(() => {
    if (!plan?.changes) return [];
    return plan.changes.filter(c => c.kind === 'deferred' || c.kind === 'dropped' || c.kind === 'bumped');
  }, [plan]);

  // Changes the router escalated to a priority banner (rare).
  const interruptChanges = useMemo<DeckChangeView[]>(() => {
    if (!plan?.changes) return [];
    return plan.changes.filter(c => c.channel === 'interrupt');
  }, [plan]);

  // Re-show the interrupt banner whenever a new deck version loads.
  useEffect(() => { setInterruptDismissed(false); }, [plan?.deckId]);

  // Honest staleness: the deck on screen is not for today, which means
  // generation couldn't refresh it (e.g. the model was unavailable). The
  // deadline band above is deterministic and always current regardless, so we
  // say exactly that and offer a manual rebuild rather than hiding the gap.
  const deckIsStale =
    !!activeDeckRecord?.forDate && activeDeckRecord.forDate !== todayLocalDate();

  // ─── Render ─────────────────────────────────────────────────

  return (
    <div className="flex flex-col h-full">
      {/* Conductor, day strip and the add bar: the deck's fixed header, visible
          whenever a deck is on screen. The add bar lives here so it is always in
          the same place and never scrolls away, however many deadlines sit
          above today's stack. */}
      {phase === 'deck' && plan && (
        <>
          <DeckConductor
            areaFilter={areaFilter}
            onAreaFilterChange={setAreaFilter}
            workMode={workMode}
            onWorkModeChange={setWorkMode}
            filterDueToday={filterDueToday}
            dueTodayCount={dueTodayCount}
            onFilterDueTodayChange={setFilterDueToday}
            onReplan={handleReplan}
            generatedAt={plan.generatedAt}
          />
          <DeckDayBar
            items={deckTasks(plan.items)}
            routines={routines}
            onRoutineComplete={handleRoutineComplete}
          />
          <div className="border-b border-border/50 px-4 py-2">
            <DeckAddBar
              candidates={tasks ?? []}
              excludeIds={deckTaskIds}
              onTaskCreated={handleQuickAdd}
              onAddExisting={handlePullExisting}
            />
          </div>
        </>
      )}

      <div ref={scrollRef} className="flex-1 overflow-y-auto overflow-x-hidden">
        {/* Deadline band sits above every phase and fetches independently of the
            deck — a real deadline must stay findable even when generation fails
            or hasn't run. Self-hides when nothing has a real deadline. */}
        <DeadlineBand />

        {/* Honest staleness note: the plan on screen isn't today's (generation
            couldn't refresh it). Deadlines above are always current. */}
        {deckIsStale && !generating && (
          <div className="px-4 pt-2">
            <Callout padding="sm" density="compact" tone={"warning"} className="flex items-center gap-2">
              <span className="flex-1 leading-snug">
                Showing {formatLocalDate(activeDeckRecord?.forDate) ?? 'an earlier'} plan because
                today&apos;s couldn&apos;t be built. Your deadlines above are current.
              </span>
              <Button
                onClick={() => generateDeck()}
                variant="ghost"
                size="xs"
                tone="warning"
                className="shrink-0"
              >
                Rebuild
              </Button>
            </Callout>
          </div>
        )}

        {/* What is actually underway must stay visible whether or not a daily
            deck exists yet. With a deck on screen it is the "in progress" chip in
            the Today section, so it renders standalone only without one (intake,
            generating, or generation unavailable). Self-hides when nothing is In
            progress. */}
        {initialLoadDone && !(phase === 'deck' && plan) && (
          <div className="px-4 pt-3">
            <CurrentWorkSection />
          </div>
        )}

        {/* ─── Loading: fetching latest deck ─── */}
        {phase === 'intake' && !initialLoadDone && (
          <div className="px-4 py-3">
            {/* Framing line */}
            <Skeleton className="h-3 w-3/4 mb-3" />
            {/* Deck item skeletons — matches flat layout: pl-6 title, pills, rationale */}
            {[0.6, 0.5, 0.7, 0.55, 0.45].map((w, i) => (
              <div key={i} className="pl-6 py-2 space-y-2">
                <Skeleton className="h-3.5" style={{ width: `${w * 100}%` }} />
                <div className="flex gap-1.5">
                  <Skeleton className="h-4 w-14 rounded-md" />
                  <Skeleton className="h-4 w-8 rounded-md" />
                </div>
                <Skeleton className="h-2.5 w-4/5" />
              </div>
            ))}
          </div>
        )}

        {/* ─── Intake: optional manual steer (or no-deck fallback) ─── */}
        {phase === 'intake' && initialLoadDone && nothingToPlan && <DeckEmpty />}
        {phase === 'intake' && initialLoadDone && !nothingToPlan && !generating && (
          <CheckInIntake
            onSubmit={handleIntakeSubmit}
            onSkip={handleIntakeSkip}
            collapsed={false}
            onExpand={() => {}}
          />
        )}

        {/* ─── Generating state ─── */}
        {generating && (
          <div className="flex flex-col items-center justify-center h-full gap-3 text-muted-foreground">
            <div className="w-5 h-5 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
            <p className="text-[11px]">Building your deck...</p>
          </div>
        )}

        {/* ─── The deck ─── */}
        {phase === 'deck' && plan && (
          <>
            {/* A priority interrupt is rare and must be seen, so only then does
                it take space above the section. The change log is quiet meta in
                the Today header, not a banner. */}
            {!interruptDismissed && interruptChanges.length > 0 && (
              <div className="px-4 pt-3">
                <DeckInterruptBanner
                  interrupts={interruptChanges}
                  onRestore={handleRestore}
                  onDismiss={() => setInterruptDismissed(true)}
                />
              </div>
            )}
            <DeckToday
              items={filteredItems}
              framing={plan.framing}
              changes={plan.changes ?? []}
              versions={versions}
              currentDeckId={plan.deckId}
              onRevert={handleRevert}
              completedItems={completedItems}
              onComplete={handleComplete}
              onStart={handleStart}
              onNotToday={handleNotToday}
              onFocus={handleFocus}
              onReorder={handleReorder}
              onSubtaskComplete={handleSubtaskComplete}
              onSubtaskDefer={handleSubtaskDefer}
              onSubtaskFocus={handleSubtaskFocus}
              filters={{ areaId: areaFilter, workMode, dueToday: filterDueToday }}
            />
          </>
        )}
      </div>

      {/* Bottom section — pinned */}
      {phase === 'deck' && plan && (
        taskBrowserOpen ? (
          <DeckTaskBrowser
            deckTaskIds={deckTaskIds}
            onAddToDeck={handleAddFromBrowser}
            onRemoveFromDeck={handleRemoveFromBrowser}
            onClose={() => setTaskBrowserOpen(false)}
          />
        ) : (
          <DeckMoreOptions
            alternatives={filteredAlternatives}
            bumped={bumpedItems}
            onRestore={handleRestore}
            radarItems={plan.radarItems}
            onPromote={handlePromote}
            onViewAllTasks={handleViewAllTasks}
            collapsed={moreOptionsCollapsed}
            onToggleCollapse={() => setMoreOptionsCollapsed(c => !c)}
          />
        )
      )}
    </div>
  );
}

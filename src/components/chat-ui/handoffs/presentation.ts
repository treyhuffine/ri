import type { Attachment, WorkResultAiReviewRecord, WorkResultLink, WorkResultRecord, WorkResultDecisionRecord } from '@/db/types';
import type { ChatEventRecord } from '@/lib/api/dto/records';
import { findProvider } from '@/lib/harness/options';

/** Only HTTP links belong in result content. Preview references resolve separately. */
export function resultLinkUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export function resultEventId(event: Pick<ChatEventRecord, 'source' | 'raw' | 'content'>): string | null {
  if (event.source !== 'work_result') return null;
  const raw = event.raw && typeof event.raw === 'object' && !Array.isArray(event.raw)
    ? event.raw as Record<string, unknown>
    : null;
  const id = raw?.resultId ?? raw?.result_id;
  return typeof id === 'string' && id ? id : null;
}

/** Why a review failed, where a person can tell what to do about it. A failure marks its chat unread, so the card says why. */
const FAILED_REVIEW: Record<string, string> = {
  missing_report: 'The review ended without a report',
  interrupted: 'The review stopped when Ri restarted',
  budget_exceeded: "The review didn't start because the budget is used up",
  target_changed: "The review didn't run because the code changed after this handoff",
};

export function resultReviewLabel(review: WorkResultAiReviewRecord, result: WorkResultRecord, hasSuccessor: boolean): string {
  if (review.status === 'queued') return 'Another agent will review it';
  if (review.status === 'running') return 'Another agent is reviewing it';
  if (review.status === 'failed') return FAILED_REVIEW[review.statusReason ?? ''] ?? 'The review failed';
  if (review.status === 'cancelled') {
    if (review.statusReason === 'reused_existing_review') return 'An earlier review was reused';
    return review.statusReason === 'chat_archived' ? 'The review stopped when this chat was archived' : 'The review was cancelled';
  }
  if (review.provenance.independence !== 'observed') return 'The agent reports another agent reviewed it';
  if (hasSuccessor || review.scope.observed?.drift) return 'Another agent reviewed an earlier version';
  if (result.codeRevision && (!result.codeRevision.commitSha || (result.codeRevision.workingTreeState !== 'clean' && !result.codeRevision.checkpointRef))) {
    return 'Another agent reviewed it, but the exact code it saw is uncertain';
  }
  if (!review.scope.observed) return 'Another agent reviewed it, but what it looked at is unknown';
  return 'Another agent reviewed it';
}

/**
 * Who reviewed it: the harness, model and effort, so a person can judge the
 * review. What it was seen running wins over what was asked for. Null when
 * the harness isn't known, as for reviews an agent only reports.
 */
export function reviewerName(review: Pick<WorkResultAiReviewRecord, 'selection' | 'provenance'>): string | null {
  const harness = findProvider(review.provenance.observedHarness ?? review.selection?.harness)?.name;
  if (!harness) return null;
  const effort = review.provenance.observedEffort ?? review.selection?.effort;
  return [harness, review.provenance.observedModel ?? review.selection?.model, effort && `${effort} effort`].filter(Boolean).join(' · ');
}

export function dispositionLabel(review: WorkResultDecisionRecord, author?: string): string {
  const action = review.disposition === 'accepted' ? 'Accepted' : review.disposition === 'changes_requested' ? 'Changes requested' : 'Dismissed';
  const actor = review.actorSource === 'human' ? (review.actorUserId === 'local' ? 'you' : review.actorUserId) : review.actorSource === 'ai' ? 'agent' : 'system';
  return `${action} by ${author ?? actor}`;
}

export function reviewReportExcerpt(body: string): string {
  const paragraphs = body.split(/\n\s*\n/).filter((part) => part.trim() && !part.trim().startsWith('#'));
  const paragraph = paragraphs.find((part) => /^\s*(?:\*\*)?(?:Verdict|Result|Outcome|Summary)\b/i.test(part))
    ?? paragraphs.find((part) => !/^\s*Target:/i.test(part)) ?? '';
  return paragraph.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 220);
}

export function orderedNewest<T extends { createdAt: string; id: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

/** Ordinary transcript rows stay append-only. Feature delivery envelopes can advance. */
export function refreshResultOperationEvent<T extends Pick<ChatEventRecord, 'id' | 'raw'>>(rows: T[], event: T): T[] {
  const raw = event.raw as { resultOperation?: unknown } | null;
  if (!raw?.resultOperation) return rows;
  const index = rows.findIndex((row) => row.id === event.id);
  if (index < 0 || JSON.stringify(rows[index].raw) === JSON.stringify(event.raw)) return rows;
  return rows.map((row, position) => position === index ? event : row);
}

/** A link that opens only on the computer running the app: localhost, a loopback address, or a *.localhost name. */
export function isLocalAddress(value: string): boolean {
  try {
    const host = new URL(value).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0' || host === '::1' || /^127\./.test(host);
  } catch {
    return false;
  }
}

/** Pictures and PDFs show as a row of thumbnails, anything else as a download chip. */
export function splitHandoffFiles(files: readonly Attachment[]): { pictures: Attachment[]; others: Attachment[] } {
  const shown = (file: Attachment) => file.mimeType.startsWith('image/') || file.mimeType === 'application/pdf';
  return { pictures: files.filter(shown), others: files.filter((file) => !shown(file)) };
}

/** What a "Didn't work" on a step puts in the composer, for the person to finish. */
export function stepFeedbackText(index: number, step: string): string {
  return `Step ${index + 1} didn't work ("${step}"). What I saw: `;
}

/** What a "Change this" on one of the agent's calls puts in the composer, for the person to finish. */
export function callFeedbackText(call: string): string {
  return `About "${call}": `;
}

/**
 * The links that open the work here. A local address opens only on the
 * computer running it, so elsewhere it's left out, and `localOnly` says there
 * was one so the card can say where it opens.
 */
export function handoffOpenLinks(links: readonly WorkResultLink[], onHost: boolean): { open: WorkResultLink[]; localOnly: boolean } {
  const local = (link: WorkResultLink) => link.kind === 'url' && isLocalAddress(link.url);
  const open = onHost ? [...links] : links.filter((link) => !local(link));
  return { open, localOnly: !onHost && links.some(local) };
}

export function sameUrl(a: string, b: string): boolean {
  const normal = (value: string) => value.trim().replace(/\/+$/, '').toLowerCase();
  return normal(a) === normal(b);
}

export function prNumberFromUrl(url: string): string | null {
  return /\/pull\/(\d+)/.exec(url)?.[1] ?? null;
}

/** The viewer selects the origin. A saved handoff may select only the page. */
export function previewPageUrl(base: string | null, path?: string): string | null {
  if (!base || !path) return base;
  try {
    const url = new URL(path, base);
    return path.startsWith('/') && url.origin === new URL(base).origin && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

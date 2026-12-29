'use client';

import { useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ArrowRight, Check, ChevronDown, ChevronUp, Download, ExternalLink, GitPullRequest, Globe, HelpCircle, Loader2, Monitor, ScanSearch, Signpost, Square, User } from 'lucide-react';
import { useOptionalHomeContext } from '@/components/home/home-context';
import { HomeLink } from '@/components/home/home-link';
import { Button } from '@/components/system/button';
import { ChoiceRow } from '@/components/system/choice-row';
import { StatusBadge } from '@/components/system/status-badge';
import { Tip } from '@/components/ui/tip';
import { MessageFileChip } from '@/components/chat-ui/artifacts/message-file-chip';
import { MessageFileStrip } from '@/components/chat-ui/artifacts/message-file-strip';
import { PREVIEW_HOST_ATTRIBUTE } from '@/components/chat-ui/artifacts/artifact-preview-store';
import { composerTarget, composerWithin } from '@/components/chat/editor/composer-focus';
import { changeAttributes, changeUrl } from '@/lib/client/pull-navigation';
import { useSendMessage } from '@/hooks/use-execution';
import { useSessionPr } from '@/hooks/use-execution-actions';
import { useCancelResultReview, useRequestResultReview } from '@/hooks/use-results';
import { attachmentUrl } from '@/lib/attachments/view';
import { currentSpaceId } from '@/lib/spaces/document';
import { useSessionCookieReady } from '@/hooks/use-session-cookie-ready';
import { HTML_PREVIEW_SANDBOX } from '@/lib/sessions/html-preview-document';
import { useDocumentTheme } from '@/lib/client/theme';
import { clientIsHost } from '@/lib/api/fs';
import { isLocalAddress } from '@/lib/local-apps/local-address';
import type { AiReviewDetail } from '@/lib/api/results';
import type { Attachment, WorkResultLink, WorkResultRecord, WorkResultWalkthrough } from '@/db/types';
import { callFeedbackText, handoffOpenLinks, handoffReviewLabel, prNumberFromUrl, resultLinkUrl, resultReviewLabel, reviewReportExcerpt, sameUrl, splitHandoffFiles, stepFeedbackText } from './presentation';
import { clearResultRequestKey, resultRequestKey } from './request-key';
import { ResultPreview } from './result-artifacts';
import { ReviewerAttention } from './result-ai-review';

/** Whether this page runs on the computer the work runs on, where a local address opens. Read after mount. */
function useOnHost(): boolean {
  return useSyncExternalStore(() => () => {}, clientIsHost, () => false);
}

/** PR state for the exact commit this handoff saved, or null when the PR has moved on or there is none. */
/**
 * The chat's PR with its live checks, while it still points at what was
 * handed off: the commit saved for it in `changes`, or else the chat
 * folder's clean commit.
 */
function useBoundPr(result: WorkResultRecord) {
  const changes = result.walkthrough?.changes;
  const query = useSessionPr(result.codeRevision || changes?.length ? result.sourceChatSessionId : null);
  const pr = query.data?.pr;
  if (!pr?.url || !pr.headSha) return null;
  const head = pr.headSha.toLowerCase();
  const saved = changes?.find(change => change.number && sameUrl(changeUrl(change), pr.url));
  const revision = result.codeRevision;
  const bound = saved ? saved.headSha.toLowerCase() === head
    : !!revision?.commitSha && revision.workingTreeState === 'clean' && revision.commitSha.toLowerCase() === head;
  if (!bound) return null;
  const checks = pr.checks;
  const state: keyof typeof CHECK_WORDS | null = !checks ? null : checks.state === 'passing' ? 'passing' : checks.state === 'failing' ? 'failing' : 'pending';
  return { url: pr.url, state, checks };
}

const CHECK_WORDS = { passing: 'checks passed', failing: 'checks failing', pending: 'checks running' } as const;

/**
 * Where to open the work, then what it refers to. The chat's PR shows with its
 * live checks, and is added when the agent didn't link it, since Ri already
 * knows it.
 */
function HandoffLinks({ result }: { result: WorkResultRecord }) {
  const onHost = useOnHost();
  const pr = useBoundPr(result);
  const team = useOptionalHomeContext()?.home.kind === 'team';
  const { open, localOnly } = handoffOpenLinks(result.walkthrough?.tryIt ?? [], onHost, !team);
  const targets = (result.walkthrough?.changes ?? []).map(change => ({
    kind: 'url' as const, label: change.number ? change.repo + ' #' + change.number : 'Local · ' + change.branch,
    url: changeUrl(change), change,
  }));
  const references = [...targets, ...result.links.filter(link =>
    link.kind !== 'url' || !targets.some(t => sameUrl(t.url, link.url)))];
  if (pr && !references.some((link) => link.kind === 'url' && sameUrl(link.url, pr.url))) {
    const number = prNumberFromUrl(pr.url);
    references.unshift({ kind: 'url', label: number ? `PR #${number}` : 'Pull request', url: pr.url });
  }
  return (
    <>
      {open.map((link, index) => <HandoffLink key={`o${index}`} resultId={result.id} link={link} open />)}
      {localOnly && !open.length && <span className="text-xs text-muted-foreground">Opens on the computer running it</span>}
      {references.map((link, index) => {
        const state = pr && link.kind === 'url' && sameUrl(link.url, pr.url) ? pr.state : null;
        return <HandoffLink key={`r${index}`} resultId={result.id} link={link} checks={state} />;
      })}
    </>
  );
}

function HandoffLink({ resultId, link, open, checks }: { resultId: string; link: WorkResultLink; open?: boolean; checks?: keyof typeof CHECK_WORDS | null }) {
  if (link.kind === 'preview') return <ResultPreview resultId={resultId} targetId={link.previewTargetId} path={link.path} label={link.label} />;
  const url = resultLinkUrl(link.url);
  if ('change' in link) {
    const change = link.change as NonNullable<WorkResultWalkthrough['changes']>[number];
    return <Button asChild data-handoff="action" size="sm">
      <a data-chat-links="" href={link.url} {...changeAttributes(change)} target="_blank" rel="noopener noreferrer">
        {change.number && <GitPullRequest />}
        <span className="min-w-0 truncate">{link.label}</span>
        <code>{change.headSha.slice(0, 8)}</code>
        {checks && <span data-handoff="checks" data-state={checks}>· {CHECK_WORDS[checks]}</span>}
      </a>
    </Button>;
  }
  if (!url) return <span className="text-xs text-muted-foreground">{link.label}: unavailable link</span>;
  const local = isLocalAddress(url);
  const icon = open ? (local ? <Monitor /> : <Globe />) : checks !== undefined && /\/pull\/\d+/.test(url) ? <GitPullRequest /> : null;
  return (
    <Button asChild size="sm">
      <a href={url} target="_blank" rel="noopener noreferrer">
        {icon}
        <span className="min-w-0 wrap-anywhere">{link.label}</span>
        {checks && <span data-handoff="checks" data-state={checks}>· {CHECK_WORDS[checks]}</span>}
        {!open && <ExternalLink data-handoff="external" />}
      </a>
    </Button>
  );
}

function SavedHtml({ resultId, file }: { resultId: string; file: Attachment }) {
  const theme = useDocumentTheme();
  const ready = useSessionCookieReady();
  const [open, setOpen] = useState(false);
  const url = attachmentUrl(file.fileName);
  return (
    <div className={open ? 'w-full min-w-0' : 'max-w-full'}>
      <div className="inline-flex max-w-full items-center gap-1">
        <Button size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Globe /><span className="min-w-0 wrap-anywhere">{open ? 'Close' : 'Open'} {file.originalName}</span>
        </Button>
        <Tip label="Download HTML">
          <Button asChild variant="ghost" size="xs">
            <a aria-label={'Download ' + file.originalName} href={url + '?download=1&name=' + encodeURIComponent(file.originalName)} download={file.originalName}><Download /></a>
          </Button>
        </Tip>
      </div>
      {open && ready && <iframe title={file.originalName} sandbox={HTML_PREVIEW_SANDBOX} referrerPolicy="no-referrer"
        src={url + '?handoff=' + encodeURIComponent(resultId) + '&theme=' + theme} className="mt-2 h-[65dvh] w-full rounded-lg border" />}
    </div>
  );
}

/** Pictures and PDFs open in the viewer. Standalone HTML opens from the saved copy. */
export function HandoffFiles({ result }: { result: WorkResultRecord }) {
  // The team relay intentionally disables scripts in forwarded attachments.
  const localStore = !currentSpaceId();
  const { pictures, others } = splitHandoffFiles(result.attachments ?? []);
  if (!pictures.length && !others.length) return null;
  return (
    <div className="space-y-2">
      {pictures.length > 0 && <MessageFileStrip files={pictures}>{null}</MessageFileStrip>}
      {others.length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label="Files">
          {others.map((file) => localStore && file.mimeType === 'text/plain' && /\.html?$/i.test(file.fileName)
            ? <SavedHtml key={file.fileName} resultId={result.id} file={file} />
            : <MessageFileChip key={file.fileName} variant="block" attachment={file} />)}
        </div>
      )}
    </div>
  );
}

/** Add text to the composer of the chat `el` sits in (the one ⌘I goes to otherwise), focused for the person to finish. */
function insertIntoChatComposer(el: Element | null, text: string) {
  const host = el?.closest(`[${PREVIEW_HOST_ATTRIBUTE}]`);
  const composer = (host ? composerWithin(host) : null) ?? composerTarget();
  composer?.insert(text);
}

function Section({ label, icon, children }: { label: string; icon: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={label} className="border-t py-3.5" data-handoff="section">
      <h3 className="mb-2.5 flex items-center gap-1.5 text-[13px] font-semibold leading-snug text-foreground [&_svg]:size-3.5 [&_svg]:text-muted-foreground">
        {icon}{label}
      </h3>
      {children}
    </section>
  );
}

/** The choices the agent made without asking. Each can start a reply about it. */
export function HandoffCalls({ calls, canReply }: { calls: NonNullable<WorkResultWalkthrough['calls']>; canReply: boolean }) {
  const list = useRef<HTMLUListElement>(null);
  if (!calls.length) return null;
  return (
    <Section label="What the agent chose" icon={<Signpost />}>
      <ul ref={list} className="space-y-3">
        {calls.map((call, index) => (
          <li key={index} className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
            <div className="min-w-0 flex-1 basis-40 wrap-anywhere">
              <p className="text-[13px] leading-snug text-foreground">{call.call}</p>
              {call.why && <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{call.why}</p>}
            </div>
            {canReply && (
              <Tip label="Starts a reply about this choice">
                <Button size="xs" onClick={() => insertIntoChatComposer(list.current, callFeedbackText(call.call))}>Change this</Button>
              </Tip>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** The checks only the person can make, numbered, each with what they should see. */
export function HandoffSteps({ steps, canReply }: { steps: NonNullable<WorkResultWalkthrough['steps']>; canReply: boolean }) {
  const list = useRef<HTMLOListElement>(null);
  if (!steps.length) return null;
  return (
    <Section label="For you to check" icon={<User />}>
      <ol ref={list} className="space-y-3">
        {steps.map((step, index) => (
          <li key={index} className="flex flex-wrap items-start gap-x-2.5 gap-y-1.5">
            {steps.length > 1 && <span data-handoff="step-number" aria-hidden>{index + 1}</span>}
            <div className="min-w-0 flex-1 basis-40 wrap-anywhere">
              <p className="text-[13px] leading-snug text-foreground">{step.step}</p>
              {step.expect && <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{step.expect}</p>}
            </div>
            {canReply && (
              <Tip label="Starts a reply saying what you saw instead">
                <Button size="xs" onClick={() => insertIntoChatComposer(list.current, stepFeedbackText(index, step.step))}>Didn&apos;t work</Button>
              </Tip>
            )}
          </li>
        ))}
      </ol>
    </Section>
  );
}

/** Open the supporting details without leaving the chat. */
export function HandoffOverview({ result, children }: { result: WorkResultRecord; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const count = result.walkthrough?.checked?.length ?? 0;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2" data-handoff="links">
        <HandoffLinks result={result} />
        <Button size="sm" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          {count > 0 ? (
            <>
              <Check className="@max-[470px]:hidden" />
              <span className="@max-[470px]:hidden">{`Agent checks (${count})`}</span>
              <span className="@[470px]:hidden">{count === 1 ? '1 check' : `${count} checks`}</span>
            </>
          ) : 'Details'}
          {open ? <ChevronUp /> : <ChevronDown />}
        </Button>
      </div>
      {open && <div className="space-y-4 border-l pl-4" data-handoff="details">{children}</div>}
    </>
  );
}

/** What the agent verified and couldn't, as plain lists: nothing here reads as a to-do. */
export function HandoffAgentChecks({ result }: { result: WorkResultRecord }) {
  const checked = result.walkthrough?.checked ?? [];
  const notChecked = result.walkthrough?.notChecked ?? [];
  if (!checked.length && !notChecked.length) return null;
  return (
    <>
      {checked.length > 0 && (
        <DetailBlock label="What the agent checked">
          <ul className="space-y-1">{checked.map((line, index) => <li key={index} className="flex items-start gap-2"><Check size={13} className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" /><span>{line}</span></li>)}</ul>
        </DetailBlock>
      )}
      {notChecked.length > 0 && (
        <DetailBlock label="What it couldn't test">
          <ul className="list-disc space-y-1 pl-4">{notChecked.map((line, index) => <li key={index}>{line}</li>)}</ul>
        </DetailBlock>
      )}
    </>
  );
}

export function DetailBlock({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="text-[13px] leading-snug text-muted-foreground">
      <p className="mb-1.5 text-xs font-semibold text-foreground">{label}</p>
      {children}
    </div>
  );
}

type ReviewProps = { result: WorkResultRecord; reviews: AiReviewDetail[] };

function reviewActive(reviews: AiReviewDetail[]) {
  const newest = reviews[0];
  return !!newest && (newest.status === 'queued' || newest.status === 'running');
}

/** Ask another agent to look at the work. Hidden while one is already looking. */
export function HandoffReviewButton({ result, reviews }: ReviewProps) {
  const request = useRequestResultReview(result.id);
  const rerun = reviews.some((review) => !!review.report);
  if (reviewActive(reviews)) return null;
  const start = async () => {
    const intent = { resultId: result.id, rerun };
    try {
      await request.mutateAsync({ requestId: resultRequestKey('ai-review', intent), rerun });
      clearResultRequestKey('ai-review', intent);
    } catch { /* The hook shows the error and keeps the retry identity. */ }
  };
  return (
    <Tip label="A separate agent that didn't do this work reads it against your request, read-only, and reports what it finds">
      <Button size="sm" disabled={request.isPending} onClick={() => void start()}>
        {request.isPending ? <Loader2 className="animate-spin" /> : <ScanSearch />}
        {rerun ? 'Review it again' : handoffReviewLabel(result)}
      </Button>
    </Tip>
  );
}

/** How the newest review by another agent is going, or what it found. */
export function HandoffReviewStatus({ result, reviews, canAsk }: ReviewProps & { canAsk: boolean }) {
  const cancel = useCancelResultReview(result.id);
  const row = useRef<HTMLDivElement>(null);
  const latest = reviews[0];
  if (!latest) return null;
  const active = reviewActive(reviews);
  const excerpt = latest.report ? reviewReportExcerpt(latest.report.body) : '';
  return (
    <div ref={row} data-handoff="section" className="flex flex-wrap items-center gap-2 border-t py-3 text-[13px] text-muted-foreground">
      <span className="flex min-w-0 max-w-full items-start gap-1.5">
        {active ? <Loader2 size={14} className="shrink-0 animate-spin" /> : latest.report ? <Check size={14} className="shrink-0 text-emerald-600 dark:text-emerald-400" /> : null}
        <span className="min-w-0 wrap-anywhere">{resultReviewLabel(latest, result, false)}{excerpt ? `: ${excerpt}` : ''}</span>
      </span>
      {latest.report && <Button asChild size="xs"><HomeLink href={`/results/${latest.report.id}`}>Open its review</HomeLink></Button>}
      {latest.report && canAsk && <Button size="xs" onClick={() => insertIntoChatComposer(row.current, 'Address the findings in the review of your handoff. ')}>Ask to address it</Button>}
      {active && <Button size="xs" disabled={cancel.isPending} onClick={() => cancel.mutate(latest.id)}><Square size={10} />Cancel</Button>}
      {active && latest.reviewerSessionId && <div className="basis-full"><ReviewerAttention sessionId={latest.reviewerSessionId} /></div>}
    </div>
  );
}

/** The agent's next step as the card's main button. Pressing it sends the agent's prepared reply as the person's. */
export function HandoffNextStep({ sessionId, nextStep }: { sessionId: string; nextStep: NonNullable<WorkResultWalkthrough['nextStep']> }) {
  const send = useSendMessage(sessionId);
  return (
    <Tip label={`Sends "${nextStep.message}"`}>
      <Button onClick={() => send.mutate(nextStep.message)} disabled={send.isPending} variant="primary" size="sm" className="ml-auto">
        {send.isPending ? <Loader2 className="animate-spin" /> : <ArrowRight />}<span className="min-w-0 wrap-anywhere">{nextStep.label}</span>
      </Button>
    </Tip>
  );
}

/** A choice for the person: the question, then each option as a row that sends its reply, the agent's pick marked. */
export function HandoffDecision({ sessionId, decision, actionable }: { sessionId: string | null; decision: NonNullable<WorkResultWalkthrough['decision']>; actionable: boolean }) {
  const send = useSendMessage(sessionId ?? '');
  const [sent, setSent] = useState<string | null>(null);
  const live = actionable && !!sessionId;
  return (
    <section aria-label="Your decision" className="border-t pb-3 wrap-anywhere" data-handoff="section">
      <h3 data-handoff="decision-heading" className="mb-3 flex items-center gap-2 border-b border-foreground/15 bg-foreground/5 py-2 text-xs font-semibold text-foreground">
        <HelpCircle size={12} className="text-foreground/80" />Your decision
      </h3>
      <p className="text-[13px] font-semibold leading-snug text-foreground">{decision.question}</p>
      <div className="mt-2.5 flex flex-col gap-1.5">
        {decision.options.map((option) => (
          <ChoiceRow key={option.label} data-handoff="option" surface="subtle"
            disabled={!live || send.isPending}
            aria-pressed={sent === option.label}
            onClick={() => { setSent(option.label); send.mutate(option.message); }}
            title={<span className="flex flex-wrap items-center gap-x-2 gap-y-1">{option.label}{option.recommended && <StatusBadge tone="success">Recommended</StatusBadge>}</span>}
            description={option.detail}
            trailing={live ? (send.isPending && sent === option.label ? <Loader2 className="size-4 shrink-0 animate-spin" /> : <ArrowRight className="size-4 shrink-0" data-handoff="option-arrow" />) : null} />
        ))}
      </div>
      {live && <p className="mt-2.5 text-xs text-muted-foreground">Choose an option to send your reply, or type below.</p>}
    </section>
  );
}

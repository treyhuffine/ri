'use client';
import { Card } from '@/components/system/card';
import { Callout } from '@/components/system/callout';
import { useSavedWorkAuthor } from '@/components/chat-ui/member-attribution';
import { HomeLink as Link } from '@/components/home/home-link';
import { ResultLink } from '@/components/results/result-link';
import { useOptionalWorkNavigation } from '@/contexts/work-context';
import { closeResultsModal } from '@/lib/client/results-modal';
import { History, Loader2 } from 'lucide-react';
import { MessageFileChip } from '@/components/chat-ui/artifacts/message-file-chip';
import type { WorkResultRecord, WorkResultDecisionRecord } from '@/db/types';
import { Button } from '@/components/system/button';
import { useResult, useResultCapabilities, useRetryResultFeedback } from '@/hooks/use-results';
import { apiErrorText } from '@/lib/api/client';
import type { WorkResultDetailResponse } from '@/lib/api/results';
import { handoffSummaryInMessage, type HandoffPlacement } from '@/components/chat-ui/activity/transcript-grouping';
import { dispositionLabel, orderedNewest } from './presentation';
import { ResultAiReview } from './result-ai-review';
import { ResultBody } from './result-body';
import { useSessionStream } from '@/hooks/use-session-stream';
import { ResultGithubChecks } from './result-github-checks';
import { DetailBlock, HandoffAgentChecks, HandoffCalls, HandoffDecision, HandoffFiles, HandoffNextStep, HandoffOverview, HandoffReviewButton, HandoffReviewStatus, HandoffSteps } from './handoff-card';

/**
 * A saved handoff. In a chat (`placement` set) it is the turn's answer: it
 * sits under the final message, so it renders nothing until it can render
 * whole (no loading box that grows), leaves the summary to that message, and
 * folds to a line once a later handoff replaces it. `exact` is the handoff on
 * its own: in Results, or at its own address.
 */
export function ResultRenderer({ resultId, exact = false, placement, sessionId }: { resultId: string; exact?: boolean; placement?: HandoffPlacement; sessionId?: string }) {
  const query = useResult(resultId);
  if (query.isLoading) return exact ? <div className="flex items-center gap-2 p-4 text-xs text-muted-foreground"><Loader2 size={13} className="animate-spin" />Loading handoff...</div> : null;
  if (query.error || !query.data) return <div className="space-y-2 rounded-lg border p-4 text-xs"><p role="alert">{query.error ? apiErrorText(query.error) : 'This handoff is unavailable.'}</p><Button
    onClick={() => void query.refetch()}
    variant="secondary"
    size="xs"
  >Retry loading</Button><ResultLink resultId={resultId} className="ml-2 text-primary hover:underline">Open the handoff</ResultLink></div>;
  return <SavedResult key={query.data.result.id} detail={query.data} exact={exact} placement={placement} sessionId={sessionId} />;
}

function SavedResult({ detail, exact, placement, sessionId }: { detail: WorkResultDetailResponse; exact: boolean; placement?: HandoffPlacement; sessionId?: string }) {
  const { result } = detail;
  useSessionStream(exact ? result.sourceChatSessionId : null);
  const { data: capabilities } = useResultCapabilities();
  const aiEnabled = capabilities?.handoffsEnabled === true && capabilities?.aiReviewEnabled === true;
  const inChat = !!placement;
  const aiReviews = orderedNewest(detail.aiReviews);
  const reportTargetId = detail.reviewTargetId;
  const primary = !reportTargetId;
  const walkthrough = result.walkthrough ?? {};
  const chatId = sessionId ?? result.sourceChatSessionId;
  const actionable = inChat && !!placement?.actionable && !!chatId;

  if (inChat && (placement?.replaced || detail.successorId)) {
    // A review still reading the earlier handoff keeps this chat Working, or
    // waiting on you when it asks something, so it stays in sight.
    const reviewing = aiReviews[0]?.status === 'queued' || aiReviews[0]?.status === 'running';
    return <div><ReplacedHandoff result={result} />{reviewing && <HandoffReviewStatus result={result} reviews={aiReviews} canAsk={false} />}</div>;
  }

  // In a chat, the final message is the answer. The card drops its own headline and summary only when that
  // message already says at least as much, so a message that points at the handoff never hides what matters.
  const summarized = inChat && !!placement && handoffSummaryInMessage(placement, result.body);
  const decision = primary ? walkthrough.decision : undefined;
  const nextStep = primary && actionable && !decision ? walkthrough.nextStep : undefined;
  const reviewButton = primary && aiEnabled ? <HandoffReviewButton result={result} reviews={aiReviews} /> : null;
  // Its own page lists every review in full, so the card there keeps only the button.
  const reviewStatus = primary && !exact ? <HandoffReviewStatus result={result} reviews={aiReviews} canAsk={actionable} /> : null;

  return (
    <Card as="article" padding="none" surface={exact ? 'plain' : 'raised'} className="@container wrap-anywhere" aria-label={reportTargetId ? 'AI review' : 'Handoff'} data-handoff="card">
      <div className={exact ? 'space-y-3.5 pb-3.5' : 'space-y-3.5 px-4 py-3.5'}>
        {(!summarized || reportTargetId) && (
          <div className="min-w-0">
            {(reportTargetId || !result.title) && <p className="text-[11px] font-medium text-muted-foreground">{reportTargetId ? 'Review by another agent' : 'Handoff'}</p>}
            {result.title && <h2 className={exact ? 'text-base font-semibold leading-snug' : 'text-sm font-semibold leading-snug'}>{result.title}</h2>}
          </div>
        )}
        {reportTargetId && <ResultLink resultId={reportTargetId} className="block text-xs text-primary hover:underline">View the reviewed handoff</ResultLink>}
        {exact && detail.successorId && <Callout as={ResultLink} padding="md" density="row" tone="warning" resultId={detail.successorId} className="block">Newer result available. Open the newer handoff.</Callout>}
        {!summarized && <ResultBody result={result} />}
        <HandoffOverview result={result}>
          {primary && <HandoffAgentChecks result={result} />}
          {summarized && <DetailBlock label="Summary"><ResultBody result={result} /></DetailBlock>}
          {walkthrough.details?.trim() && <DetailBlock label="Technical details"><ResultBody result={{ body: walkthrough.details, attachments: result.attachments }} /></DetailBlock>}
          {exact && <Provenance result={result} />}
          {inChat && <ResultLink resultId={result.id} className="block text-xs text-primary hover:underline">Open this handoff on its own</ResultLink>}
        </HandoffOverview>
        <HandoffFiles result={result} />
        {result.attention && <Callout padding="md" tone="warning"><p className="mb-1 text-xs font-medium">Needs your attention</p><ResultBody result={{ body: result.attention, attachments: result.attachments }} /></Callout>}
        {exact && primary && <ResultGithubChecks result={result} />}
        {exact && primary && aiReviews.map((item) => <ResultAiReview key={item.id} review={item} result={result} hasSuccessor={!!detail.successorId} canFeedback={false} onFeedback={() => {}} />)}
        {exact && detail.reviews.length > 0 && <EarlierDecisions detail={detail} />}
      </div>
      {walkthrough.calls && <HandoffCalls calls={walkthrough.calls} canReply={actionable} />}
      {walkthrough.steps && <HandoffSteps steps={walkthrough.steps} canReply={actionable} />}
      {decision && <HandoffDecision sessionId={chatId} decision={decision} actionable={actionable} />}
      {reviewStatus}
      {(reviewButton || nextStep) && (
        <footer data-handoff="actions" className="ri-card-band flex flex-wrap items-center gap-2 bg-muted/20 empty:hidden">
          {reviewButton}
          {nextStep && <HandoffNextStep sessionId={chatId!} nextStep={nextStep} />}
        </footer>
      )}
    </Card>
  );
}

/** A handoff a later one replaced: one line in the chat, its page a click away. */
function ReplacedHandoff({ result }: { result: WorkResultRecord }) {
  return (
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <History size={12} className="shrink-0" />
      <span className="min-w-0 truncate">Earlier handoff: <ResultLink resultId={result.id} className="hover:text-foreground hover:underline">{result.title ?? 'Open it'}</ResultLink>. A newer one replaced it.</span>
    </p>
  );
}

function Provenance({ result }: { result: WorkResultRecord }) {
  const author = useSavedWorkAuthor();
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-muted-foreground">
      <dt>Saved</dt><dd>{new Date(result.createdAt).toLocaleString()} by {author(result)}</dd>
      <dt>Chat</dt><dd>{result.sourceChatSessionId ? <SourceChatLink chatId={result.sourceChatSessionId} /> : 'Unavailable or removed'}</dd>
      <dt>Commit</dt><dd className="break-all">{result.codeRevision?.commitSha ?? 'Unknown'}{result.codeRevision ? ` (${result.codeRevision.workingTreeState})` : ''}</dd>
      {result.supersedesId && <><dt>Replaces</dt><dd><ResultLink resultId={result.supersedesId} className="text-primary hover:underline">The earlier handoff</ResultLink></dd></>}
    </dl>
  );
}

/** The chat a handoff came from. In the app it opens there, leaving the Results window if that's where this is. */
function SourceChatLink({ chatId }: { chatId: string }) {
  const navigation = useOptionalWorkNavigation();
  return (
    <Link
      href={`/?session=${encodeURIComponent(chatId)}`}
      className="text-primary hover:underline"
      onClick={(event) => {
        if (!navigation || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        closeResultsModal();
        navigation.openExecution(chatId);
      }}
    >
      Open the chat
    </Link>
  );
}

/** Decisions recorded before handoffs moved into the chat stay readable, with any feedback still in delivery. */
function EarlierDecisions({ detail }: { detail: WorkResultDetailResponse }) {
  const author = useSavedWorkAuthor();
  const reviews = orderedNewest(detail.reviews);
  return (
    <div className="space-y-2 border-t pt-3 text-xs">
      {reviews.map((review) => (
        <div key={review.id} className="space-y-1">
          <p className="font-medium">{dispositionLabel(review, author(review))}</p>
          <DecisionNote review={review} />
          {review.disposition === 'changes_requested' && <FeedbackDelivery resultId={detail.result.id} reviewId={review.id} />}
        </div>
      ))}
    </div>
  );
}

function DecisionNote({ review }: { review: WorkResultDecisionRecord }) {
  const galleryFiles = (review.attachments ?? []).filter((attachment) => !review.note?.includes(`[[file:${attachment.fileName}]]`));
  return <div className="space-y-2">
    {review.note && <div className="text-muted-foreground"><ResultBody result={{ body: review.note, attachments: review.attachments }} /></div>}
    {!!galleryFiles.length && <div className="flex flex-wrap gap-2" aria-label="Saved feedback files">{galleryFiles.map((attachment) => <MessageFileChip key={attachment.fileName} variant="block" attachment={attachment} />)}</div>}
  </div>;
}

function FeedbackDelivery({ resultId, reviewId }: { resultId: string; reviewId: string }) {
  const { data } = useResult(resultId);
  const retry = useRetryResultFeedback(resultId);
  const delivery = data?.feedbackDelivery?.[reviewId];
  return <div className="space-y-1 text-[11px] text-muted-foreground">
    <p>Feedback saved. {delivery ? `Delivery: ${delivery.status.replaceAll('_', ' ')}${delivery.statusReason ? ` (${delivery.statusReason.replaceAll('_', ' ')})` : ''}` : 'Delivery details are available in the chat.'}</p>
    {delivery && 'errorMessage' in delivery && !!delivery.errorMessage && <p className="whitespace-pre-wrap break-words text-destructive">{delivery.errorMessage}</p>}
    {delivery?.statusReason === 'delivery_uncertain' && <p>Ri cannot confirm whether this feedback reached the chat. Check the chat before sending it again.</p>}
    {delivery?.canRetry && <Button
      disabled={retry.isPending}
      onClick={() => retry.mutate(reviewId)}
      variant="secondary"
      size="xs"
    >{retry.isPending && <Loader2 className="animate-spin" />}Retry delivery</Button>}
  </div>;
}

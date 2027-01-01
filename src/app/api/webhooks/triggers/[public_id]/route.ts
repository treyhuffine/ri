/**
 * POST /api/webhooks/triggers/<publicId>
 *
 * External webhook intake for triggers with `kind='webhook'`. The
 * publicId in the path identifies the trigger; HMAC-SHA256 over the
 * raw body authenticates the request (see `lib/triggers/webhook.ts`
 * for the auth shape). On success, enqueues a run via the same
 * `dispatchRun` path used by the scheduler tick.
 *
 * Headers expected:
 *   - `X-Webhook-Secret: <plaintext>` — the secret shown at create.
 *   - `X-Signature: sha256=<hex>` — HMAC of the raw body with the
 *      secret.
 *   - `Content-Type` — anything; we tolerate non-JSON.
 *
 * Responses:
 *   - 202 `{ runId }` — accepted, dispatch in flight
 *   - 401 — bad/missing signature or secret
 *   - 404 — unknown publicId or trigger disabled
 *   - 413 — body exceeds 256 KiB
 *
 * The endpoint is exempted from the bearer-token middleware in
 * `src/proxy.ts`. It's the trigger's HMAC signature that gates entry.
 */

import { findTriggerByWebhookPublicId } from '@/lib/db/queries';
import { dispatchRun } from '@/lib/runs/dispatch';
import { readLimitedRequestBody, RequestBodyTooLargeError } from '@/lib/webhooks/read-limited-body';
import {
  verifyWebhookRequest,
  WEBHOOK_BODY_MAX_BYTES,
} from '@/lib/triggers/webhook';

interface RouteContext {
  params: Promise<{ public_id: string }>;
}

export async function POST(request: Request, ctx: RouteContext) {
  const { public_id: publicId } = await ctx.params;
  if (!publicId) {
    return Response.json({ error: 'missing public id' }, { status: 404 });
  }

  const trigger = findTriggerByWebhookPublicId(publicId);
  if (!trigger || !trigger.enabled || !trigger.webhookSecretHash) {
    return Response.json({ error: 'not found' }, { status: 404 });
  }

  if (!request.headers.get('x-webhook-secret') || !request.headers.get('x-signature')) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  let rawBuffer: Buffer;
  try {
    rawBuffer = Buffer.from(await readLimitedRequestBody(request, WEBHOOK_BODY_MAX_BYTES));
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return Response.json({ error: 'body too large', maxBytes: WEBHOOK_BODY_MAX_BYTES }, { status: 413 });
    }
    return Response.json({ error: 'could not read request body' }, { status: 400 });
  }

  const auth = verifyWebhookRequest({
    rawBody: rawBuffer,
    signatureHeader: request.headers.get('x-signature'),
    secretHeader: request.headers.get('x-webhook-secret'),
    storedSecretHash: trigger.webhookSecretHash,
  });
  if (!auth.ok) {
    return Response.json(
      { error: 'unauthorized', reason: auth.reason },
      { status: 401 },
    );
  }

  // Tolerant body parsing: prefer JSON when the content sniffs as
  // JSON, else fall through as raw string. Either way the payload
  // lands on `runs.triggerPayload` and gets fenced into the prompt.
  let payload: Record<string, unknown> | string;
  const ctype = request.headers.get('content-type') ?? '';
  if (rawBuffer.byteLength === 0) {
    payload = '';
  } else if (ctype.includes('json')) {
    try {
      payload = JSON.parse(rawBuffer.toString('utf8')) as Record<string, unknown>;
    } catch {
      payload = rawBuffer.toString('utf8');
    }
  } else {
    payload = rawBuffer.toString('utf8');
  }

  try {
    const result = await dispatchRun({
      trigger,
      triggerKind: 'webhook',
      triggerPayload: payload,
      scheduledFor: new Date().toISOString(),
    });
    return Response.json(
      { runId: result.run.id, status: result.run.status },
      { status: 202 },
    );
  } catch (err) {
    console.error('[POST /api/webhooks/triggers/:public_id]', err);
    const message = err instanceof Error ? err.message : 'dispatch failed';
    return Response.json({ error: message }, { status: 500 });
  }
}

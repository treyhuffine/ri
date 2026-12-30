import { apiErrorBody, apiErrorStatus, apiErrorText } from '@/lib/api/client';

/** Stable error code from an API error body, for branching on failure kind. */
export function beamdErrorCode(err: unknown): string | null {
  if (apiErrorStatus(err) !== undefined && apiErrorBody(err) && typeof apiErrorBody(err) === 'object') {
    const body = apiErrorBody(err) as { error?: unknown };
    if (typeof body.error === 'string') return body.error;
  }
  return null;
}

/** What went wrong with a Beamd address, for the person. */
export function beamdErrorMessage(err: unknown): string {
  if (apiErrorStatus(err) !== undefined && apiErrorBody(err) && typeof apiErrorBody(err) === 'object') {
    const body = apiErrorBody(err) as { message?: unknown };
    if (typeof body.message === 'string' && body.message.trim()) return body.message;
  }
  return err instanceof Error ? apiErrorText(err) : 'Beamd could not create a remote URL.';
}

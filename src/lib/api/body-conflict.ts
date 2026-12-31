import { apiErrorCode, apiErrorDetails, apiErrorStatus } from '@/lib/api/client';

/** What a refused body save says is stored now, or null when the save failed for any other reason. */
export function bodyConflict(error: unknown): { body: string; bodyRevision: number } | null {
  if (apiErrorStatus(error) !== 409 || apiErrorCode(error) !== 'body_conflict') return null;
  const current = apiErrorDetails<{ body?: string | null; bodyRevision?: number }>(error);
  if (typeof current?.bodyRevision !== 'number') return null;
  return { body: current.body ?? '', bodyRevision: current.bodyRevision };
}

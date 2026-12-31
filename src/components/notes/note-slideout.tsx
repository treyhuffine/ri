'use client';

import { EntitySlideout, type EntitySlideoutProps } from '@/components/entities/entity-slideout';
import { NotePane } from './note-pane';

/** A note over whatever you were doing. */
export function NoteSlideout({ noteId, ...props }: EntitySlideoutProps & { noteId: string | null }) {
  return <EntitySlideout type="note" id={noteId} {...props}>{(frame) => <NotePane noteId={noteId} frame={frame} />}</EntitySlideout>;
}

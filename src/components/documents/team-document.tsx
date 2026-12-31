import { EntityPageBoundary } from '@/components/home/entity-page-boundary';
import { HomeBoundary } from '@/components/home/home-context';

/** A team's note or task at its own address. `id` is as it stands in the address. */
export function TeamDocument({ kind, id }: { kind: 'note' | 'task'; id: string }) {
  return <HomeBoundary><EntityPageBoundary kind={kind} id={decodeURIComponent(id)}>{null}</EntityPageBoundary></HomeBoundary>;
}

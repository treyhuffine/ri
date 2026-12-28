import { expect, it } from 'vitest';
import type { OwnPull, PullSummary } from '@/lib/github/review/types';
import { ownRows, without } from './own-pulls';

const own = (number: number, over: Partial<OwnPull> = {}): OwnPull =>
  ({ repo: 'acme/kit', number, url: 'https://github.com/acme/kit/pull/' + number, state: 'UNKNOWN', ...over });
const open = (number: number, updatedAt: string) => ({ ...own(number), state: 'OPEN', title: 'Live ' + number, updatedAt }) as PullSummary;

it('shows the live copy, open ones first, then the latest, and the branch\'s own once', () => {
  const rows = ownRows([own(1), own(2, { state: 'MERGED', updatedAt: '2026-12-02' }), own(3, { state: 'MERGED', updatedAt: '2026-12-03' }), own(4)],
    [open(4, '2026-11-01'), open(9, '2026-12-09')], { ...own(4), url: 'https://github.com/Acme/kit/pull/4' });
  expect(rows.map(row => row.number)).toEqual([4, 3, 2, 1]);
  expect(rows[0]).toMatchObject({ state: 'OPEN', title: 'Live 4' });
  // One nobody linked to the chat, known only from its branch.
  expect(ownRows([], [open(9, '2026-12-09')], own(9))).toMatchObject([{ title: 'Live 9' }]);
  expect(ownRows([], [], null)).toEqual([]);
});

it('drops what is already shown, whatever the case of its repository', () => {
  expect(without([own(1), own(2)], [{ ...own(2), url: 'https://github.com/Acme/Kit/pull/2' }]).map(row => row.number)).toEqual([1]);
});

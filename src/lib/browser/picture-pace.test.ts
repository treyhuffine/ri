import { describe, expect, it } from 'vitest';
import { PicturePace } from './picture-pace';

/** A line that takes `travel` each way and `each` to send one picture, with a page that always has a new one. */
function watch(line: (now: number) => { travel: number; each: number }, ms: number) {
  const pace = new PicturePace();
  const arrivals: Array<{ id: number; at: number }> = [];
  const ages: Array<{ at: number; age: number }> = [];
  let free = 0;
  let id = 0;
  for (let now = 0; now < ms; now++) {
    while (arrivals[0]?.at <= now) pace.arrived(arrivals.shift()!.id, now);
    // The page draws 60 times a second.
    if (now % 17 || !pace.ready()) continue;
    const { travel, each } = line(now);
    free = Math.max(free, now) + each;
    pace.left(++id, now);
    arrivals.push({ id, at: Math.round(free + travel * 2) });
    ages.push({ at: free + travel, age: free + travel - now });
  }
  return (from: number, to: number) => {
    const seen = ages.filter(({ at }) => at >= from && at < to);
    return { perSecond: seen.length / ((to - from) / 1_000), age: Math.max(...seen.map(({ age }) => age)) };
  };
}

describe('how many pictures travel at once', () => {
  it('keeps up with the page over a long connection', () => {
    const seen = watch(() => ({ travel: 100, each: 2 }), 6_000)(3_000, 6_000);
    expect(seen.perSecond).toBeGreaterThan(55);
    expect(seen.age).toBeLessThan(110);
  });

  it('doesn\'t let them stand in line where the connection is slow', () => {
    // It can carry ten a second.
    const seen = watch(() => ({ travel: 30, each: 100 }), 8_000)(3_000, 8_000);
    expect(seen.perSecond).toBeGreaterThan(9);
    expect(seen.age).toBeLessThan(330);
  });

  it('follows a connection that gets worse, and one that gets better', () => {
    const seen = watch(now => (now < 5_000 || now > 12_000 ? { travel: 40, each: 3 } : { travel: 40, each: 80 }), 20_000);
    expect(seen(3_000, 5_000).perSecond).toBeGreaterThan(55);
    expect(seen(8_000, 12_000).age).toBeLessThan(330);
    expect(seen(17_000, 20_000).perSecond).toBeGreaterThan(55);
  });

  it('counts nothing that was on its way when the video started over', () => {
    const pace = new PicturePace();
    for (const id of [1, 2, 3]) pace.left(id, 0);
    expect([pace.ready(), pace.arrived(1, 50), pace.arrived(1, 60)]).toEqual([false, true, false]);
    pace.startOver();
    expect([pace.arrived(2, 70), pace.arrived(3, 70), pace.ready()]).toEqual([false, false, true]);
  });

  it('never stops altogether', () => {
    const pace = new PicturePace();
    for (let id = 1, now = 0; id < 40; id++, now += 5_000) { expect(pace.ready()).toBe(true); pace.left(id, now); pace.arrived(id, now + (id % 2 ? 40 : 4_000)); }
  });
});

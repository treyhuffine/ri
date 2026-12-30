/**
 * How many pictures may be on their way to a screen at once.
 *
 * Too few, and a long connection stands idle while an answer travels: three at
 * a time over 120 ms is 25 a second however fast the line is. Too many, and
 * they stand in line, so the screen shows a page from a while ago and a typed
 * letter waits behind them. So it goes by how much longer an answer takes than
 * the quickest one lately, which is time spent in line. A little of that keeps
 * the line busy, and more only makes the page late.
 */
const MOST = 20;
/** About what playing and drawing one varies by, so it says nothing about the line. */
const IDLE_MS = 40;
/** Any later and typing feels it. */
const LATE_MS = 120;
/** The line can change under them, such as a phone going from Wi-Fi to mobile. */
const LATELY_MS = 4_000;

export class PicturePace {
  private readonly sent = new Map<number, { at: number; full: boolean }>();
  private most = 3;
  /** The quickest answer in this stretch of time and in the one before. */
  private quickest = [Infinity, Infinity];
  private since = 0;

  ready(): boolean { return this.sent.size < Math.floor(this.most); }

  left(id: number, now: number): void {
    this.sent.set(id, { at: now, full: this.sent.size + 1 >= Math.floor(this.most) });
  }

  /** Whatever is on its way doesn't count any more. */
  startOver(): void { this.sent.clear(); }

  /** It's on the screen, and so is every one sent before it. False for one that doesn't count. */
  arrived(id: number, now: number): boolean {
    const picture = this.sent.get(id);
    if (!picture) return false;
    const took = Math.max(1, now - picture.at);
    if (now - this.since > LATELY_MS) { this.quickest = [Infinity, this.quickest[0]]; this.since = now; }
    this.quickest[0] = Math.min(this.quickest[0], took);
    const waited = took - Math.min(...this.quickest);
    // Only one that used the last place says anything about having more of them.
    if (waited < IDLE_MS && picture.full) this.most = Math.min(MOST, this.most + 0.5);
    else if (waited > LATE_MS) this.most = Math.max(1, this.most - 0.5);
    for (const each of this.sent.keys()) if (each <= id) this.sent.delete(each);
    return true;
  }
}

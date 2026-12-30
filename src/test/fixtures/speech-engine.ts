/**
 * A stand-in for the native speech engine, loaded by the real helper process.
 *
 * It "hears" one word for every second of sound, named after how loud that
 * second is (its first sample), so a test can tell which sound became which
 * words. `behave` changes what it does next, while it runs.
 */
import fs from 'node:fs';
import path from 'node:path';

export const SECOND = 32_000;
/** A second of sound the stand-in hears as `word<name>`. */
export function second(name: number): Buffer {
  const pcm = Buffer.alloc(SECOND);
  for (let at = 0; at < SECOND; at += 2) pcm.writeInt16LE(name, at);
  return pcm;
}
export const seconds = (...names: number[]) => Buffer.concat(names.map(second));

export interface FakeEngine {
  file: string;
  /** What happened, a line each: `load <model>`, `run <seconds> [spellings]`, `open <step in ms>`, `feed <seconds>`, `close`. */
  log: () => string[];
  behave: (how: Partial<Behavior>) => void;
}
interface Behavior {
  /** Ends the process at the next one of these. */
  crash: string | null;
  /** Never answers the next one of these, and never looks up. */
  hang: string | null;
  /** Refuses the next one of these. */
  refuse: string | null;
  /** Milliseconds the model takes to load. */
  loadMs: number;
  /** Milliseconds of computing per second of sound. */
  pace: number;
  /** Reads the whole recording, but doesn't answer until this is false again. */
  holds: boolean;
  streaming: boolean;
  /** Says it runs on a graphics chip. */
  gpu: boolean;
  /** Names words by their place (one, two, three), for sound that has been through a real microphone path. */
  count: boolean;
  /** What's said, a word for each second: as it's heard live, and as the whole recording reads afterwards. */
  says: { live: string; whole: string } | null;
  /** Stops listening after this many seconds of sound, unless silence comes first (as Parakeet V3 can). */
  stopsAfter: number | null;
}

const SOURCE = String.raw`
import fs from 'node:fs';
const here = new URL('.', import.meta.url);
const log = (line) => fs.appendFileSync(new URL('log', here), line + '\n');
const behavior = () => JSON.parse(fs.readFileSync(new URL('behavior.json', here), 'utf8'));
const spend = (ms) => { const until = performance.now() + ms; while (performance.now() < until); };
function meet(step, seconds = 0) {
  const now = behavior();
  if (now.crash === step) process.exit(7);
  if (now.hang === step) for (;;);
  if (now.refuse === step) throw new Error('refused ' + step);
  return now.pace * seconds;
}
const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const words = (pcm, heard = 'live') => {
  const said = [];
  const { count, says } = behavior();
  for (let at = 0; at + 16000 <= pcm.length; at += 16000) said.push(says ? says[heard].split(' ')[said.length] ?? '' : count ? NUMBERS[said.length] ?? 'more' : 'word' + Math.round(pcm[at] * 32768));
  return said.join(' ').trim();
};
export class TranscribeModel {
  static async load(file, options) {
    log('load ' + file.split(/[\\/]/).at(-1));
    meet('load');
    await new Promise((ready) => setTimeout(ready, behavior().loadMs));
    return new TranscribeModel();
  }
  get device() { return { description: 'stand-in', deviceType: behavior().gpu ? 'gpu' : 'cpu' }; }
  get capabilities() { return { supportsStreaming: behavior().streaming }; }
  supports() { return true; }
  createSession() {
    return {
      async run(pcm, options) {
        const length = pcm.length / 16000;
        log(['run', length, ...(options.vocabulary ?? [])].join(' '));
        const until = performance.now() + meet('run', length);
        while (performance.now() < until || behavior().holds) { options.signal.throwIfAborted(); await new Promise((next) => setTimeout(next, 5)); }
        if (options.timestamps !== 'token') return { text: words(pcm, 'whole') };
        const { stopsAfter, count, says } = behavior();
        const tokens = [];
        for (let at = 0; at + 16000 <= pcm.length; at += 16000) {
          if (!count && !says && !pcm[at]) continue;
          if (stopsAfter !== null && pcm[0] && at / 16000 >= stopsAfter) break;
          tokens.push({ text: ' ' + (says ? says.whole.split(' ')[tokens.length] ?? '' : count ? NUMBERS[tokens.length] ?? 'more' : 'word' + Math.round(pcm[at] * 32768)), t0Ms: at / 16, t1Ms: at / 16 + 1000 });
        }
        return { text: tokens.map((token) => token.text).join('').trim(), tokens };
      },
      async stream(options) {
        log('open ' + options.family.chunkMs); meet('open');
        let heard = new Float32Array(0);
        return {
          get text() { const text = words(heard); return { committed: text, full: text }; },
          async feed(pcm) {
            log('feed ' + pcm.length / 16000);
            spend(meet('feed', pcm.length / 16000));
            const all = new Float32Array(heard.length + pcm.length); all.set(heard); all.set(pcm, heard.length); heard = all;
            return { audioCommittedMs: Math.floor(heard.length / 16000) * 1000 };
          },
          async finalize() { log('finalize'); meet('finalize'); },
          reset() { log('close'); },
        };
      },
    };
  }
}
`;

export function fakeEngine(folder: string): FakeEngine {
  fs.mkdirSync(folder, { recursive: true });
  const at = (name: string) => path.join(folder, name);
  let behavior: Behavior = { crash: null, hang: null, refuse: null, loadMs: 0, pace: 0, holds: false, streaming: true, gpu: false, count: false, says: null, stopsAfter: null };
  const behave = (how: Partial<Behavior>) => { behavior = { ...behavior, ...how }; fs.writeFileSync(at('next.json'), JSON.stringify(behavior)); fs.renameSync(at('next.json'), at('behavior.json')); };
  behave({});
  fs.writeFileSync(at('log'), '');
  fs.writeFileSync(at('engine.mjs'), SOURCE);
  return { file: at('engine.mjs'), behave, log: () => fs.readFileSync(at('log'), 'utf8').split('\n').filter(Boolean) };
}

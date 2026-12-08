import { CONFIG } from '../../shared/config';

const C = CONFIG.speakers;

type Vec = Float32Array;

interface Entry {
  vec: Vec | null;
  ms: number;
  fast: string | null;
  speaker: number | null;
  /** Set by the user: never changed here. */
  manual: boolean;
}

/** New speaker of each utterance that has changed. */
export type Changes = Map<string, number>;

function normalize(v: Vec): Vec {
  let sum = 0;
  for (const x of v) sum += x * x;
  const n = Math.sqrt(sum) || 1;
  return v.map((x) => x / n);
}

/** Cosine similarity of normalized vectors. */
export function cos(a: Vec, b: Vec): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

export function mean(vs: Vec[], weights?: number[]): Vec {
  const out = new Float32Array(vs[0]!.length);
  vs.forEach((v, k) => {
    const w = weights?.[k] ?? 1;
    for (let i = 0; i < out.length; i++) out[i]! += v[i]! * w;
  });
  return normalize(out);
}

/**
 * Who said what, for one session. Every utterance first gets a guess from the speech recognition's
 * own labels ("fast"), then, once its voice is known, a speaker from the voices met so far.
 */
export class SpeakerTracker {
  private readonly entries = new Map<string, Entry>();
  /** Voices by speaker, rebuilt after each change. */
  private profiles = new Map<number, Vec>();
  /** How often each fast label turned out to be each speaker. Recent evidence weighs more. */
  private readonly votes = new Map<string, Map<number, number>>();
  private readonly named = new Set<number>();
  /** Pairs that the user has told apart. */
  private readonly apart = new Set<string>();
  /** Without voices the fast labels are all there is. */
  fastOnly = false;

  get knowsVoices(): boolean {
    return !this.fastOnly && this.profiles.size > 0;
  }

  /** The speaker that a fast label most likely means, or null if it is too early to say. */
  resolve(fast: string | null): number | null {
    if (fast === null) return null;
    const votes = this.votes.get(fast);
    if (votes) return [...votes].sort((a, b) => b[1] - a[1])[0]![0];
    if (!this.fastOnly) return null;
    const id = this.newId();
    this.vote(fast, id);
    return id;
  }

  /** An utterance is over. `vec` is null if its voice is not known. */
  add(id: string, vec: Vec | null, ms: number, fast: string | null): Changes {
    return this.track(() => {
      const known = this.entries.get(id);
      const entry: Entry = known ?? { vec: null, ms, fast, speaker: null, manual: false };
      this.entries.set(id, entry);
      Object.assign(entry, { vec: vec && normalize(vec), ms, fast });
      if (!entry.manual) entry.speaker = this.assign(entry);
      if (entry.speaker !== null && fast !== null && (vec || entry.manual))
        this.vote(fast, entry.speaker);
      this.rebuild();
      if (vec) {
        this.splitOne(entry.speaker);
        this.mergeAll();
      }
    });
  }

  /** No voice will be heard in this phrase. If none has been yet, its label is all there is. */
  addMute(id: string, ms: number, fast: string | null): Changes {
    if (fast !== null && !this.profiles.size && !this.votes.has(fast))
      this.vote(fast, this.newId());
    return this.add(id, null, ms, fast);
  }

  /** The user says who it was. Returns the speaker. */
  manual(
    id: string,
    to: number | 'new',
    was: number | null,
  ): { speaker: number; changes: Changes } {
    let speaker = 0;
    const changes = this.track(() => {
      speaker = to === 'new' ? this.newId() : to;
      const entry = this.entries.get(id) ?? {
        vec: null,
        ms: 0,
        fast: null,
        speaker: was,
        manual: true,
      };
      this.entries.set(id, entry);
      entry.manual = true;
      if (was !== null && was !== speaker) this.apart.add(pair(was, speaker));
      entry.speaker = speaker;
      this.named.add(speaker);
      if (entry.fast !== null) this.vote(entry.fast, speaker);
      this.rebuild();
    });
    return { speaker, changes };
  }

  /** The user has named this speaker, so it must not vanish into another one. */
  name(speaker: number): void {
    this.named.add(speaker);
  }

  /** Voices are no longer available: settle what is undecided by the fast labels. */
  giveUpOnVoices(): Changes {
    this.fastOnly = true;
    return this.track(() => {
      for (const e of this.entries.values()) e.speaker ??= this.resolve(e.fast);
    });
  }

  /**
   * Where in an utterance the voice changes, given the voices of its consecutive pieces: the index
   * of the first piece by the second person, or null.
   */
  findChange(pieces: Vec[]): number | null {
    const vs = pieces.map(normalize);
    let best = { at: 0, score: 1 };
    for (let at = 1; at < vs.length; at++) {
      const score = cos(mean(vs.slice(0, at)), mean(vs.slice(at)));
      if (score < best.score) best = { at, score };
    }
    if (!best.at) return null;
    const left = vs.slice(0, best.at);
    const right = vs.slice(best.at);
    // One piece is too short to tell a new voice from a cough.
    if (left.length > 1 && right.length > 1 && best.score < C.changeBelow) return best.at;
    const l = mean(left);
    const r = mean(right);
    const a = this.closest(l);
    const b = this.closest(r);
    if (!a || !b || a.id === b.id || Math.min(a.sim, b.sim) < C.knownVoice) return null;
    const clear = (v: Vec, own: number, other: number) =>
      cos(v, this.profiles.get(own)!) - cos(v, this.profiles.get(other)!) > C.changeMargin;
    return clear(l, a.id, b.id) && clear(r, b.id, a.id) ? best.at : null;
  }

  /**
   * Some people sound steady, others do not, and lines differ in quality. So there is no fixed
   * measure of how alike two phrases by one person are: it is taken from the phrases themselves.
   */
  private assign(e: Entry): number | null {
    const guess = this.resolve(e.fast);
    if (!e.vec) return guess;
    let best: { id: number; margin: number } | null = null;
    for (const id of this.profiles.keys()) {
      const own = this.sample(id);
      const prior = guess === null ? 0 : guess === id ? -C.prior : C.prior;
      const least = Math.max(C.sameMin, this.unity(own) - C.sameGap);
      const margin = likeness([e], own) - least - prior;
      if (!best || margin > best.margin) best = { id, margin };
    }
    if (best && best.margin >= 0) return best.id;
    // Too little speech to introduce someone new by.
    if (e.ms < C.newVoiceMs && best) return guess ?? best.id;
    return guess !== null && !this.profiles.has(guess) ? guess : this.newId();
  }

  /** How alike the phrases of one speaker are. */
  private unity(own: Entry[]): number {
    return own.length < 3 ? C.unknownUnity : likeness(own, own);
  }

  /** Enough of a speaker's phrases to judge by: some of the first and the latest. */
  private sample(id: number): Entry[] {
    const own = this.members(id);
    return own.length <= 24 ? own : [...own.slice(0, 8), ...own.slice(-16)];
  }

  /** Two people under one label? */
  private splitOne(id: number | null): void {
    if (id === null) return;
    const own = this.members(id);
    if (own.length < 4) return;
    // Two groups around the two phrases that are the least alike.
    let seeds: [Vec, Vec] = [own[0]!.vec!, own[1]!.vec!];
    let least = 2;
    const some = this.sample(id);
    for (const a of some)
      for (const b of some) {
        const x = cos(a.vec!, b.vec!);
        if (x < least) [least, seeds] = [x, [a.vec!, b.vec!]];
      }
    let groups: [Entry[], Entry[]] = [[], []];
    for (let i = 0; i < 5; i++) {
      groups = [[], []];
      for (const e of own) groups[cos(e.vec!, seeds[0]) >= cos(e.vec!, seeds[1]) ? 0 : 1].push(e);
      if (!groups[0].length || !groups[1].length) return;
      seeds = [voice(groups[0]), voice(groups[1])];
    }
    if (groups.some((g) => g.length < 2 || total(g) < C.splitMs)) return;
    const [a, b] = groups.map((g) => g.slice(-24)) as [Entry[], Entry[]];
    // The better of the two: the other may still be several people.
    if (Math.max(likeness(a, a), likeness(b, b)) - likeness(a, b) < C.splitGap) return;
    // The one who spoke first, or whom the user has vouched for, keeps the number.
    const vouched = groups.map((g) => g.some((e) => e.manual));
    const keeps =
      vouched[0] !== vouched[1] ? (vouched[0] ? 0 : 1) : groups[0].includes(own[0]!) ? 0 : 1;
    const leave = groups[1 - keeps]!.filter((e) => !e.manual);
    const next = this.newId();
    for (const e of leave) e.speaker = next;
    for (const e of leave) if (e.fast !== null) this.vote(e.fast, next);
    this.apart.add(pair(id, next));
    this.rebuild();
  }

  /** One person under two labels? */
  private mergeAll(): void {
    for (const a of this.profiles.keys())
      for (const b of this.profiles.keys()) {
        if (a >= b || this.apart.has(pair(a, b))) continue;
        if (this.named.has(a) && this.named.has(b)) continue;
        const [x, y] = [this.sample(a), this.sample(b)];
        const own = Math.min(this.unity(x), this.unity(y));
        if (likeness(x, y) < Math.max(C.mergeMin, own - C.mergeGap)) continue;
        const [keep, drop] = this.named.has(b) ? [b, a] : [a, b];
        for (const e of this.entries.values()) if (e.speaker === drop) e.speaker = keep;
        for (const votes of this.votes.values()) {
          const n = votes.get(drop);
          votes.delete(drop);
          if (n) votes.set(keep, (votes.get(keep) ?? 0) + n);
        }
        this.rebuild();
        return this.mergeAll();
      }
  }

  private members(id: number): Entry[] {
    return [...this.entries.values()].filter((e) => e.speaker === id && e.vec);
  }

  private closest(v: Vec): { id: number; sim: number } | null {
    let best: { id: number; sim: number } | null = null;
    for (const [id, p] of this.profiles) {
      const sim = cos(v, p);
      if (!best || sim > best.sim) best = { id, sim };
    }
    return best;
  }

  private rebuild(): void {
    const groups = new Map<number, Entry[]>();
    for (const e of this.entries.values()) {
      // Labels that were not known when the phrase ended.
      if (e.speaker === null && e.fast !== null && this.votes.has(e.fast))
        e.speaker = this.resolve(e.fast);
      if (e.speaker === null || !e.vec) continue;
      const g = groups.get(e.speaker);
      if (g) g.push(e);
      else groups.set(e.speaker, [e]);
    }
    this.profiles = new Map([...groups].map(([id, g]) => [id, voice(g)]));
  }

  private vote(fast: string, speaker: number): void {
    const votes = this.votes.get(fast) ?? new Map<number, number>();
    for (const [id, n] of votes) votes.set(id, n * 0.8);
    votes.set(speaker, (votes.get(speaker) ?? 0) + 1);
    this.votes.set(fast, votes);
  }

  private newId(): number {
    const used = new Set(this.named);
    for (const e of this.entries.values()) if (e.speaker !== null) used.add(e.speaker);
    for (const votes of this.votes.values()) for (const id of votes.keys()) used.add(id);
    let id = 0;
    while (used.has(id)) id++;
    return id;
  }

  private track(change: () => void): Changes {
    const before = new Map([...this.entries].map(([id, e]) => [id, e.speaker]));
    change();
    const out: Changes = new Map();
    for (const [id, e] of this.entries)
      if (e.speaker !== null && e.speaker !== before.get(id)) out.set(id, e.speaker);
    return out;
  }
}

const pair = (a: number, b: number) => `${Math.min(a, b)}:${Math.max(a, b)}`;
const total = (g: Entry[]) => g.reduce((s, e) => s + e.ms, 0);
/** Longer phrases say more about a voice, up to a point. */
const voice = (g: Entry[]) =>
  mean(
    g.map((e) => e.vec!),
    g.map((e) => Math.min(e.ms, 5000)),
  );

/** Average similarity between the phrases of two groups, or within one. */
function likeness(a: Entry[], b: Entry[]): number {
  let sum = 0;
  let n = 0;
  for (const x of a)
    for (const y of b) {
      if (x === y) continue;
      sum += cos(x.vec!, y.vec!);
      n++;
    }
  return n ? sum / n : 0;
}

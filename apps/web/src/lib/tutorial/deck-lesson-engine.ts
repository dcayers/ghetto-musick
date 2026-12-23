import type { ControlState, DeckMessage, DeckState } from "./deck-state.js";
import { actionOf, partsOf, roleOf } from "./deck-lessons.js";
import type { FindArea, MixerSet, MixerSetting } from "./deck-lessons.js";
import { RATINGS } from "./scratch-engine.js";
import type { Rating } from "./scratch-engine.js";

/**
 * Scoring for lesson group 1, "Know your deck": which control did the player
 * move, was it the one asked for, and how near a setting did it land.
 *
 * No DOM, MIDI or audio in here. It reads a deck state (`deck-state.ts`) that
 * the caller feeds, and every time is passed in, in milliseconds.
 *
 * Ported from docs/spikes/midi-probe (deck-lesson-engine.js), where every
 * threshold was settled; `deck-lesson-parity.test.ts` holds the two together.
 */

export const CENTRE = 64 / 127; // what a knob's middle detent sends
export { RATINGS };

/** A number under 1 of which can be anything: `Math.random`, or a repeatable one in a test. */
export type Random = () => number;

/* ------------------------------------------------------ was that a hand? -- */

const MOVE = 8 / 127; // how far a knob or slider has to travel: resting ones twitch by up to 3 steps
const MOVE_CHANGES = 3; // and in how many steps: a paddle's burst repeats the FX Depth value once, which is not a turn
const CLICKS = 2; // of an endless knob, so that brushing it by one does not count
const PLATTER_BACK = 100; // ticks (10 degrees) the record has to go backward: the motor only turns it forward
const REPORTED = /^fx\.[1-6]$/; // sent with a paddle to say which effects are lit, never by pressing the button

interface Mark {
  base: number | null;
  last: number | null;
  changes: number;
  clicks: number;
  peak: number;
}

export interface MoveDetector {
  /** "From here on": forget every move so far. */
  reset(): void;
  /**
   * Called after `deckState.handle` with the controls it returned. Gives back
   * the control that has been moved, or null. A control that keeps moving
   * keeps being returned.
   */
  hear(owners: readonly ControlState[] | null, message: DeckMessage): ControlState | null;
  hasMoved(id: string): boolean;
}

/** Tells a deliberate move from everything else the unit sends. */
export function createMoveDetector(deckState: DeckState): MoveDetector {
  let marks = new Map<string, Mark>();
  let moved = new Set<string>();

  const reset = () => {
    moved = new Set();
    marks = new Map(deckState.controls.map((c) => [c.id, { base: c.now, last: c.now, changes: 0, clicks: 0, peak: c.pos }]));
  };

  const judge = (c: ControlState, message: DeckMessage): boolean => {
    const m = marks.get(c.id);
    if (!m || REPORTED.test(c.id)) return false;
    if (c.cat === "button") return message.value > 0;
    if (c.cat === "switch") {
      const changed = message.value !== m.last;
      m.last = message.value;
      return changed;
    }
    if (c.cat === "encoder") {
      m.clicks += Math.abs(message.value - 64);
      return m.clicks >= CLICKS;
    }
    if (c.cat === "platter") {
      if (message.type !== "cc") return false;
      m.peak = Math.max(m.peak, c.pos);
      if (m.peak - c.pos < PLATTER_BACK) return false;
      m.peak = c.pos;
      return true;
    }
    // A slider or knob. Not seen before, its first value only says where it is.
    if (c.now === null) return false;
    m.base ??= c.now;
    m.last ??= c.now;
    if (c.now !== m.last) m.changes++;
    m.last = c.now;
    return m.changes >= MOVE_CHANGES && Math.abs(c.now - m.base) >= MOVE * c.top;
  };

  reset();
  return {
    reset,
    hear(owners, message) {
      // Where two controls share a message (both Shifts, a paddle's two directions) one stands for both.
      const c = owners?.[0];
      if (!c || !judge(c, message)) return null;
      moved.add(c.id);
      return c;
    },
    hasMoved: (id) => moved.has(id),
  };
}

/* ------------------------------------------------- shared by both lessons -- */

export type RoundPhase = "ready" | "open" | "answered" | "done";

function shuffle<T>(list: readonly T[], rand: Random): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

const enough = (n: number): number => Math.ceil(n * 0.75); // how many of a round have to be right for it to count
const mean = (xs: readonly number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
function median(xs: readonly number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}
const countRating = (got: number, n: number): Rating => (got >= enough(n) ? 0 : got >= n / 2 ? 1 : 2);
export const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

/** One number of a finished round. */
export interface RoundStat {
  readonly key: "first" | "time" | "near" | "words" | "shown";
  readonly label: string;
  readonly value: string;
  readonly target: string;
  readonly rating: Rating;
  /** The number itself, to compare rounds by. Null when there is none. */
  readonly number: number | null;
}

/* ----------------------------------------------- lesson 1: find the control -- */

/** How one prompt went. */
export interface FindItem {
  readonly part: string;
  /** From the prompt to the right move, or null if it was skipped. */
  readonly ms: number | null;
  /** The other parts moved instead, in order, once each. */
  readonly wrongs: readonly string[];
  readonly hinted: boolean;
  readonly skipped: boolean;
  /** Found with no hint and nothing else moved. */
  readonly first: boolean;
}

/** What `hear` made of a move. */
export interface FindEvent {
  /**
   * found    the control asked for
   * wrong    another one, the first time it is moved during this prompt
   * again    another one, still moving or moved again; not counted twice
   * putback  one that was moved before and is being put back; not counted
   */
  readonly type: "found" | "wrong" | "again" | "putback";
  readonly part: string;
}

/** Every part an area can ask for. */
export const areaParts = (area: Pick<FindArea, "roles" | "late">): string[] => [...area.roles, ...(area.late ?? [])].flatMap(partsOf);

/**
 * Choose a round: what was missed last time (up to half of it), then what has
 * not been asked yet, then what was asked longest ago.
 *
 * @param rounds  this area's earlier rounds, oldest first
 */
export function pickFindRound(
  area: Pick<FindArea, "roles" | "late">,
  size: number,
  rounds: readonly { readonly items: readonly Pick<FindItem, "part" | "first">[] }[] = [],
  rand: Random = Math.random,
): string[] {
  const last = new Map<string, { index: number; first: boolean }>();
  rounds.forEach((r, index) => r.items.forEach((item) => last.set(item.part, { index, first: item.first })));
  const pool = shuffle(areaParts(area), rand);
  const n = Math.min(size, pool.length);
  const missed = pool.filter((p) => last.get(p)?.first === false).slice(0, Math.ceil(n / 2));
  const age = (p: string) => last.get(p)?.index ?? -1;
  const rest = pool.filter((p) => !missed.includes(p)).sort((a, b) => age(a) - age(b));
  const chosen = shuffle([...missed, ...rest.slice(0, n - missed.length)], rand);
  // Pressing a pad mode may change what the pads send, so those come last, and
  // Hot Cue before the others, because it is what puts the pads back.
  const place = (p: string) => {
    const at = (area.late ?? []).indexOf(roleOf(p));
    return at < 0 ? 0 : at === 0 ? 1 : 2;
  };
  return chosen.sort((a, b) => place(a) - place(b));
}

/** The same control on the other deck or channel. */
export const twinOf = (part: string): string => part.replace(/(deck|ch)([12])/, (_, what: string, n: string) => `${what}${3 - Number(n)}`);

/** The part touched to undo having moved `c`, or null if there is nothing to undo. */
function undoing(c: ControlState): string | null {
  if (c.part === null) return null;
  const action = actionOf(c.part);
  if (action.undo) return `${c.part.split(".")[0]}.${action.undo}`;
  return c.cat !== "button" || action.toggle ? c.part : null;
}

export interface FindRound {
  /** The prompts opened so far; the last is the one on show. */
  readonly items: readonly FindItem[];
  readonly size: number;
  readonly phase: RoundPhase;
  /** May the picture light the control yet? */
  readonly lit: boolean;
  hasMoved(id: string): boolean;
  item(): FindItem | null;
  start(now: number): void;
  hear(owners: readonly ControlState[] | null, message: DeckMessage, now: number): FindEvent | null;
  hint(): void;
  skip(now: number): void;
  next(now: number): void;
}

/**
 * One round of "find the control". Nothing advances by itself: `hear` can
 * answer a prompt, and only `next` opens the one after.
 */
export function createFindRound(parts: readonly string[], deckState: DeckState): FindRound {
  const detector = createMoveDetector(deckState);
  const items: FindItem[] = [];
  let phase: RoundPhase = "ready";
  let openedAt = 0;
  // What may be touched to put things back, without counting as an answer: from the prompt before, and from this one.
  let undoBefore = new Set<string>();
  let undoHere = new Set<string>();

  const item = (): FindItem | null => items[items.length - 1] ?? null;
  const change = (patch: Partial<FindItem>) => {
    const it = item();
    if (it) items[items.length - 1] = { ...it, ...patch };
  };

  const open = (now: number) => {
    const part = parts[items.length];
    if (part === undefined) return;
    detector.reset();
    undoBefore = undoHere;
    undoHere = new Set();
    openedAt = now;
    items.push({ part, ms: null, wrongs: [], hinted: false, skipped: false, first: false });
    phase = "open";
  };
  const answer = (now: number, skipped: boolean) => {
    const it = item();
    if (!it) return;
    change({ skipped, ms: skipped ? null : Math.round(now - openedAt), first: !skipped && !it.hinted && it.wrongs.length === 0 });
    phase = "answered";
  };

  return {
    items,
    size: parts.length,
    get phase() {
      return phase;
    },
    get lit() {
      const it = item();
      return phase === "answered" || (phase === "open" && it !== null && (it.hinted || it.wrongs.length > 0));
    },
    hasMoved: detector.hasMoved,
    item,
    start(now) {
      if (phase === "ready") open(now);
    },
    hear(owners, message, now) {
      const c = detector.hear(owners, message);
      if (!c || c.part === null || (phase !== "open" && phase !== "answered")) return null;
      const { part } = c;
      const puttingBack = undoBefore.has(part) || undoHere.has(part);
      const undo = undoing(c);
      if (undo !== null) undoHere.add(undo);
      const it = item();
      // A message sent before the prompt was on screen is not an answer to it.
      if (phase === "answered" || now < openedAt || !it) return null;
      if (part === it.part) {
        answer(now, false);
        return { type: "found", part };
      }
      if (it.wrongs.includes(part)) return { type: "again", part };
      if (puttingBack) return { type: "putback", part };
      change({ wrongs: [...it.wrongs, part] });
      return { type: "wrong", part };
    },
    hint() {
      if (phase === "open") change({ hinted: true });
    },
    skip(now) {
      if (phase === "open") answer(now, true);
    },
    next(now) {
      if (phase !== "answered") return;
      if (items.length < parts.length) open(now);
      else phase = "done";
    },
  };
}

/** The last time before `rounds[index]` that a part was found, in ms, or null. */
export function lastTimeFor(part: string, rounds: readonly { readonly items: readonly Pick<FindItem, "part" | "ms">[] }[], index = rounds.length): number | null {
  for (let i = index - 1; i >= 0; i--) {
    const item = rounds[i]?.items.find((x) => x.part === part && x.ms !== null);
    if (item) return item.ms;
  }
  return null;
}

export interface FindFocus {
  readonly part: string;
  readonly why: "skipped" | "wrong" | "hinted" | "slowest";
  /** What was moved in its place, if anything was. */
  readonly instead: string | null;
  readonly ms: number | null;
}

export interface FindSummary {
  readonly complete: boolean;
  readonly first: number;
  readonly of: number;
  readonly typicalMs: number | null;
  readonly stats: readonly RoundStat[];
  /** The one thing to work on. */
  readonly focus: FindFocus;
}

/** The numbers of a finished round. */
export function summariseFind(round: { readonly items: readonly FindItem[] }): FindSummary {
  const { items } = round;
  const start = items[0];
  if (!start) throw new Error("A round with no prompts has no numbers");
  const of = items.length;
  const first = items.filter((i) => i.first).length;
  const typicalMs = median(items.flatMap((i) => (i.ms === null ? [] : [i.ms])));
  const stats: RoundStat[] = [
    { key: "first", label: "Found first time", value: `${first} of ${of}`, target: `${enough(of)} or more`, rating: countRating(first, of), number: first },
    {
      key: "time",
      label: "Typical time",
      value: typicalMs === null ? "none found" : seconds(typicalMs),
      target: "5 s or less",
      rating: typicalMs === null || typicalMs > 10000 ? 2 : typicalMs > 5000 ? 1 : 0,
      number: typicalMs,
    },
  ];
  // One thing to work on: never found, then mixed up with another, then hinted, then the slowest.
  const slowest = items.reduce((a, b) => ((b.ms ?? 0) > (a.ms ?? 0) ? b : a), start);
  const pick = items.find((i) => i.skipped) ?? items.find((i) => i.wrongs.length) ?? items.find((i) => i.hinted) ?? slowest;
  const why = pick.skipped ? "skipped" : pick.wrongs.length ? "wrong" : pick.hinted ? "hinted" : "slowest";
  return { complete: first >= enough(of), first, of, typicalMs, stats, focus: { part: pick.part, why, instead: pick.wrongs[0] ?? null, ms: pick.ms } };
}

/* ------------------------------------------------ lesson 2: read the mixer -- */

const ON = 0.05; // of the control's travel
const CLOSE = 0.12;
export const ratingOf = (off: number): Rating => (Math.abs(off) <= ON ? 0 : Math.abs(off) <= CLOSE ? 1 : 2);
/** How near its place a control counts as on it, as a share of its travel. */
export const WITHIN = ON;

/** The mixer channel a round is played on. */
export type Channel = 1 | 2;

/** Where a setting asks one control to be, 0 to 1 along its scale. */
export interface AskedPlace {
  readonly part: string;
  readonly at: number;
}
/** And where it was when the player said it was ready. */
export interface SetPlace extends AskedPlace {
  readonly now: number;
}

/** How one setting went. */
export interface MixerItem {
  readonly key: string;
  /** In the half where the picture shows the place, not the words-only half. */
  readonly shown: boolean;
  readonly hinted: boolean;
  readonly ms: number;
  readonly places: readonly SetPlace[];
}

/** A setting's places for the chosen channel. */
export function placesOf(setting: Pick<MixerSetting, "places">, channel: Channel): AskedPlace[] {
  const end = channel === 1 ? 0 : 1; // channel 1 is the crossfader's left-hand end
  const named = { centre: CENTRE, mine: end, other: 1 - end };
  return setting.places.map(({ role, at }) => ({ part: role.replace(/^this\./, `ch${channel}.`), at: typeof at === "number" ? at : named[at] }));
}

/** A setting's words for the chosen channel. */
export function fill(text: string, channel: Channel): string {
  const words: Record<string, string | number> = {
    ch: channel,
    other: 3 - channel,
    side: channel === 1 ? "left" : "right",
    otherSide: channel === 1 ? "right" : "left",
  };
  return text.replace(/\{(\w+)\}/g, (_, k: string) => String(words[k]));
}

/** How far out a place is, in words. Channel faders go up and down, everything else in this lesson left and right. */
export function missText(part: string, off: number): string {
  const pct = Math.round(Math.abs(off) * 100);
  if (pct === 0) return "exactly there";
  const [over, under] = part.endsWith(".fader") ? ["high", "low"] : ["far right", "far left"];
  return `${pct}% too ${off > 0 ? over : under}`;
}

/** The order of the words-only half: shuffled, and never the setting that was just asked. */
export function wordsOrder(keys: readonly string[], rand: Random = Math.random): string[] {
  for (let i = 0; i < 50; i++) {
    const order = shuffle(keys, rand);
    if (order[0] !== keys[keys.length - 1] && order.join() !== keys.join()) return order;
  }
  return [...keys.slice(1), ...keys.slice(0, 1)];
}

export interface MixerAsk {
  readonly key: string;
  readonly shown: boolean;
  readonly setting: MixerSetting;
  readonly places: readonly AskedPlace[];
}

/**
 * Whether the setting can be checked. The unit only reports changes, so a
 * control that has not moved in this visit has no known place, and one that
 * was never touched for this setting says nothing about the player.
 */
export interface MixerStatus {
  readonly unknown: readonly string[];
  readonly moved: boolean;
  readonly ready: boolean;
}

export interface MixerRound {
  readonly asks: readonly MixerAsk[];
  /** The settings checked so far. */
  readonly items: readonly MixerItem[];
  readonly size: number;
  readonly channel: Channel;
  readonly phase: RoundPhase;
  readonly index: number;
  /** May the picture show where the control should go yet? */
  readonly lit: boolean;
  ask(): MixerAsk;
  status(): MixerStatus;
  hasMoved(id: string): boolean;
  item(): MixerItem | null;
  start(now: number): void;
  /** "set" for a control this setting asks for, "other" for one it does not. */
  hear(owners: readonly ControlState[] | null, message: DeckMessage): { readonly type: "set" | "other"; readonly part: string } | null;
  hint(): void;
  check(now: number): MixerItem | null;
  next(now: number): void;
}

/**
 * One round of "read the mixer": every setting shown on the picture, then
 * every setting again in words only. The player says when a setting is ready
 * with `check`, and moves on with `next`.
 */
export function createMixerRound(set: MixerSet, channel: Channel, deckState: DeckState, rand: Random = Math.random): MixerRound {
  const detector = createMoveDetector(deckState);
  const keys = set.settings.map((s) => s.key);
  const asks = [...keys.map((key) => ({ key, shown: true })), ...wordsOrder(keys, rand).map((key) => ({ key, shown: false }))].map((a): MixerAsk => {
    const setting = set.settings.find((s) => s.key === a.key);
    if (!setting) throw new Error(`The set "${set.id}" has no setting "${a.key}"`);
    return { ...a, setting, places: placesOf(setting, channel) };
  });
  const items: MixerItem[] = [];
  let phase: RoundPhase = "ready";
  let index = 0;
  let hinted = false;
  let openedAt = 0;

  const ask = (): MixerAsk => {
    const now = asks[index];
    if (!now) throw new Error(`The set "${set.id}" has no settings`);
    return now;
  };
  const control = (part: string): ControlState => {
    const c = deckState.byPart.get(part)?.[0];
    if (!c) throw new Error(`"${part}" is not in the control map`);
    return c;
  };

  const open = (now: number) => {
    detector.reset();
    hinted = false;
    openedAt = now;
    phase = "open";
  };

  const status = (): MixerStatus => {
    const parts = ask().places.map((p) => p.part);
    const unknown = parts.filter((part) => control(part).now === null);
    const moved = parts.some((part) => detector.hasMoved(control(part).id));
    return { unknown, moved, ready: phase === "open" && unknown.length === 0 && moved };
  };

  return {
    asks,
    items,
    size: asks.length,
    channel,
    get phase() {
      return phase;
    },
    get index() {
      return index;
    },
    ask,
    status,
    get lit() {
      return phase === "answered" || (phase === "open" && (ask().shown || hinted));
    },
    hasMoved: detector.hasMoved,
    item: () => items[items.length - 1] ?? null,
    start(now) {
      if (phase === "ready") open(now);
    },
    hear(owners, message) {
      const c = detector.hear(owners, message);
      if (!c || c.part === null || phase !== "open") return null;
      return { type: ask().places.some((p) => p.part === c.part) ? "set" : "other", part: c.part };
    },
    hint() {
      if (phase === "open") hinted = true;
    },
    check(now) {
      if (!status().ready) return null;
      const places = ask().places.map(({ part, at }): SetPlace => {
        const c = control(part);
        return { part, at, now: (c.now ?? 0) / c.top };
      });
      const item: MixerItem = { key: ask().key, shown: ask().shown, hinted, ms: Math.round(now - openedAt), places };
      items.push(item);
      phase = "answered";
      return item;
    },
    next(now) {
      if (phase !== "answered") return;
      if (index + 1 < asks.length) {
        index++;
        open(now);
      } else phase = "done";
    },
  };
}

/** A place and how far from it the control was, as a share of its travel: positive is too high or too far right. */
export interface Miss {
  readonly part: string;
  readonly off: number;
}

/** The place in a setting that landed furthest out. */
export function worstOf(item: Pick<MixerItem, "places">): Miss {
  return item.places.map((p): Miss => ({ part: p.part, off: p.now - p.at })).reduce((a, b) => (Math.abs(b.off) > Math.abs(a.off) ? b : a));
}

export interface MixerFocus extends Miss {
  readonly key: string;
  readonly hinted: boolean;
  /** Even the furthest-out setting was on target. */
  readonly landed: boolean;
}

export interface MixerSummary {
  readonly complete: boolean;
  readonly near: number;
  readonly of: number;
  readonly shownMiss: number;
  readonly wordsMiss: number;
  readonly stats: readonly RoundStat[];
  /** The one thing to work on. */
  readonly focus: MixerFocus;
}

/**
 * The numbers of a finished round. A setting is as near as its furthest-out
 * place. Only the words-only half decides whether the round is complete.
 */
export function summariseMixer(round: { readonly items: readonly MixerItem[] }): MixerSummary {
  const half = (shown: boolean) => round.items.filter((i) => i.shown === shown);
  const miss = (i: MixerItem) => Math.abs(worstOf(i).off);
  const words = half(false);
  const of = words.length;
  // With the picture's help it was not read from the words.
  const near = words.filter((i) => !i.hinted && ratingOf(miss(i)) < 2).length;
  const shownMiss = mean(half(true).map(miss));
  const wordsMiss = mean(words.map(miss));
  if (shownMiss === null || wordsMiss === null) throw new Error("A round is finished once both its halves have been played");
  const missStat = (key: RoundStat["key"], label: string, value: number): RoundStat => ({
    key,
    label,
    value: `${Math.round(value * 100)}% out`,
    target: `${ON * 100}% or less`,
    rating: ratingOf(value),
    number: value,
  });
  const stats: RoundStat[] = [
    { key: "near", label: "Close enough from words", value: `${near} of ${of}`, target: `${enough(of)} or more`, rating: countRating(near, of), number: near },
    missStat("words", "Average miss, words only", wordsMiss),
    missStat("shown", "Average miss, on the picture", shownMiss),
  ];
  const hinted = words.find((i) => i.hinted && ratingOf(miss(i)) < 2);
  const furthest = words.reduce((a, b) => (miss(b) > miss(a) ? b : a));
  const pick = ratingOf(miss(furthest)) === 2 || !hinted ? furthest : hinted;
  return {
    complete: near >= enough(of),
    near,
    of,
    shownMiss,
    wordsMiss,
    stats,
    focus: { key: pick.key, hinted: pick.hinted, landed: !pick.hinted && ratingOf(miss(pick)) === 0, ...worstOf(pick) },
  };
}

/* ----------------------------------------------------- one round to the next -- */

export interface RoundChange {
  readonly text: string;
  readonly better: boolean;
}

/** How a stat moved since the round before, or null when it hardly did. */
export function changeSince(stat: RoundStat, before: { readonly stats: readonly RoundStat[] } | null): RoundChange | null {
  const was = before?.stats.find((s) => s.key === stat.key);
  if (!was || stat.number === null || was.number === null) return null;
  const d = stat.number - was.number;
  if (stat.key === "first" || stat.key === "near") return Math.abs(d) < 1 ? null : { text: `${Math.abs(d)} ${d > 0 ? "more" : "fewer"}`, better: d > 0 };
  if (stat.key === "time") return Math.abs(d) < 100 ? null : { text: `${seconds(Math.abs(d))} ${d < 0 ? "quicker" : "slower"}`, better: d < 0 };
  const pct = Math.round(Math.abs(d) * 100);
  return pct < 1 ? null : { text: `${pct}% ${d < 0 ? "nearer" : "further out"}`, better: d < 0 };
}

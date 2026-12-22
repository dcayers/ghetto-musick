/**
 * Scoring for lesson group 1, "Know your deck": which control did the player
 * move, was it the one asked for, and how near a setting did it land.
 *
 * No DOM, MIDI or audio in here. It reads a deck state (deck-state.js) that
 * the caller feeds, and every time is passed in, in milliseconds.
 */
import { actionOf, partsOf, roleOf } from "./deck-lessons.js";

export const CENTRE = 64 / 127; // what a knob's middle detent sends
export const RATINGS = ["on target", "close", "to work on"];

// ---------------------------------------------------------------- was that a hand?

const MOVE = 8 / 127; // how far a knob or slider has to travel: resting ones twitch by up to 3 steps
const MOVE_CHANGES = 3; // and in how many steps: a paddle's burst repeats the FX Depth value once, which is not a turn
const CLICKS = 2; // of an endless knob, so that brushing it by one does not count
const PLATTER_BACK = 100; // ticks (10 degrees) the record has to go backward: the motor only turns it forward
const REPORTED = /^fx\.[1-6]$/; // sent with a paddle to say which effects are lit, never by pressing the button

/**
 * Tells a deliberate move from everything else the unit sends. reset() says
 * "from here on"; hear() is called after deckState.handle() with the controls
 * it returned, and gives back the control that has been moved, or null. A
 * control that keeps moving keeps being returned.
 */
export function createMoveDetector(deckState) {
  let marks = new Map();
  let moved = new Set();

  function reset() {
    moved = new Set();
    marks = new Map(deckState.controls.map((c) => [c.id, { base: c.now, last: c.now, changes: 0, clicks: 0, peak: c.pos }]));
  }

  function judge(c, msg) {
    const m = marks.get(c.id);
    if (REPORTED.test(c.id)) return false;
    if (c.cat === "button") return msg.value > 0;
    if (c.cat === "switch") {
      const changed = msg.value !== m.last;
      m.last = msg.value;
      return changed;
    }
    if (c.cat === "encoder") {
      m.clicks += Math.abs(msg.value - 64);
      return m.clicks >= CLICKS;
    }
    if (c.cat === "platter") {
      if (msg.type !== "cc") return false;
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
  }

  function hear(owners, msg) {
    if (!owners?.length) return null;
    // Where two controls share a message (both Shifts, a paddle's two directions) one stands for both.
    const c = owners[0];
    if (!judge(c, msg)) return null;
    moved.add(c.id);
    return c;
  }

  reset();
  return { reset, hear, hasMoved: (id) => moved.has(id) };
}

// ---------------------------------------------------------------- shared by both lessons

function shuffle(list, rand) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const enough = (n) => Math.ceil(n * 0.75); // how many of a round have to be right for it to count
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
const countRating = (got, n) => (got >= enough(n) ? 0 : got >= n / 2 ? 1 : 2);
export const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

// ---------------------------------------------------------------- lesson 1: find the control

/** Every part an area can ask for. */
export const areaParts = (area) => [...area.roles, ...(area.late ?? [])].flatMap(partsOf);

/**
 * Choose a round: what was missed last time (up to half of it), then what has
 * not been asked yet, then what was asked longest ago.
 * @param rounds  this area's earlier rounds, oldest first
 */
export function pickFindRound(area, size, rounds = [], rand = Math.random) {
  const last = new Map();
  rounds.forEach((r, index) => r.items.forEach((item) => last.set(item.part, { index, first: item.first })));
  const pool = shuffle(areaParts(area), rand);
  const n = Math.min(size, pool.length);
  const missed = pool.filter((p) => last.get(p)?.first === false).slice(0, Math.ceil(n / 2));
  const age = (p) => last.get(p)?.index ?? -1;
  const rest = pool.filter((p) => !missed.includes(p)).sort((a, b) => age(a) - age(b));
  const chosen = shuffle([...missed, ...rest.slice(0, n - missed.length)], rand);
  // Pressing a pad mode may change what the pads send, so those come last, and
  // Hot Cue before the others, because it is what puts the pads back.
  const place = (p) => {
    const at = (area.late ?? []).indexOf(roleOf(p));
    return at < 0 ? 0 : at === 0 ? 1 : 2;
  };
  return chosen.sort((a, b) => place(a) - place(b));
}

/** The same control on the other deck or channel. */
export const twinOf = (part) => part.replace(/(deck|ch)([12])/, (_, what, n) => `${what}${3 - n}`);

/** The part touched to undo having moved `c`, or null if there is nothing to undo. */
function undoing(c) {
  const action = actionOf(c.part);
  if (action.undo) return `${c.part.split(".")[0]}.${action.undo}`;
  return c.cat !== "button" || action.toggle ? c.part : null;
}

/**
 * One round of "find the control". Nothing advances by itself: hear() can
 * answer a prompt, and only next() opens the one after.
 *
 * hear() returns { type, part }, or null for anything that is not a move:
 *   found    the control asked for
 *   wrong    another one, the first time it is moved during this prompt
 *   again    another one, still moving or moved again; not counted twice
 *   putback  one that was moved before and is being put back; not counted
 */
export function createFindRound(parts, deckState) {
  const detector = createMoveDetector(deckState);
  const items = [];
  let phase = "ready"; // ready | open | answered | done
  let openedAt = 0;
  // What may be touched to put things back, without counting as an answer: from the prompt before, and from this one.
  let undoBefore = new Set();
  let undoHere = new Set();

  const item = () => items[items.length - 1] ?? null;

  function open(now) {
    detector.reset();
    undoBefore = undoHere;
    undoHere = new Set();
    openedAt = now;
    items.push({ part: parts[items.length], ms: null, wrongs: [], hinted: false, skipped: false, first: false });
    phase = "open";
  }
  function answer(now, skipped) {
    const it = item();
    it.skipped = skipped;
    it.ms = skipped ? null : Math.round(now - openedAt);
    it.first = !skipped && !it.hinted && it.wrongs.length === 0;
    phase = "answered";
  }

  return {
    items,
    size: parts.length,
    get phase() {
      return phase;
    },
    /** May the picture light the control yet? */
    get lit() {
      return phase === "answered" || (phase === "open" && (item().hinted || item().wrongs.length > 0));
    },
    hasMoved: detector.hasMoved,
    item,
    start(now) {
      if (phase === "ready") open(now);
    },
    hear(owners, msg, now) {
      const c = detector.hear(owners, msg);
      if (!c || (phase !== "open" && phase !== "answered")) return null;
      const puttingBack = undoBefore.has(c.part) || undoHere.has(c.part);
      undoHere.add(undoing(c));
      // A message sent before the prompt was on screen is not an answer to it.
      if (phase === "answered" || now < openedAt) return null;
      const it = item();
      if (c.part === it.part) {
        answer(now, false);
        return { type: "found", part: c.part };
      }
      if (it.wrongs.includes(c.part)) return { type: "again", part: c.part };
      if (puttingBack) return { type: "putback", part: c.part };
      it.wrongs.push(c.part);
      return { type: "wrong", part: c.part };
    },
    hint() {
      if (phase === "open") item().hinted = true;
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
export function lastTimeFor(part, rounds, index = rounds.length) {
  for (let i = index - 1; i >= 0; i--) {
    const item = rounds[i].items.find((x) => x.part === part && x.ms !== null);
    if (item) return item.ms;
  }
  return null;
}

/**
 * The numbers of a finished round.
 * @returns { complete, first, of, typicalMs, stats, focus: { part, why, instead, ms } }
 */
export function summariseFind(round) {
  const { items } = round;
  const of = items.length;
  const first = items.filter((i) => i.first).length;
  const typicalMs = median(items.filter((i) => i.ms !== null).map((i) => i.ms));
  const stats = [
    { key: "first", label: "Found first time", value: `${first} of ${of}`, target: `${enough(of)} or more`, rating: countRating(first, of), number: first },
    { key: "time", label: "Typical time", value: typicalMs === null ? "none found" : seconds(typicalMs), target: "5 s or less", rating: typicalMs === null || typicalMs > 10000 ? 2 : typicalMs > 5000 ? 1 : 0, number: typicalMs },
  ];
  // One thing to work on: never found, then mixed up with another, then hinted, then the slowest.
  const slowest = items.reduce((a, b) => ((b.ms ?? 0) > (a.ms ?? 0) ? b : a), items[0]);
  const pick = items.find((i) => i.skipped) ?? items.find((i) => i.wrongs.length) ?? items.find((i) => i.hinted) ?? slowest;
  const why = pick.skipped ? "skipped" : pick.wrongs.length ? "wrong" : pick.hinted ? "hinted" : "slowest";
  return { complete: first >= enough(of), first, of, typicalMs, stats, focus: { part: pick.part, why, instead: pick.wrongs[0] ?? null, ms: pick.ms } };
}

// ---------------------------------------------------------------- lesson 2: read the mixer

const ON = 0.05; // of the control's travel
const CLOSE = 0.12;
export const ratingOf = (off) => (Math.abs(off) <= ON ? 0 : Math.abs(off) <= CLOSE ? 1 : 2);
export const WITHIN = ON;

/** A setting's places for the chosen channel: [{ part, at }], with `at` from 0 to 1. */
export function placesOf(setting, channel) {
  const end = channel === 1 ? 0 : 1; // channel 1 is the crossfader's left-hand end
  const named = { centre: CENTRE, mine: end, other: 1 - end };
  return setting.places.map(({ role, at }) => ({ part: role.replace(/^this\./, `ch${channel}.`), at: typeof at === "number" ? at : named[at] }));
}

/** A setting's words for the chosen channel. */
export function fill(text, channel) {
  const words = { ch: channel, other: 3 - channel, side: channel === 1 ? "left" : "right", otherSide: channel === 1 ? "right" : "left" };
  return text.replace(/\{(\w+)\}/g, (_, k) => words[k]);
}

/** How far out a place is, in words. Channel faders go up and down, everything else in this lesson left and right. */
export function missText(part, off) {
  const pct = Math.round(Math.abs(off) * 100);
  if (pct === 0) return "exactly there";
  const [over, under] = part.endsWith(".fader") ? ["high", "low"] : ["far right", "far left"];
  return `${pct}% too ${off > 0 ? over : under}`;
}

/** The order of the words-only half: shuffled, and never the setting that was just asked. */
export function wordsOrder(keys, rand = Math.random) {
  for (let i = 0; i < 50; i++) {
    const order = shuffle(keys, rand);
    if (order[0] !== keys[keys.length - 1] && order.join() !== keys.join()) return order;
  }
  return [...keys.slice(1), keys[0]];
}

/**
 * One round of "read the mixer": every setting shown on the picture, then
 * every setting again in words only. The player says when a setting is ready
 * with check(), and moves on with next().
 */
export function createMixerRound(set, channel, deckState, rand = Math.random) {
  const detector = createMoveDetector(deckState);
  const keys = set.settings.map((s) => s.key);
  const asks = [...keys.map((key) => ({ key, shown: true })), ...wordsOrder(keys, rand).map((key) => ({ key, shown: false }))].map((a) => {
    const setting = set.settings.find((s) => s.key === a.key);
    return { ...a, setting, places: placesOf(setting, channel) };
  });
  const items = [];
  let phase = "ready"; // ready | open | answered | done
  let index = 0;
  let hinted = false;
  let openedAt = 0;

  const ask = () => asks[index];
  const control = (part) => deckState.byPart.get(part)[0];

  function open(now) {
    detector.reset();
    hinted = false;
    openedAt = now;
    phase = "open";
  }

  /**
   * Whether the setting can be checked. The unit only reports changes, so a
   * control that has not moved in this visit has no known place, and one that
   * was never touched for this setting says nothing about the player.
   */
  function status() {
    const unknown = ask().places.map((p) => p.part).filter((part) => control(part).now === null);
    const moved = ask().places.some((p) => detector.hasMoved(control(p.part).id));
    return { unknown, moved, ready: phase === "open" && unknown.length === 0 && moved };
  }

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
    /** May the picture show where the control should go yet? */
    get lit() {
      return phase === "answered" || (phase === "open" && (ask().shown || hinted));
    },
    hasMoved: detector.hasMoved,
    item: () => items[items.length - 1] ?? null,
    start(now) {
      if (phase === "ready") open(now);
    },
    /** { type: "set" } for a control this setting asks for, { type: "other", part } for one it does not. */
    hear(owners, msg) {
      const c = detector.hear(owners, msg);
      if (!c || phase !== "open") return null;
      return { type: ask().places.some((p) => p.part === c.part) ? "set" : "other", part: c.part };
    },
    hint() {
      if (phase === "open") hinted = true;
    },
    check(now) {
      if (!status().ready) return null;
      const places = ask().places.map(({ part, at }) => {
        const c = control(part);
        return { part, at, now: c.now / c.top };
      });
      const item = { key: ask().key, shown: ask().shown, hinted, ms: Math.round(now - openedAt), places };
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

/** The place in a setting that landed furthest out: { part, off }. */
export function worstOf(item) {
  return item.places.map((p) => ({ part: p.part, off: p.now - p.at })).reduce((a, b) => (Math.abs(b.off) > Math.abs(a.off) ? b : a));
}

/**
 * The numbers of a finished round. A setting is as near as its furthest-out
 * place. Only the words-only half decides whether the round is complete.
 * focus.landed says that even the furthest-out setting was on target.
 */
export function summariseMixer(round) {
  const half = (shown) => round.items.filter((i) => i.shown === shown);
  const miss = (i) => Math.abs(worstOf(i).off);
  const words = half(false);
  const of = words.length;
  // With the picture's help it was not read from the words.
  const near = words.filter((i) => !i.hinted && ratingOf(miss(i)) < 2).length;
  const shownMiss = mean(half(true).map(miss));
  const wordsMiss = mean(words.map(miss));
  const missStat = (key, label, value) => ({ key, label, value: `${Math.round(value * 100)}% out`, target: `${ON * 100}% or less`, rating: ratingOf(value), number: value });
  const stats = [
    { key: "near", label: "Close enough from words", value: `${near} of ${of}`, target: `${enough(of)} or more`, rating: countRating(near, of), number: near },
    missStat("words", "Average miss, words only", wordsMiss),
    missStat("shown", "Average miss, on the picture", shownMiss),
  ];
  const hinted = words.find((i) => i.hinted && ratingOf(miss(i)) < 2);
  const furthest = words.reduce((a, b) => (miss(b) > miss(a) ? b : a));
  const pick = ratingOf(miss(furthest)) === 2 || !hinted ? furthest : hinted;
  return { complete: near >= enough(of), near, of, shownMiss, wordsMiss, stats, focus: { key: pick.key, hinted: pick.hinted, landed: !pick.hinted && ratingOf(miss(pick)) === 0, ...worstOf(pick) } };
}

/** How a stat moved since the round before: { text, better } or null when it hardly did. */
export function changeSince(stat, before) {
  const was = before?.stats.find((s) => s.key === stat.key);
  if (!was || stat.number === null || was.number === null) return null;
  const d = stat.number - was.number;
  if (stat.key === "first" || stat.key === "near") return Math.abs(d) < 1 ? null : { text: `${Math.abs(d)} ${d > 0 ? "more" : "fewer"}`, better: d > 0 };
  if (stat.key === "time") return Math.abs(d) < 100 ? null : { text: `${seconds(Math.abs(d))} ${d < 0 ? "quicker" : "slower"}`, better: d < 0 };
  const pct = Math.round(Math.abs(d) * 100);
  return pct < 1 ? null : { text: `${pct}% ${d < 0 ? "nearer" : "further out"}`, better: d < 0 };
}

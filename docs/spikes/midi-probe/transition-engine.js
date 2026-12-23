/**
 * The maths for the transition lessons: what the example does with the
 * mixer over the bars, and how a take compares with it.
 *
 * A transition lesson is one of FlowGraph's transition recipes (a technique
 * and a length in bars) turned into moves on the mixer: a channel fader
 * coming up, a bass EQ swapped, a fader going down. Each move is a lane of
 * key points, a control's place (0 to 1 along its scale) at a beat.
 *
 * Controls are named by role, not channel: "out.fader" is the channel fader
 * of the track going out, "in.low" the bass EQ of the one coming in. The
 * page decides which deck is which. Two controls belong to neither track:
 * "crossfader", whose place here runs from the outgoing track's end (0) to
 * the incoming track's end (1) whichever deck that is, and "fx.depth".
 *
 * Besides moves, a lesson can ask for three quicker things, each at a beat:
 *   presses  a button or an FX paddle going down or up ("out.loop")
 *   cuts     the crossfader thrown across, timed by when each track is heard
 *   spins    a record pulled back
 * A lesson without them scores exactly as it did before they existed.
 *
 * No DOM, MIDI or audio here, so check-engine.js can test it and the lessons
 * can move into the app as they stand.
 */

import { isFaderOpen } from "./scratch-engine.js";

/** Where an EQ knob's centre detent sits: the map says it sends 64 of 127. */
export const EQ_CENTRE = 64 / 127;

/** A move counts as started, half done and done at these shares of the way. */
const STARTED = 0.15;
const HALF = 0.5;
const DONE = 0.8;

const ROLES = ["out", "in"];
const CONTROLS = ["fader", "low", "mid", "high", "filter"];
/** Controls that belong to neither track, and what rane-one-map.json calls them. */
const SHARED = { crossfader: "mixer.crossfader", "fx.depth": "fx.depth" };
/** What a lesson can ask to be pressed, by role. The paddle is on the mixer strip, the rest on the deck. */
const BUTTONS = ["paddle", "loop", "loopHalve", "loopDouble", "startStop", "cue", "pad1"];

/** The control id in rane-one-map.json for a role on a page where `outChannel` is going out. */
export function controlFor(laneKey, outChannel) {
  if (SHARED[laneKey]) return SHARED[laneKey];
  const [role, control] = laneKey.split(".");
  const ch = role === "out" ? outChannel : 3 - outChannel;
  // Up (lock) and down (hold) on a paddle send the same note, so either id would do.
  if (control === "paddle") return `ch${ch}.paddleLock`;
  if (control === "platter" || BUTTONS.includes(control)) return `deck${ch}.${control}`;
  return `ch${ch}.${control}`;
}

/** The same control on the other track, or null for one that belongs to neither. */
export const otherSide = (name) => (/^(out|in)\./.test(name) ? name.replace(/^(out|in)/, (r) => (r === "out" ? "in" : "out")) : null);

function valueOn(keys, beat) {
  if (beat <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [b1, v1] = keys[i];
    if (beat <= b1) {
      const [b0, v0] = keys[i - 1];
      return b1 === b0 ? v1 : v0 + ((v1 - v0) * (beat - b0)) / (b1 - b0);
    }
  }
  return keys[keys.length - 1][1];
}

/**
 * Build a lesson from its recipe.
 *
 * spec.lanes   { "in.fader": [[beat, place], ...], ... }  the example, as key points
 * spec.moves   [{ key, lane, from, to, label }]           the changes the take is scored on;
 *              from/to are the beats the example's change starts and ends
 * spec.pairs   [{ key, out, in, label }]                  two moves that should happen together
 *              (a bass swap): how far apart the take's halfway points are
 * spec.start   the place of each lane before the first move, for the step targets
 *
 * Optional, for lessons that need them:
 * spec.presses [{ key, control, on, at, label, target, advice }]  on: true for down, false for up
 * spec.cuts    [{ key, lane, at, label, target, advice }]         a throw across a crossfader lane
 * spec.spins   [{ key, control, from, to, degrees, label, target, advice }]  a record pulled back
 * spec.rest    { "in.fader": 1, ... }  where a control that has no lane sits, for the example's sound
 * spec.lead    how many beats before its moves a step is shown as current (4 unless given)
 * A step's targets say how to start: { lane or part, at, within, hint } for a place, { lane, off: true, hint } for a
 * paddle that should be off, { lane, turning: "out.platter", hint } for the Start/Stop of a record that should be turning.
 * A move may be `quick`: made in one go, so it is timed like a swap and has no length to match.
 */
export function defineTransition(spec) {
  const beats = spec.bars * 4;
  for (const [key, keys] of Object.entries(spec.lanes)) {
    const [role, control] = key.split(".");
    if (!SHARED[key] && (!ROLES.includes(role) || !CONTROLS.includes(control))) throw new Error(`Unknown lane "${key}"`);
    for (let i = 1; i < keys.length; i++) if (keys[i][0] < keys[i - 1][0]) throw new Error(`Lane "${key}" goes back in time`);
  }
  const moves = spec.moves.map((m) => {
    const keys = spec.lanes[m.lane];
    if (!keys) throw new Error(`Move "${m.key}" is on a lane the lesson does not have`);
    const from = valueOn(keys, m.from);
    const to = valueOn(keys, m.to);
    if (Math.abs(to - from) < 0.1) throw new Error(`Move "${m.key}" hardly moves`);
    return { ...m, fromValue: from, toValue: to, mid: (m.from + m.to) / 2, length: m.to - m.from };
  });
  for (const p of [...(spec.presses ?? []), ...(spec.spins ?? [])]) {
    const [role, control] = p.control.split(".");
    if (!ROLES.includes(role) || !(BUTTONS.includes(control) || control === "platter")) throw new Error(`Unknown control "${p.control}"`);
  }
  for (const c of spec.cuts ?? []) if (!spec.lanes[c.lane]) throw new Error(`Cut "${c.key}" is on a lane the lesson does not have`);
  const lead = spec.lead ?? 4;
  return {
    ...spec,
    beats,
    laneKeys: Object.keys(spec.lanes),
    moves,
    pairs: spec.pairs ?? [],
    /** The example's place for a lane at a beat. */
    at: (laneKey, beat) => valueOn(spec.lanes[laneKey], beat),
    /** The lane's place before the take starts: where its control should rest. */
    startAt: (laneKey) => spec.lanes[laneKey][0][1],
    /** The step to show as current at a beat: from `lead` beats before its moves until a beat after. -1 between them. */
    stepAt: (beat) => {
      let current = -1;
      spec.steps.forEach((s, i) => {
        if (s.during && beat >= s.during[0] - lead && beat < s.during[1] + 1) current = i;
      });
      return current;
    },
  };
}

/**
 * A lane of the take as a step function: [{ beat, value, seed? }] in time
 * order, where each value holds until the next. The first sample may be a
 * seed: where the control was last seen before the take, not a move. Returns
 * the value at a beat, or null before anything is known.
 */
function heldAt(samples, beat) {
  let v = null;
  for (const s of samples) {
    if (s.beat > beat) break;
    v = s.value;
  }
  return v;
}

/**
 * Where a take crossed a share of the way through one move. Searches from
 * `start` to `end` (beats), returning the first beat the move's progress is
 * at least `share`, or null if it never got there. Progress before anything
 * is known counts as none.
 */
function firstReach(samples, move, share, start, end) {
  const progress = (v) => (v === null ? -Infinity : (v - move.fromValue) / (move.toValue - move.fromValue));
  if (progress(heldAt(samples, start)) >= share) return start;
  for (const s of samples) {
    if (s.beat <= start) continue;
    if (s.beat > end) break;
    if (progress(s.value) >= share) return s.beat;
  }
  return null;
}

/**
 * Pair the presses a lesson asks of one control with the ones the player
 * made, in order, so that as many as possible are paired and the total time
 * between them is smallest. In order, because three presses each two beats
 * late are three late presses, not one missed and two early.
 * Returns, for each asked-for beat, the index of its press or null.
 */
function pairInOrder(asked, made) {
  const memo = new Map();
  const best = (i, j) => {
    if (i === asked.length || j === made.length) return { pairs: 0, cost: 0, take: null };
    const key = i * 1000 + j;
    if (memo.has(key)) return memo.get(key);
    const paired = best(i + 1, j + 1);
    const options = [
      { pairs: paired.pairs + 1, cost: paired.cost + Math.abs(made[j] - asked[i]), take: "both" },
      { ...best(i + 1, j), take: "asked" },
      { ...best(i, j + 1), take: "made" },
    ];
    const winner = options.reduce((a, b) => (b.pairs > a.pairs || (b.pairs === a.pairs && b.cost < a.cost - 1e-9) ? b : a));
    memo.set(key, winner);
    return winner;
  };
  const out = asked.map(() => null);
  for (let i = 0, j = 0; i < asked.length && j < made.length; ) {
    const { take } = best(i, j);
    if (take === "both") out[i++] = j++;
    else if (take === "asked") i++;
    else j++;
  }
  return out;
}

/**
 * The presses of a take against the lesson's.
 *
 * events: [{ beat, control, on, seed?, lit? }] in time order, control by role.
 * A seed is a paddle already on as the take began. `lit` is, for a paddle
 * switching on, which FX buttons the unit said were lit: [1, 4].
 */
function scorePresses(events, lesson) {
  const real = events.filter((e) => !e.seed);
  const results = new Map();
  const groups = new Map();
  for (const p of lesson.presses) {
    const id = `${p.control} ${p.on}`;
    groups.set(id, [...(groups.get(id) ?? []), p]);
  }
  for (const asked of groups.values()) {
    asked.sort((a, b) => a.at - b.at);
    const { control, on } = asked[0];
    let made = real.filter((e) => e.control === control && e.on === on);
    if (!on) {
      // Letting go only counts after the press it ends: a paddle switched off in the count-in is not the lesson's.
      const firstDown = results.get(lesson.presses.find((p) => p.control === control && p.on)?.key);
      if (firstDown?.done) made = made.filter((e) => e.beat > firstDown.beat);
    }
    const pairs = pairInOrder(asked.map((p) => p.at), made.map((e) => e.beat));
    asked.forEach((p, i) => {
      const e = pairs[i] === null ? null : made[pairs[i]];
      const wrong = real.some((x) => x.control === otherSide(control) && x.on === on && Math.abs(x.beat - p.at) <= 4);
      results.set(p.key, {
        key: p.key,
        label: p.label,
        done: e !== null,
        beat: e ? e.beat : null,
        offset: e ? e.beat - p.at : null,
        alreadyOn: e === null && on && events.some((x) => x.seed && x.control === control && x.on),
        otherDeck: e === null && wrong,
        // Presses beyond those asked for, once per control, on its last press. Ones in the count-in are the player settling in.
        extra: i === asked.length - 1 ? made.filter((x, j) => x.beat >= 0 && !pairs.includes(j)).length : 0,
        ...(e?.lit ? { lit: e.lit } : {}),
      });
    });
  }
  return lesson.presses.map((p) => results.get(p.key));
}

/** How far in from its silent end a track starts to be heard, when the player has not shown the page. */
export const GUESS_CUT_IN = 0.05;

/**
 * A crossfader thrown from the outgoing track's end (0) to the incoming
 * track's (1). What counts is what is heard: the cut is timed at the moment
 * the incoming track is let in, and it is clean if the outgoing one goes at
 * the same moment. Both come from where each track's sound starts on the
 * fader (`cutIn`, see scratch-engine.js), because with a sharp contour both
 * are heard along nearly the whole travel.
 */
function scoreCut(samples, cut, cutIn, beats) {
  const inHeard = (v) => isFaderOpen(v, { closedEnd: 0, cutIn: cutIn.in });
  const outHeard = (v) => isFaderOpen(v, { closedEnd: 1, cutIn: cutIn.out });
  const touched = samples.some((s, j) => !s.seed && (j === 0 || s.value !== samples[j - 1].value));
  const rest = heldAt(samples, 0);
  const alreadyOver = rest !== null && inHeard(rest);
  // Every moment the incoming track is let in; the one nearest the beat is the cut.
  let open = alreadyOver;
  let at = null;
  for (const s of samples) {
    if (s.beat <= 0) continue;
    const now = inHeard(s.value);
    if (now && !open && (at === null || Math.abs(s.beat - cut.at) < Math.abs(at - cut.at))) at = s.beat;
    open = now;
  }
  const gone = at === null ? null : (samples.find((s) => s.beat >= at && !outHeard(s.value))?.beat ?? null);
  return {
    key: cut.key,
    label: cut.label,
    touched,
    alreadyOver,
    done: at !== null && gone !== null && gone <= beats + 0.3,
    offset: at === null ? null : at - cut.at,
    both: at === null || gone === null ? null : gone - at,
  };
}

/** A pull shorter than this is a nudge, not a spin; and a pull is timed from this far into it. */
const SPIN_LEAST = 90;
const SPIN_BEGUN = 15;

/** How far back the example has pulled the record at a beat, in degrees: hard at first, then slowing as it spins out. */
export function spinExample(spin, beat) {
  const u = Math.min(1, Math.max(0, (beat - spin.from) / (spin.to - spin.from)));
  return spin.degrees * (1 - (1 - u) ** 2);
}

/** How far a record has come back from the furthest forward it has been, in degrees: [{ beat, back }]. */
export function pulledBack(samples) {
  let top = -Infinity;
  return samples.map(({ beat, deg }) => {
    top = Math.max(top, deg);
    return { beat, back: top - deg };
  });
}

/**
 * The biggest pull back in a take of the outgoing record.
 *
 * samples: [{ beat, deg }] in time order, forward positive. The record may be
 * turning with the motor or standing still: a pull is measured from the
 * furthest forward it had got, and it began when it was last `SPIN_BEGUN`
 * short of that, so a small nudge while waiting does not start the clock.
 */
function scoreSpin(samples, spin) {
  const back = pulledBack(samples);
  let peak = -1;
  back.forEach((s, i) => {
    if (peak === -1 || s.back > back[peak].back) peak = i;
  });
  const degrees = peak === -1 ? 0 : back[peak].back;
  let began = null;
  if (degrees >= SPIN_LEAST) {
    const top = samples[peak].deg + degrees;
    let i = peak;
    while (i > 0 && samples[i].deg < top - SPIN_BEGUN) i--;
    began = samples[i].beat;
  }
  const moved = samples.length > 1 && samples.some((s) => Math.abs(s.deg - samples[0].deg) > 5);
  return { key: spin.key, label: spin.label, touched: moved, done: began !== null, offset: began === null ? null : began - spin.from, degrees: Math.round(degrees) };
}

/**
 * Score one take.
 *
 * @param lanes   { laneKey: [{ beat, value }] } what the player's controls did, value 0 to 1
 * @param lesson  from defineTransition
 * @param bpm     the tempo of the take
 * @param also    for lessons with presses, cuts or spins:
 *                { presses: [{ beat, control, on }], platters: { "out.platter": [{ beat, deg }] },
 *                  cutIn: { out, in } } how far in from its silent end each track is heard
 *
 * For each move: the beat it started, was half done and was done, each
 * relative to the example, and how far it got. A move is looked for from
 * halfway since the previous move on its lane to halfway to the next, so two
 * moves on one fader do not steal each other's crossings.
 */
export function scoreTransition(lanes, lesson, bpm, { presses = [], platters = {}, cutIn = { out: GUESS_CUT_IN, in: GUESS_CUT_IN } } = {}) {
  const moves = lesson.moves.map((move) => {
    const samples = lanes[move.lane] ?? [];
    const onLane = lesson.moves.filter((m) => m.lane === move.lane).sort((a, b) => a.mid - b.mid);
    const i = onLane.indexOf(move);
    const start = i > 0 ? (onLane[i - 1].mid + move.mid) / 2 : -Infinity;
    const end = i < onLane.length - 1 ? (move.mid + onLane[i + 1].mid) / 2 : Infinity;
    // Where the take was as the example's move began: a fader already up is a different mistake from a late one.
    const before = heldAt(samples, Math.max(start, move.from - 0.25));
    const startShare = before === null ? null : (before - move.fromValue) / (move.toValue - move.fromValue);
    const from = Math.max(start, -8);
    const began = firstReach(samples, move, STARTED, from, end);
    const half = firstReach(samples, move, HALF, from, end);
    const done = firstReach(samples, move, DONE, from, end);
    let reached = startShare ?? 0;
    for (const s of samples) {
      if (s.beat < from || s.beat > end) continue;
      reached = Math.max(reached, (s.value - move.fromValue) / (move.toValue - move.fromValue));
    }
    // Moved in its window: a seed only says where the control rested, and a repeat of the same place is no move.
    const touched = samples.some((s, j) => s.beat >= from && s.beat <= end && !s.seed && (j === 0 || s.value !== samples[j - 1].value));
    return {
      key: move.key,
      label: move.label,
      touched,
      startShare,
      alreadyThere: startShare !== null && startShare >= HALF,
      reached: Math.min(1, Math.max(0, reached)),
      done: done !== null,
      // Relative to the example, in beats: positive is late.
      halfOffset: half === null ? null : half - move.mid,
      // From started to done is the middle part of a move, so scale it up to the whole move's length.
      length: began !== null && done !== null ? (done - began) / (DONE - STARTED) : null,
      idealLength: move.length,
    };
  });
  const byKey = new Map(moves.map((m) => [m.key, m]));
  const pairs = lesson.pairs.map((p) => {
    const a = byKey.get(p.out);
    const b = byKey.get(p.in);
    const both = a.halfOffset !== null && b.halfOffset !== null;
    // Positive: the incoming one came in before the outgoing one went, so both were in together.
    return { key: p.key, label: p.label, overlap: both ? a.halfOffset - b.halfOffset : null, offset: both ? (a.halfOffset + b.halfOffset) / 2 : null };
  });
  const result = { lesson: lesson.id, bpm, moves, pairs };
  if (lesson.presses) result.presses = scorePresses(presses, lesson);
  if (lesson.cuts) result.cuts = lesson.cuts.map((c) => scoreCut(lanes[c.lane] ?? [], c, cutIn, lesson.beats));
  if (lesson.spins) result.spins = lesson.spins.map((s) => scoreSpin(platters[s.control] ?? [], s));
  return result;
}

export const RATINGS = ["on target", "close", "to work on"];
const band = (distance, good, close) => (distance <= good ? 0 : distance <= close ? 1 : 2);

const beatsText = (b) => {
  const r = Math.round(Math.abs(b) * 4) / 4;
  return `${r} beat${r === 1 ? "" : "s"}`;
};
/** A length the way a DJ counts it: bars once it is a bar or more. */
const lengthText = (b) => {
  if (b < 4) return beatsText(b);
  const bars = Math.round(b / 2) / 2;
  return `${bars} bar${bars === 1 ? "" : "s"}`;
};
const whenText = (offset, onTime) => (Math.abs(offset) <= onTime ? "on time" : `${beatsText(offset)} ${offset > 0 ? "late" : "early"}`);

const turnsText = (degrees) => {
  const turns = Math.round((degrees / 360) * 4) / 4;
  return `${turns} turn${turns === 1 ? "" : "s"} back`;
};

/** Buttons where each press turns something on or off. */
const SWITCHES = ["loop", "startStop"];

/**
 * The numbers for presses, spins and cuts, each with `say`: what to work on
 * if it is the one chosen. `add` is summariseTransition's.
 */
function eventStats(r, lesson, add) {
  const bands = lesson.bands;
  const missing = { missing: true };
  for (const p of r.presses ?? []) {
    const spec = lesson.presses.find((x) => x.key === p.key);
    const b = spec.bands ?? bands.press;
    if (p.done) add(`${p.key}Timing`, p.label, whenText(p.offset, b[0]), spec.target, Math.abs(p.offset), "beats", b, { say: p.offset > 0 ? spec.advice.late : spec.advice.early });
    else {
      const value = p.alreadyOn ? "on from the start" : p.otherDeck ? "pressed on the other deck" : spec.on ? "not pressed" : "not switched off";
      const say = p.alreadyOn && spec.advice.alreadyOn ? spec.advice.alreadyOn : p.otherDeck ? `That was the other deck's button. ${spec.advice.missing}` : spec.advice.missing;
      add(`${p.key}Timing`, p.label, value, spec.target, Infinity, "beats", b, { ...missing, say });
    }
    if (p.extra > 0) {
      // One press too many on a button that switches on and off leaves it the wrong way round, so that take is not done.
      const wrongWay = SWITCHES.includes(spec.control.split(".")[1]) && p.extra % 2 === 1;
      const say = `There ${p.extra === 1 ? "was 1 press" : `were ${p.extra} presses`} more than the example makes on that button. ${spec.advice.extra ?? "Press it once each time."}`;
      add(`${p.key}Extra`, `${spec.group ?? p.label}: extra presses`, `${p.extra} extra`, "none", p.extra, "presses", wrongWay ? [0, 0] : [0, 1], { counts: wrongWay, say });
    }
    if (p.lit) {
      const none = p.lit.length === 0;
      add(`${p.key}Lit`, "FX button lit", none ? "none" : p.lit.map((n) => `FX ${n}`).join(", "), "the one with your effect", none ? Infinity : 0, "state", [0, 0], { counts: false, say: "No FX button was lit when the paddle came on, so Serato had nothing to play. Light the FX button your effect is on, then take it again." });
    }
  }
  for (const s of r.spins ?? []) {
    const spec = lesson.spins.find((x) => x.key === s.key);
    if (!s.done) {
      add(`${s.key}Timing`, s.label, s.touched && s.degrees > 5 ? `only ${s.degrees}° back` : "not pulled back", spec.target, Infinity, "beats", bands.spin, { ...missing, say: s.touched && s.degrees > 5 ? spec.advice.small : spec.advice.missing });
      continue;
    }
    add(`${s.key}Timing`, s.label, whenText(s.offset, bands.spin[0]), spec.target, Math.abs(s.offset), "beats", bands.spin, { say: s.offset > 0 ? spec.advice.late : spec.advice.early });
    // Further than the example is no fault.
    add(`${s.key}Size`, `${s.label}: how far`, turnsText(s.degrees), `about ${turnsText(spec.degrees)}`, Math.max(0, spec.degrees - s.degrees) / 360, "turns", bands.size, { counts: false, say: spec.advice.small });
  }
  for (const c of r.cuts ?? []) {
    const spec = lesson.cuts.find((x) => x.key === c.key);
    if (!c.done) {
      const value = c.alreadyOver ? "already over at the start" : !c.touched ? "not moved" : c.offset === null ? "never let the incoming track in" : "stopped part of the way";
      const say = c.alreadyOver ? spec.advice.alreadyOver : !c.touched ? spec.advice.notMoved : spec.advice.notFinished;
      add(`${c.key}Timing`, c.label, value, spec.target, Infinity, "beats", bands.cut, { ...missing, say });
      continue;
    }
    add(`${c.key}Timing`, c.label, whenText(c.offset, bands.cut[0]), spec.target, Math.abs(c.offset), "beats", bands.cut, { say: c.offset > 0 ? spec.advice.late : spec.advice.early });
    add(`${c.key}Clean`, `${c.label}: in one go`, c.both <= bands.clean[0] ? "clean" : `both heard for ${beatsText(c.both)}`, "no overlap", c.both, "beats", bands.clean, { counts: false, say: spec.advice.slow });
  }
}

/**
 * What the player sees for a take: whether it counts, a few numbers with how
 * near each is to the example, and one thing to work on.
 *
 * Close enough is the bar: a take is complete when every move was made and
 * each landed within its "close" band. Lengths and the swap's overlap are
 * shown and coached, but they do not hold a take back.
 *
 * bands: { ramp: [good, close], swap: [good, close], length: [good, close] }
 * in beats, beats and share of the example's length. A lesson with presses,
 * cuts or spins adds press, cut, clean and spin (beats) and size (turns).
 */
export function summariseTransition(r, lesson) {
  const bands = lesson.bands;
  const stats = [];
  const add = (key, label, value, target, distance, unit, [good, close], extra = {}) => stats.push({ key, label, value, target, distance, unit, rating: band(distance, good, close), ...extra });
  const move = (key) => r.moves.find((m) => m.key === key);
  const paired = new Set(lesson.pairs.flatMap((p) => [p.out, p.in]));

  for (const m of r.moves) {
    if (paired.has(m.key)) continue;
    const spec = lesson.moves.find((x) => x.key === m.key);
    const timing = spec.quick ? bands.swap : bands.ramp;
    if (!m.done) {
      add(`${m.key}Timing`, m.label, m.touched ? `got ${Math.round(m.reached * 100)}% of the way` : "not moved", spec.target, Infinity, "beats", timing, { missing: true, move: m.key });
      continue;
    }
    add(`${m.key}Timing`, m.label, whenText(m.halfOffset, timing[0]), spec.target, Math.abs(m.halfOffset), "beats", timing, { move: m.key });
  }
  for (const p of r.pairs) {
    const spec = lesson.pairs.find((x) => x.key === p.key);
    const a = move(spec.out);
    const b = move(spec.in);
    if (!a.done || !b.done) {
      const which = [a, b].filter((m) => !m.done).map((m) => m.label.toLowerCase());
      add(`${p.key}Timing`, p.label, `${which.join(" and ")}: not done`, spec.target, Infinity, "beats", bands.swap, { missing: true, move: !a.done ? a.key : b.key });
      continue;
    }
    add(`${p.key}Timing`, p.label, whenText(p.offset, bands.swap[0]), spec.target, Math.abs(p.offset), "beats", bands.swap);
    const o = p.overlap;
    const overlapText = Math.abs(o) <= bands.swap[0] ? "together" : o > 0 ? `both in for ${beatsText(o)}` : `neither in for ${beatsText(o)}`;
    add(`${p.key}Overlap`, `${p.label}: together`, overlapText, "at the same moment", Math.abs(o), "beats", bands.swap, { counts: false });
  }
  for (const m of r.moves) {
    if (paired.has(m.key) || m.length === null || lesson.moves.find((x) => x.key === m.key).quick) continue;
    const share = m.length / m.idealLength;
    const off = Math.abs(share - 1);
    const value = off <= bands.length[0] ? `${lengthText(m.length)}, about right` : `${lengthText(m.length)}, ${share > 1 ? "slow" : "quick"}`;
    add(`${m.key}Length`, `${m.label}: length`, value, `about ${lengthText(m.idealLength)}`, off, "share", bands.length, { counts: false });
  }
  eventStats(r, lesson, add);

  const counted = stats.filter((s) => s.counts !== false);
  const complete = counted.every((s) => !s.missing && s.rating <= 1);

  // The swap is the new skill in a blend, so it is coached first; then the order of the take.
  const events = [...(r.presses ?? []), ...(r.cuts ?? []), ...(r.spins ?? [])];
  const known = [...lesson.pairs.flatMap((p) => [`${p.key}Timing`, `${p.key}Overlap`]), ...lesson.moves.map((m) => `${m.key}Timing`), ...lesson.moves.map((m) => `${m.key}Length`)];
  // Presses, cuts and spins are the new skill where there are any, so they come before all of that, as added.
  const order = [...stats.map((s) => s.key).filter((k) => !known.includes(k)), ...known];
  const ranked = [...stats].sort((a, b) => (b.missing ? 3 : b.rating) - (a.missing ? 3 : a.rating) || order.indexOf(a.key) - order.indexOf(b.key));
  const worst = ranked[0];
  let focus;
  // Something was heard from the deck, if only a paddle or the crossfader in the wrong place, or the wrong deck's button.
  const heard = r.moves.some((m) => m.touched) || events.some((e) => e.touched || e.done || e.otherDeck || e.alreadyOn || e.alreadyOver);
  if (!heard) {
    focus = "Nothing came through from the mixer. Check that the picture moves when you move a fader, and that the decks are the right way round.";
  } else if (worst?.say && (worst.missing || worst.rating > 0)) {
    focus = worst.say;
  } else if (!worst || (worst.rating === 0 && !worst.missing)) {
    focus = lesson.nextStep;
  } else if (worst.missing) {
    const m = move(worst.move);
    const spec = lesson.moves.find((x) => x.key === m.key);
    if (m.alreadyThere) focus = spec.advice.alreadyThere;
    else if (!m.touched) focus = spec.advice.notMoved;
    else focus = spec.advice.notFinished;
  } else {
    const advice = lesson.advice[worst.key.replace(/(Timing|Overlap|Length)$/, "")] ?? {};
    const kind = worst.key.match(/(Timing|Overlap|Length)$/)[1];
    if (kind === "Timing") {
      const m = move(worst.move ?? "");
      const p = r.pairs.find((x) => `${x.key}Timing` === worst.key);
      const offset = m ? m.halfOffset : p.offset;
      focus = m?.alreadyThere ? lesson.moves.find((x) => x.key === m.key).advice.alreadyThere : offset > 0 ? advice.late : advice.early;
    } else if (kind === "Overlap") {
      focus = r.pairs.find((x) => `${x.key}Overlap` === worst.key).overlap > 0 ? advice.together : advice.gap;
    } else {
      const m = r.moves.find((x) => `${x.key}Length` === worst.key);
      focus = m.length > m.idealLength ? advice.slow : advice.quick;
    }
  }

  const made = r.moves.filter((m) => m.done).length + events.filter((e) => e.done).length;
  const headline = complete
    ? "Complete: every move landed close to the example."
    : made === 0 && !(events.length && heard)
      ? "Nothing moved on the mixer during that take."
      : `${made} of ${r.moves.length + events.length} moves made${counted.some((s) => !s.missing && s.rating === 2) ? ", and some were far from the example" : ""}.`;
  return { complete, headline, focus, stats };
}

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
 * page decides which deck is which.
 *
 * No DOM, MIDI or audio here, so check-engine.js can test it and the lessons
 * can move into the app as they stand.
 */

/** Where an EQ knob's centre detent sits: the map says it sends 64 of 127. */
export const EQ_CENTRE = 64 / 127;

/** A move counts as started, half done and done at these shares of the way. */
const STARTED = 0.15;
const HALF = 0.5;
const DONE = 0.8;

const ROLES = ["out", "in"];
const CONTROLS = ["fader", "low", "mid", "high", "filter"];

/** The control id in rane-one-map.json for a role on a page where `outChannel` is going out. */
export function controlFor(laneKey, outChannel) {
  const [role, control] = laneKey.split(".");
  const ch = role === "out" ? outChannel : 3 - outChannel;
  return `ch${ch}.${control}`;
}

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
 */
export function defineTransition(spec) {
  const beats = spec.bars * 4;
  for (const [key, keys] of Object.entries(spec.lanes)) {
    const [role, control] = key.split(".");
    if (!ROLES.includes(role) || !CONTROLS.includes(control)) throw new Error(`Unknown lane "${key}"`);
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
    /** The step to show as current at a beat: from a bar before its moves until a beat after. -1 between them. */
    stepAt: (beat) => {
      let current = -1;
      spec.steps.forEach((s, i) => {
        if (s.during && beat >= s.during[0] - 4 && beat < s.during[1] + 1) current = i;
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
 * Score one take.
 *
 * @param lanes   { laneKey: [{ beat, value }] } what the player's controls did, value 0 to 1
 * @param lesson  from defineTransition
 * @param bpm     the tempo of the take
 *
 * For each move: the beat it started, was half done and was done, each
 * relative to the example, and how far it got. A move is looked for from
 * halfway since the previous move on its lane to halfway to the next, so two
 * moves on one fader do not steal each other's crossings.
 */
export function scoreTransition(lanes, lesson, bpm) {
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
  return { lesson: lesson.id, bpm, moves, pairs };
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

/**
 * What the player sees for a take: whether it counts, a few numbers with how
 * near each is to the example, and one thing to work on.
 *
 * Close enough is the bar: a take is complete when every move was made and
 * each landed within its "close" band. Lengths and the swap's overlap are
 * shown and coached, but they do not hold a take back.
 *
 * bands: { ramp: [good, close], swap: [good, close], length: [good, close] }
 * in beats, beats and share of the example's length.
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
    if (!m.done) {
      add(`${m.key}Timing`, m.label, m.touched ? `got ${Math.round(m.reached * 100)}% of the way` : "not moved", spec.target, Infinity, "beats", bands.ramp, { missing: true, move: m.key });
      continue;
    }
    add(`${m.key}Timing`, m.label, whenText(m.halfOffset, bands.ramp[0]), spec.target, Math.abs(m.halfOffset), "beats", bands.ramp, { move: m.key });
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
    if (paired.has(m.key) || m.length === null) continue;
    const share = m.length / m.idealLength;
    const off = Math.abs(share - 1);
    const value = off <= bands.length[0] ? `${lengthText(m.length)}, about right` : `${lengthText(m.length)}, ${share > 1 ? "slow" : "quick"}`;
    add(`${m.key}Length`, `${m.label}: length`, value, `about ${lengthText(m.idealLength)}`, off, "share", bands.length, { counts: false });
  }

  const counted = stats.filter((s) => s.counts !== false);
  const complete = counted.every((s) => !s.missing && s.rating <= 1);

  // The swap is the new skill in a blend, so it is coached first; then the order of the take.
  const order = [...lesson.pairs.flatMap((p) => [`${p.key}Timing`, `${p.key}Overlap`]), ...lesson.moves.map((m) => `${m.key}Timing`), ...lesson.moves.map((m) => `${m.key}Length`)];
  const ranked = [...stats].sort((a, b) => (b.missing ? 3 : b.rating) - (a.missing ? 3 : a.rating) || order.indexOf(a.key) - order.indexOf(b.key));
  const worst = ranked[0];
  let focus;
  if (r.moves.every((m) => !m.touched)) {
    focus = "Nothing came through from the mixer. Check that the picture moves when you move a fader, and that the decks are the right way round.";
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

  const made = r.moves.filter((m) => m.done).length;
  const headline = complete
    ? "Complete: every move landed close to the example."
    : made === 0
      ? "Nothing moved on the mixer during that take."
      : `${made} of ${r.moves.length} moves made${counted.some((s) => !s.missing && s.rating === 2) ? ", and some were far from the example" : ""}.`;
  return { complete, headline, focus, stats };
}

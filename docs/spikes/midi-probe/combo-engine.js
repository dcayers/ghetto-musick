/* global URLSearchParams */
/**
 * The maths for the lessons that join skills together (lesson group 5):
 *
 *   routines  scratches one after another over 4 to 8 bars
 *   chains    transitions one after another, the channels swapping roles
 *   recipes   a FlowGraph transition's technique, length and tempo made into a lesson
 *
 * Every scratch and transition is still scored by its own engine, through its
 * public functions: this file decides where each one starts and stops, hands
 * its engine that piece of the take, and works out what the pieces say
 * together. No DOM, MIDI or audio here.
 */
import { FADER_STATS, defineLesson, faderTimeline, findTurnarounds, scoreAttempt, summarise } from "./scratch-engine.js";
import { EQ_CENTRE, defineTransition, scoreTransition, summariseTransition } from "./transition-engine.js";

const BEATS_PER_BAR = 4;
const PHRASE_BEATS = 16; // four bars, as the transition lessons count a phrase
/** The share of a part that has to be there, the same as a scratch lesson's own rule for a complete take. */
const ENOUGH = 0.75;

const band = (distance, good, close) => (distance <= good ? 0 : distance <= close ? 1 : 2);
const divides = (cycle, beats) => Math.abs(beats / cycle - Math.round(beats / cycle)) < 1e-9;
const capital = (s) => s[0].toUpperCase() + s.slice(1);
const listText = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const word = (n) => WORDS[n] ?? String(n);
const withA = (name) => `${/^[aeiou]/.test(name) ? "An" : "A"} ${name}`;
const plural = (n, unit) => `${n} ${unit}${n === 1 ? "" : "s"}`;
const quarterBeats = (b) => plural(Math.round(Math.abs(b) * 4) / 4, "beat");
/** A lead the way a DJ counts it: bars once it is a bar or more. */
const leadText = (b) => (b < BEATS_PER_BAR ? quarterBeats(Math.min(b, BEATS_PER_BAR - 0.25)) : plural(Math.floor(b / 2) / 2, "bar"));

/** "bar 3" or "bars 1 to 4", from beats that start and end on bar lines. */
const barsText = (from, to) => {
  const a = from / BEATS_PER_BAR + 1;
  const b = to / BEATS_PER_BAR;
  return a >= b ? `bar ${a}` : `bars ${a} to ${b}`;
};

/** The value a control held at a beat: [{ beat, value }] in time order, or null before anything is known. */
function heldAt(samples, beat) {
  let v = null;
  for (const s of samples) {
    if (s.beat > beat) break;
    v = s.value;
  }
  return v;
}

// ================================================================ scratch routines

/** What the record hand does, from the lesson's own data. */
function recordHand(lesson) {
  const cycle = lesson.record.cycle;
  const torn = (kind) => lesson.strokeParts?.[kind]?.length;
  if (cycle === 1 && torn("low") && !torn("high")) return "push on each click, then pull back in two equal parts with a short stop between them";
  if (cycle === 1) return "push on each click and pull back halfway to the next";
  if (cycle === 2) return "push slowly over one whole click and pull back over the next";
  if (cycle < 1) return `push and pull ${word(Math.round(1 / cycle))} times to each click`;
  return `one push and pull over every ${word(cycle)} clicks`;
}

/** What the fader hand does, from the lesson's own data. */
function faderHand(lesson) {
  if (!lesson.fader) return "leave the crossfader open";
  const { style, rest } = lesson.fader;
  if (style === "cuts") {
    const silentPull = lesson.strokeExpect.low && !lesson.strokeExpect.low.heard;
    return silentPull ? "shut the crossfader as each push ends, and open it for the next push" : "shut the crossfader just before each turn, and open it as the next stroke starts";
  }
  if (style === "taps") return "rest the crossfader shut and tap it open on each beat and halfway between";
  if (style === "clicks") {
    const strokes = lesson.turnarounds().filter((t) => t.beat < lesson.fader.cycle).length;
    const clicks = Math.round((lesson.fader.open.length - 1) / strokes);
    return clicks === 1 ? "click the crossfader shut once in the middle of each stroke" : `click the crossfader shut ${word(clicks)} times inside each stroke, evenly spaced`;
  }
  if (style === "rounds") return "click the crossfader shut once in the middle of each stroke, without letting the record stop at the turns";
  if (style === "bursts") return "rest the crossfader shut and roll your fingers across it as each stroke starts, for three or four quick taps";
  return rest === "shut" ? "rest the crossfader shut" : "rest the crossfader open";
}

/**
 * Why a scratch lesson cannot be a part of a routine, `beats` long. Empty
 * when it can. This is the list of what a new scratch needs.
 */
export function partProblems(lesson, beats) {
  if (!lesson) return ["there is no lesson with that id"];
  const out = [];
  const keys = lesson.record?.keys ?? [];
  if (!keys.length) return [`${lesson.name} does not say how the record moves`];
  if (keys[0][0] !== 0 || keys[0][1] !== 0 || keys[keys.length - 1][1] !== 0) out.push("the record has to start and end each cycle where it began, so the next part can follow on");
  const first = lesson.turnarounds()[0];
  if (!first || first.kind !== "low" || first.beat !== 0) out.push("it has to start with a push on the first beat");
  if (!divides(lesson.record.cycle, beats)) out.push(`its record movement takes ${lesson.record.cycle} beats, which does not fit ${beats} beats`);
  if (lesson.fader && !divides(lesson.fader.cycle, beats)) out.push(`its fader pattern takes ${lesson.fader.cycle} beats, which does not fit ${beats} beats`);
  if (lesson.fader && !FADER_STATS[lesson.fader.style]) out.push(`its fader style "${lesson.fader.style}" is not one the scratch engine scores`);
  return out;
}

/** A scratch lesson cut to `beats`. What it asks of a stroke is measured on the full lesson, so a short part asks the same. */
function atLength(source, beats) {
  const lesson = defineLesson({ ...source, beats });
  if (source.fader) Object.assign(lesson, { strokeExpect: source.strokeExpect, faderTargets: source.faderTargets });
  return lesson;
}

/**
 * Build a routine: { id, name, parts: [{ lesson: "chirp", bars: 1 }, ...] }.
 * @param lookup  id -> scratch lesson (lessonById)
 */
export function defineRoutine(spec, lookup) {
  let start = 0;
  const parts = spec.parts.map(({ lesson: id, bars }, index) => {
    const source = lookup(id);
    const beats = bars * BEATS_PER_BAR;
    const problems = partProblems(source, beats);
    if (problems.length) throw new Error(`Routine "${spec.id}", part ${index + 1} (${id}): ${problems.join("; ")}`);
    const part = { index, id, name: source.name, source, lesson: atLength(source, beats), bars, beats, start, end: start + beats };
    start = part.end;
    return part;
  });
  const beats = start;
  const partAt = (beat) => parts.find((p) => beat < p.end) ?? parts[parts.length - 1];
  const usesFader = parts.some((p) => p.lesson.fader);

  // Every stretch the example's crossfader is open, joined up where one part runs into the next.
  const open = [];
  for (const p of parts) {
    const { fader } = p.lesson;
    for (let c = 0; c < p.beats; c += fader?.cycle ?? p.beats) {
      for (const [from, to] of fader?.open ?? [[0, p.beats]]) {
        const last = open[open.length - 1];
        if (last && Math.abs(last[1] - (p.start + c + from)) < 1e-9) last[1] = p.start + c + to;
        else open.push([p.start + c + from, p.start + c + to]);
      }
    }
  }

  const restsShut = parts[0].lesson.fader?.rest === "shut";
  const steps = [{ text: "Check that the channel fader for this deck is up.", targets: [{ part: "channelFader", at: 1, within: 0.15, hint: "Push the channel fader up." }] }];
  if (restsShut) steps.push({ text: "Start with the crossfader shut: all the way to the end where this deck is silent.", targets: [{ part: "mixer.crossfader", at: "faderShut", hint: "Push the crossfader all the way to the end where this deck is silent." }] });
  else if (usesFader) steps.push({ text: "Rest the crossfader open, just inside the point where the sound starts, so it is in reach when the fader hand joins in.", targets: [{ part: "mixer.crossfader", at: "faderRest", within: 0.1, hint: "Rest the crossfader on the tick, just inside where the sound starts." }] });
  else steps.push({ text: "Leave the crossfader open. The middle is fine.", targets: [{ part: "mixer.crossfader", at: 0.5, within: 0.4, hint: "Slide the crossfader towards the middle." }] });
  for (const p of parts) steps.push({ text: `${capital(barsText(p.start, p.end))}: ${p.name.toLowerCase()}. Record hand: ${recordHand(p.lesson)}. Fader hand: ${faderHand(p.lesson)}.`, part: p.index });

  return {
    ...spec,
    kind: "routine",
    parts,
    beats,
    bars: beats / BEATS_PER_BAR,
    usesFader,
    steps,
    partAt,
    /** Where the record is, in degrees from the start of the part. Every part ends where it began, so this never jumps. */
    position: (beat) => (beat < 0 || beat >= beats ? 0 : partAt(beat).lesson.position(beat - partAt(beat).start)),
    velocity: (beat) => (beat < 0 || beat >= beats ? 0 : partAt(beat).lesson.velocity(beat - partAt(beat).start)),
    faderOpen: (beat) => (beat < 0 ? !restsShut : open.some(([from, to]) => beat >= from && beat < to)),
    /** [[from, to], ...]: every stretch the example's crossfader is open. */
    faderStretches: open,
  };
}

/**
 * The piece of a recording that belongs to [from, to), on that piece's own
 * clock. A hand that runs early or late turns the record a little before or
 * after the bar line, so the cut is made at the player's own turn nearest it:
 * the end of one part's last pull never lands in the next part.
 */
function recordPiece(samples, lows, from, to, { first, last }) {
  const cut = (beat) => {
    const near = lows.reduce((best, t) => (best === null || Math.abs(t.beat - beat) < Math.abs(best.beat - beat) ? t : best), null);
    return near && Math.abs(near.beat - beat) < 0.45 ? near.beat : beat;
  };
  const a = first ? -Infinity : cut(from);
  const b = last ? Infinity : cut(to);
  const inside = samples.filter((s) => s.beat >= a && s.beat <= b);
  // A part is measured from where the record was when it began, so an earlier part's drift is not blamed on it.
  const zero = first || !inside.length ? 0 : inside[0].deg;
  return inside.map((s) => ({ beat: s.beat - from, deg: s.deg - zero }));
}

const LEAD = 0.3; // beats either side of a part that its fader is still read, as a lesson's take runs on
function faderPiece(samples, lesson, from, to, { first, last }, cal) {
  const inside = samples.filter((s) => (first || s.beat > from - LEAD) && (last || s.beat <= to + LEAD)).map((s) => ({ beat: s.beat - from, value: s.value }));
  if (first) return inside;
  const before = heldAt(samples, from - LEAD);
  const piece = before === null ? inside : [{ beat: -LEAD, value: before }, ...inside];
  if (!piece.length || lesson.fader?.style !== "taps") return piece;
  // Taps start from a shut fader, but the part before may leave it open: then the first tap starts at the join.
  const timeline = faderTimeline(piece, cal);
  const openThrough = timeline.openAt(0) && !timeline.changes.some((c) => c.beat <= 0);
  if (!openThrough) return piece;
  return [{ beat: -LEAD, value: cal.closedEnd }, { beat: 0, value: heldAt(piece, 0) ?? piece[0].value }, ...piece.filter((s) => s.beat > 0)];
}

/** How much of a stretch of beats the fader was open, 0 to 1. */
function openShare(samples, cal, beats) {
  const timeline = faderTimeline(samples, cal);
  const edges = [0, ...timeline.changes.map((c) => c.beat).filter((b) => b > 0 && b < beats), beats];
  let sum = 0;
  for (let i = 0; i + 1 < edges.length; i++) if (timeline.openAt((edges[i] + edges[i + 1]) / 2)) sum += edges[i + 1] - edges[i];
  return sum / beats;
}

function scorePiece(take, source, from, beats, ends, routine) {
  const lesson = beats === source.beats ? source : atLength(source, beats);
  const fader = faderPiece(take.fader, lesson, from, from + beats, ends, take.cal);
  const result = scoreAttempt(recordPiece(take.samples, take.lows, from, from + beats, ends), lesson, take.beatMs, { samples: fader, cal: take.cal });
  // "You pulled back first" is about the start of a take, not of a later part.
  if (!ends.first) result.pulledBackFirst = false;
  const f = result.fader;
  // A part with no fader work still has to be heard, once another part has the hand on the fader.
  const heard = !lesson.fader && routine.usesFader && fader.length ? openShare(fader, take.cal, beats) : null;
  const share = Math.min(result.matched / result.expected, f ? Math.max(0, f.right - (f.extra ?? 0)) / f.expected : 1, heard ?? 1);
  return { result, heard, share };
}

/** How long the start of a part is looked at on its own: at least two beats, and whole cycles. */
function openingBeats(part) {
  const { record, fader } = part.lesson;
  for (let b = 2; b <= part.beats / 2; b++) if (divides(record.cycle, b) && divides(fader?.cycle ?? 1, b)) return b;
  return null;
}

/**
 * Score a take of a routine.
 *
 * @param samples  [{ beat, deg }] the record, on the routine's clock
 * @param fader    { samples: [{ beat, value }], cal }, as scoreAttempt takes it
 *
 * Each part is scored by the scratch engine as that lesson. For each change,
 * `opening` and `after` are how much was right in the part's first beats and
 * in the rest of it: a part that only goes wrong at the start is a change to
 * work on, not a scratch to work on.
 */
export function scoreRoutine(samples, routine, beatMs, fader) {
  const made = findTurnarounds(samples);
  const take = { samples, lows: made.filter((t) => t.kind === "low"), fader: fader.samples, cal: fader.cal, beatMs };
  const count = routine.parts.length;
  const parts = routine.parts.map((p, i) => ({ id: p.id, ...scorePiece(take, p.lesson, p.start, p.beats, { first: i === 0, last: i === count - 1 }, routine) }));
  const changes = routine.parts.slice(1).map((p) => {
    const turn = take.lows.reduce((best, t) => (best === null || Math.abs(t.beat - p.start) < Math.abs(best.beat - p.start) ? t : best), null);
    const n = openingBeats(p);
    return {
      to: p.index,
      offsetMs: turn && Math.abs(turn.beat - p.start) < 0.45 ? (turn.beat - p.start) * beatMs : null,
      openingBeats: n,
      opening: n === null ? null : scorePiece(take, p.lesson, p.start, n, { first: false, last: false }, routine).share,
      after: n === null ? null : scorePiece(take, p.lesson, p.start + n, p.beats - n, { first: false, last: p.index === count - 1 }, routine).share,
    };
  });
  return { routine: routine.id, bpm: 60000 / beatMs, played: made.length >= 2, parts, changes };
}

/**
 * A short part has fewer strokes than the full lesson, so three missed out of
 * eight is worse than three out of sixteen. This is the same result with its
 * counts brought up to the full lesson's length, for the ratings. Only totals
 * over the take grow with its length: times, places and what is asked of one
 * stroke stay as they are.
 */
const NOT_TOTALS = /(Ms|Place|Share)$|^(clicksWanted|clickGapOff|fewest|most|tapsEach)$/;
function atFullLength(result, factor) {
  const scale = (o, keep) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" && !keep(k) ? v * factor : v]));
  const out = { ...result, matched: result.matched * factor, expected: result.expected * factor };
  if (result.fader) out.fader = scale(result.fader, (k) => NOT_TOTALS.test(k));
  return out;
}

/** What one part's own lesson says about it, with its ratings fair to its length. */
function summarisePart(scored, part) {
  const sum = summarise(scored.result);
  const factor = part.source.beats / part.beats;
  if (factor !== 1 && sum.stats.length) {
    const judged = summarise(atFullLength(scored.result, factor));
    sum.stats = sum.stats.map((s, i) => ({ ...s, rating: judged.stats[i].rating }));
    // Which number is furthest off comes from the fair ratings; any count in the words comes from the take.
    if (!/^Only /.test(judged.focus)) sum.focus = judged.focus.replace(/there were [\d.]+ taps/, `there were ${scored.result.fader?.extra} taps`).replace(/longest run was \d+(\.\d+)?/, `longest run was ${scored.result.fader?.longestRun}`);
  }
  if (scored.heard !== null && scored.heard < 0.95) {
    const off = 1 - scored.heard;
    sum.stats.unshift({ key: "heard", label: "Fader open", value: `${Math.round(scored.heard * 100)}% of the part`, target: "the whole part", distance: off * 100, unit: "%", rating: band(off, 0.1, 1 - ENOUGH) });
    if (scored.heard < ENOUGH) {
      sum.complete = false;
      sum.focus = "The crossfader was shut for some of it, so it could not be heard. Open the fader and leave it open for this part.";
    }
  }
  if (!sum.stats.length) sum.focus = "The record hardly moved in this part. Keep going through the change, even if it is rough.";
  return sum;
}

/** What the player sees for a routine: the parts, the changes between them, and one thing to work on. */
export function summariseRoutine(r, routine) {
  const parts = r.parts.map((scored, i) => ({ ...summarisePart(scored, routine.parts[i]), share: scored.share, part: routine.parts[i] }));
  const changes = r.changes.map((c) => {
    const next = routine.parts[c.to];
    const prev = routine.parts[c.to - 1];
    // A hand that is late all along is not late at the change, so the part before counts too.
    const usual = r.parts[c.to - 1].result.meanOffsetMs ?? 0;
    const off = c.offsetMs === null ? null : Math.min(Math.abs(c.offsetMs), Math.abs(c.offsetMs - usual));
    const slowStart = c.opening !== null && c.opening < ENOUGH && c.after >= ENOUGH;
    const when = c.offsetMs === null ? "no turn near the bar line" : Math.abs(c.offsetMs) <= 30 ? "on the click" : `${Math.round(Math.abs(c.offsetMs) / 5) * 5} ms ${c.offsetMs > 0 ? "late" : "early"}`;
    return {
      ...c,
      next,
      prev,
      slowStart,
      label: `${prev.name} to ${next.name.toLowerCase()}`,
      value: slowStart ? `${when}; settled in after ${word(c.openingBeats)} beats` : when,
      distance: off,
      rating: slowStart || off === null ? 2 : band(off, 40, 120),
    };
  });

  const worstRating = (p) => Math.max(0, ...p.stats.map((s) => s.rating));
  const candidates = [];
  parts.forEach((p, i) => {
    const change = changes[i - 1];
    if (!p.complete) candidates.push({ rank: 4 - p.share, kind: change?.slowStart ? "change" : "part", index: i });
    else {
      candidates.push({ rank: worstRating(p), kind: "part", index: i });
      if (change) candidates.push({ rank: change.slowStart ? 2.5 : change.offsetMs === null ? 0 : change.rating === 2 ? 2.2 : change.rating * 0.9, kind: "change", index: i });
    }
  });
  const worst = candidates.reduce((a, b) => (b.rank > a.rank ? b : a));

  let focus;
  if (!r.played) focus = "Check the deck picker matches the deck you used, then try again.";
  else if (worst.rank === 0) focus = routine.nextStep;
  else {
    const p = parts[worst.index];
    const bars = barsText(p.part.start, p.part.end);
    if (worst.kind === "part") focus = `The ${p.part.name.toLowerCase()} part (${bars}). ${p.focus}`;
    else {
      const c = changes[worst.index - 1];
      const at = `bar ${p.part.start / BEATS_PER_BAR + 1}`;
      const why = c.slowStart
        ? `The ${p.part.name.toLowerCase()} was there once you settled in, but not in its first ${word(c.openingBeats)} beats.`
        : c.offsetMs > 0
          ? "The change came late."
          : "The change came early.";
      const differs = [];
      if (JSON.stringify(c.prev.lesson.record) !== JSON.stringify(c.next.lesson.record)) differs.push(`Record hand: ${recordHand(c.next.lesson)}.`);
      if (faderHand(c.prev.lesson) !== faderHand(c.next.lesson)) differs.push(`Fader hand: ${faderHand(c.next.lesson)}.`);
      focus = `The change from ${c.prev.name.toLowerCase()} to ${c.next.name.toLowerCase()} (${at}). ${why} From the first beat of ${at}, ${differs.length ? "change over at once" : "keep the record moving"}. ${differs.join(" ")}${differs.length ? " " : ""}Practise just the two beats either side of the change.`;
    }
  }

  const there = parts.filter((p) => p.complete).length;
  const complete = r.played && there === parts.length;
  const main = (p) => {
    const s = p.stats[0];
    return s ? s.value : "not played";
  };
  return {
    complete,
    headline: !r.played ? "No scratch came through." : complete ? "Complete: every part of the routine was there." : `${there} of ${parts.length} parts there.`,
    focus,
    worst: r.played && worst.rank > 0 ? { kind: worst.kind, index: worst.index } : null,
    sections: [
      ...parts.map((p) => ({ title: `${p.part.name} · ${barsText(p.part.start, p.part.end)}`, complete: p.complete, stats: p.stats })),
      { title: "Changes", complete: changes.every((c) => c.rating < 2), stats: changes.map((c) => ({ key: `change${c.to}`, label: c.label, value: c.value, target: "on the click, right from the first beat", distance: c.distance, unit: "ms", rating: c.rating })) },
    ].filter((s) => s.title !== "Changes" || s.stats.length),
    /** One cell for each part and each change, for the table of takes. */
    columns: parts.flatMap((p, i) => {
      const c = changes[i - 1];
      const cells = c ? [{ key: `change${i}`, label: `into ${c.next.name.toLowerCase()}`, value: c.value, rating: c.rating, distance: c.distance, unit: "ms" }] : [];
      return [...cells, { key: `part${i}`, label: p.part.name, value: main(p), rating: p.complete ? Math.min(1, worstRating(p)) : 2, distance: (1 - p.share) * 100, unit: "%" }];
    }),
  };
}

// ================================================================ words for the mixer

const CONTROL_NAMES = { fader: "channel fader", low: "bass EQ", mid: "mid EQ", high: "high EQ", filter: "filter" };
const ROLE_NAMES = { out: "outgoing", in: "incoming" };
const near = (a, b) => Math.abs(a - b) < 0.02;

/** Where a control sits, in words: "at the middle", "all the way left". */
function placeText(control, at) {
  if (control === "fader") return near(at, 1) ? "all the way up" : near(at, 0) ? "all the way down" : `about ${Math.round(at * 100)}% up`;
  return near(at, 0) ? "all the way left" : near(at, 1) ? "all the way right" : near(at, EQ_CENTRE) ? "at the middle" : `about ${Math.round(at * 100)}% round`;
}
/** The same place as somewhere to move to. */
const goalText = (control, at) => placeText(control, at).replace(/^at /, "to ").replace(/^about /, "to about ");
const verbFor = (control) => (control === "fader" ? "slide" : "turn");

// ================================================================ transitions in a row

/** How near a control has to be to count as ready, the same as the transition lessons' own setup steps. */
const readyWithin = (control, at) => (control === "fader" && at > 0.5 ? 0.2 : 0.08);
const READY_EARLY = 4; // beats: ready a bar before the next transition is on target
const TAIL = 0.3; // beats a transition's take runs on, as on its own page

const swapRole = (key) => (key.startsWith("out.") ? `in.${key.slice(4)}` : `out.${key.slice(3)}`);

/**
 * Build a chain: { id, name, legs: ["blend", "filter-sweep"], gapBars: 8 }.
 *
 * Lanes keep one name all the way through, by their part in the FIRST
 * transition: "out.low" is the bass EQ of the channel that goes out first,
 * even once that channel is the one coming in. So controlFor() works as it
 * does for one transition. leg.key(laneKey) turns a name into the leg's own.
 *
 * A control a transition does not use still matters: a bass EQ the first one
 * left all the way down has to be back at the middle, or the next track has
 * no bass. So between transitions every control either of them uses has a
 * place to be in.
 *
 * @param lookup  id -> transition lesson (transitionById); a leg can also be a lesson itself
 */
export function defineChain(spec, lookup = () => null) {
  const gapBeats = (spec.gapBars ?? 0) * BEATS_PER_BAR;
  let at = 0;
  const legs = spec.legs.map((leg, index) => {
    const lesson = typeof leg === "string" ? lookup(leg) : leg;
    if (!lesson) throw new Error(`Chain "${spec.id}": there is no transition lesson "${leg}"`);
    const needs = ownPageNeeds(lesson);
    if (needs.length) throw new Error(`Chain "${spec.id}": the ${lesson.name.toLowerCase()} uses ${listText(needs)}, which only its own page follows`);
    const key = index % 2 ? swapRole : (k) => k;
    const start = at;
    at += lesson.beats + gapBeats;
    return { index, lesson, start, end: start + lesson.beats, key };
  });
  const beats = at - gapBeats;
  const laneKeys = [...new Set(legs.flatMap((l) => l.lesson.laneKeys.map(l.key)))];

  /** Where a lane rests before a leg: the lesson's own start, or out of the way if the lesson does not use it. */
  const wanted = (leg, lane) => {
    const own = leg.key(lane);
    if (leg.lesson.laneKeys.includes(own)) return leg.lesson.startAt(own);
    const [role, control] = own.split(".");
    return control === "fader" ? (role === "out" ? 1 : 0) : EQ_CENTRE;
  };
  const left = (leg, lane) => (leg.lesson.laneKeys.includes(leg.key(lane)) ? leg.lesson.at(leg.key(lane), leg.lesson.beats) : wanted(leg, lane));

  const gaps = legs.slice(1).map((next, i) => {
    const prev = legs[i];
    const wants = laneKeys.map((lane) => {
      const to = wanted(next, lane);
      const control = lane.split(".")[1];
      return { lane, own: next.key(lane), control, at: to, was: left(prev, lane), within: readyWithin(control, to), reset: Math.abs(left(prev, lane) - to) > readyWithin(control, to) };
    });
    // The example resets one control at a time, from a bar into the gap: two beats to turn it, two to find the next.
    const resets = wants.filter((w) => w.reset).map((w, n) => ({ ...w, during: [prev.end + 4 + n * 4, prev.end + 6 + n * 4] }));
    if (resets.length && resets[resets.length - 1].during[1] > next.start - READY_EARLY) throw new Error(`Chain "${spec.id}": ${spec.gapBars} bars is too short to reset ${plural(resets.length, "control")}`);
    return { index: i, from: prev.end, to: next.start, next, prev, wants, resets };
  });

  // The whole example as one long set of lanes, so the transition engine's own at() can read it.
  const lanes = {};
  for (const lane of laneKeys) {
    lanes[lane] = legs.flatMap((leg, i) => {
      const own = leg.key(lane);
      const played = leg.lesson.laneKeys.includes(own) ? leg.lesson.lanes[own].map(([b, v]) => [b + leg.start, v]) : [[leg.start, wanted(leg, lane)], [leg.end, wanted(leg, lane)]];
      const reset = gaps[i]?.resets.find((x) => x.lane === lane);
      return reset ? [...played, [reset.during[0], reset.was], [reset.during[1], reset.at]] : played;
    });
  }
  const example = defineTransition({ id: spec.id, bars: beats / BEATS_PER_BAR, lanes, moves: [], steps: [] });

  const chain = { ...spec, kind: "chain", legs, gaps, laneKeys, beats, bars: beats / BEATS_PER_BAR, at: example.at, startAt: example.startAt };
  /** Which piece a beat falls in: { leg } or { gap }, with the beat counted from its start. */
  chain.whereAt = (beat) => {
    for (const leg of legs) {
      if (beat < leg.end || leg === legs[legs.length - 1]) return beat < leg.start ? { gap: gaps[leg.index - 1], beat: beat - gaps[leg.index - 1].from } : { leg, beat: beat - leg.start };
    }
    return null;
  };
  chain.steps = chainSteps(chain);
  return chain;
}

/** The steps, in the order they happen. `during` is in the chain's beats. */
function chainSteps(chain) {
  const { legs, gaps } = chain;
  const several = legs.length > 1;
  const first = legs[0];
  const steps = first.lesson.steps.filter((s) => !s.during).map((s) => ({ ...s, group: "Before you start" }));
  const spare = chain.laneKeys.filter((k) => !first.lesson.laneKeys.includes(k));
  if (spare.length) {
    const kinds = [...new Set(spare.map((k) => k.split(".")[1]))];
    steps.push({
      group: "Before you start",
      text: `The first transition leaves these alone, so set them out of the way: ${listText(kinds.map((k) => `both ${CONTROL_NAMES[k]}s at the middle`))}.`,
      targets: spare.map((lane) => ({ lane, at: chain.startAt(lane), within: 0.08, hint: `Turn this ${CONTROL_NAMES[lane.split(".")[1]]} to the middle.` })),
    });
  }
  legs.forEach((leg, i) => {
    const group = several ? `${capital(ORDINALS[i])} transition: ${leg.lesson.name.toLowerCase()}, ${leg.lesson.bars} bars` : `The transition, ${leg.lesson.bars} bars`;
    for (const s of leg.lesson.steps) if (s.during) steps.push({ group, text: s.text, during: s.during.map((b) => b + leg.start), lead: 4 });
    const gap = gaps[i];
    if (!gap) return;
    const between = `In between, ${chain.gapBars} bars`;
    steps.push({ group: between, text: "The channels swap roles. The track that just came in is the one that goes out next, and the channel you just emptied takes the next track. In a real set you would load and cue that track now.", during: [gap.from, gap.from + 4], lead: 0 });
    if (!gap.resets.length) {
      steps.push({ group: between, text: `Nothing to turn back: the ${leg.lesson.name.toLowerCase()} leaves both channels just where the next one starts. Check them against the picture and leave them alone.`, during: [gap.from + 4, gap.to], lead: 0, targets: gapTargets(gap), gap: i });
    } else {
      // While the channel is silent these cannot be heard, which is why they belong in the gap.
      const by = (role) => gap.resets.filter((w) => w.own.startsWith(`${role}.`));
      const say = (role, who) => (by(role).length ? [`On ${who}, turn ${listText(by(role).map((w) => `the ${CONTROL_NAMES[w.control]} ${goalText(w.control, w.at)}`))}.`] : []);
      const silent = by("in").length && !by("out").length ? " Its fader is down, so nobody hears it." : "";
      steps.push({ group: between, text: `Get the mixer ready while the new track plays. ${[...say("in", "the channel coming in next"), ...say("out", "the channel going out next")].join(" ")}${silent}`, during: [gap.from + 4, gap.to], lead: 0, targets: gapTargets(gap), gap: i });
    }
  });
  return steps;
}
const ORDINALS = ["first", "second", "third", "fourth"];
const gapTargets = (gap) => gap.wants.map((w) => ({ lane: w.lane, at: w.at, within: w.within, hint: `${capital(verbFor(w.control))} the ${ROLE_NAMES[w.own.split(".")[0]]} ${CONTROL_NAMES[w.control]} ${goalText(w.control, w.at)}.` }));

/**
 * One leg's lanes, on its own clock and named by its own roles, as its page
 * would have recorded them. Turning a knob back before a transition is not
 * part of it, so each lane of a later leg starts from the last moment the
 * control rested at its starting place: what it did before that is the reset.
 */
function legLanes(lanes, chain, leg) {
  const out = {};
  const only = chain.legs.length === 1;
  for (const [lane, samples] of Object.entries(lanes)) {
    const own = leg.key(lane);
    if (!leg.lesson.laneKeys.includes(own)) continue;
    const mine = only ? samples : samples.filter((s) => s.beat <= leg.end + TAIL).map((s) => ({ ...s, beat: s.beat - leg.start }));
    if (leg.index === 0) {
      out[own] = mine;
      continue;
    }
    const move = leg.lesson.moves.filter((m) => m.lane === own).sort((a, b) => a.from - b.from)[0];
    const rest = leg.lesson.startAt(own);
    const slack = move ? 0.14 * Math.abs(move.toValue - move.fromValue) : 0.05;
    const until = Math.max(0, move?.from ?? 0);
    let from = -1;
    mine.forEach((s, i) => {
      if (s.beat <= until && Math.abs(s.value - rest) <= slack) from = i;
    });
    // Never rested there: start from wherever it was as this transition began.
    if (from === -1) from = mine.findLastIndex((s) => s.beat <= 0);
    out[own] = from === -1 ? mine : [{ beat: -4, value: mine[from].value, seed: true }, ...mine.slice(from + 1).filter((s) => s.beat > -4)];
  }
  return out;
}

/** Was the mixer ready when the next transition began, and how long before? */
function scoreGap(lanes, gap) {
  const items = gap.wants.map((w) => {
    const samples = lanes[w.lane] ?? [];
    const inPlace = (v) => v !== null && Math.abs(v - w.at) <= w.within;
    const now = heldAt(samples, gap.to);
    // Every stretch the control spent in its place, up to the start of the next transition.
    let since = null;
    let ready = null;
    for (const s of samples) {
      if (s.beat > gap.to) break;
      if (inPlace(s.value)) since ??= s.beat;
      else {
        // Leaving in the last bar is an early start on the transition, which that transition's own score covers.
        if (since !== null && s.beat > gap.to - 4) ready = since;
        since = null;
      }
    }
    ready = since ?? ready;
    const late = ready === null ? samples.find((s) => s.beat > gap.to && s.beat <= gap.to + PHRASE_BEATS && inPlace(s.value)) : null;
    return { lane: w.lane, reset: w.reset, seen: samples.length > 0, now, ready: ready !== null, readyFor: ready === null ? null : gap.to - Math.max(gap.from, ready), lateBy: late ? late.beat - gap.to : null };
  });
  return { items };
}

/** Score a take of a chain: each transition as its own lesson, and each gap for whether the mixer was ready. */
export function scoreChain(lanes, chain, bpm) {
  return { chain: chain.id, bpm, legs: chain.legs.map((leg) => scoreTransition(legLanes(lanes, chain, leg), leg.lesson, bpm)), gaps: chain.gaps.map((gap) => scoreGap(lanes, gap)) };
}

function summariseGap(scored, gap) {
  const items = scored.items.map((item, i) => ({ ...item, want: gap.wants[i] }));
  // A control that never reported cannot be judged, unless it was one to turn.
  const wrong = items.filter((x) => !x.ready && (x.seen || x.reset));
  const unseen = items.filter((x) => !x.seen && !x.reset);
  const resets = items.filter((x) => x.reset);
  const name = (x) => `${ROLE_NAMES[x.want.own.split(".")[0]]} ${CONTROL_NAMES[x.want.control]}`;
  const lead = resets.length ? Math.min(...resets.map((x) => x.readyFor ?? 0)) : gap.to - gap.from;
  const stats = [
    wrong.length
      ? { key: "ready", label: "Mixer ready", value: `not ready: ${listText(wrong.map(name))}`, target: "before the next transition starts", distance: Infinity, unit: "beats", rating: 2, missing: true }
      : { key: "ready", label: "Mixer ready", value: resets.length ? `${leadText(lead)} before` : "nothing to reset, and all in place", target: "a bar or more before", distance: Math.max(0, READY_EARLY - lead), unit: "beats", rating: lead >= READY_EARLY ? 0 : 1 },
    ...resets.map((x) => ({
      key: `reset-${x.lane}`,
      label: capital(name(x)),
      value: x.ready ? `ready ${leadText(x.readyFor)} before` : x.lateBy !== null ? `${quarterBeats(x.lateBy)} late` : x.now === null ? "not moved" : `still ${placeText(x.want.control, x.now)}`,
      target: goalText(x.want.control, x.want.at),
      distance: x.ready ? Math.max(0, READY_EARLY - x.readyFor) : (x.lateBy ?? Infinity),
      unit: "beats",
      rating: x.ready ? (x.readyFor >= READY_EARLY ? 0 : 1) : 2,
      missing: !x.ready && x.lateBy === null,
    })),
  ];
  let focus = null;
  if (wrong.length) {
    const x = wrong[0];
    const what = x.reset
      ? x.lateBy !== null
        ? `the ${name(x)} was not ${placeText(x.want.control, x.want.at)} until ${quarterBeats(x.lateBy)} in`
        : `the ${name(x)} was never put ${goalText(x.want.control, x.want.at).replace(/^to the/, "back to the")}`
      : `the ${name(x)} was ${placeText(x.want.control, x.now)}, and should have been ${placeText(x.want.control, x.want.at)}`;
    const all = wrong.length > 1 ? ` Then the ${listText(wrong.slice(1).map(name))}.` : "";
    focus = `The mixer was not ready for the next transition: ${what}. In the bars between, ${verbFor(x.want.control)} it ${goalText(x.want.control, x.want.at)}.${all}`;
  } else if (lead < READY_EARLY) focus = "The mixer was only just ready. Start turning things back as soon as the old track's fader is down.";
  return { ready: wrong.length === 0, missedReset: wrong.some((x) => x.reset), stats, focus, unseen: unseen.map(name), lead };
}

/** What the player sees for a chain: each transition, whether the mixer was ready, and one thing to work on. */
export function summariseChain(r, chain) {
  const several = chain.legs.length > 1;
  const legs = r.legs.map((result, i) => ({ ...summariseTransition(result, chain.legs[i].lesson), made: result.moves.filter((m) => m.done).length, touched: result.moves.some((m) => m.touched), moves: result.moves.length }));
  if (!several) {
    const only = legs[0];
    const stats = only.stats.filter((s) => s.missing || s.counts !== false);
    return { ...only, worst: stats.some((s) => s.missing || s.rating > 0) ? { kind: "leg", index: 0 } : null, sections: [{ title: null, complete: only.complete, stats: only.stats }], columns: stats.map((s) => ({ ...s, rating: s.missing ? 2 : s.rating })) };
  }
  const gaps = r.gaps.map((g, i) => summariseGap(g, chain.gaps[i]));
  const complete = legs.every((l) => l.complete) && gaps.every((g) => g.ready);
  const nothing = legs.every((l) => !l.touched);

  const worstRating = (l) => Math.max(0, ...l.stats.map((s) => (s.missing ? 3 : s.rating)));
  const say = (i) => `The ${ORDINALS[i]} transition (${chain.legs[i].lesson.name.toLowerCase()}). ${legs[i].focus}`;
  const badGap = gaps.findIndex((g) => !g.ready);
  const badLeg = legs.findIndex((l) => !l.complete);
  let focus;
  let worst = null;
  if (nothing) focus = "Nothing came through from the mixer. Check that the picture moves when you move a fader, and that the decks are the right way round.";
  else if (badGap !== -1 && legs[badGap].made > 0 && (gaps[badGap].missedReset || legs[badGap].complete)) {
    // Getting ready is the new skill here, and a mixer that is not ready spoils the transition after it, so it comes
    // first. Not so when the transition before left a control undone: then that is the thing to work on.
    focus = gaps[badGap].focus;
    worst = { kind: "gap", index: badGap };
  } else if (badLeg !== -1) {
    focus = say(badLeg);
    worst = { kind: "leg", index: badLeg };
  } else {
    const ranked = legs.map((l, i) => ({ i, rating: worstRating(l) })).reduce((a, b) => (b.rating > a.rating ? b : a));
    const late = gaps.findIndex((g) => g.focus);
    if (ranked.rating >= 2 || (ranked.rating === 1 && late === -1)) {
      focus = say(ranked.i);
      worst = { kind: "leg", index: ranked.i };
    } else if (late !== -1) {
      focus = gaps[late].focus;
      worst = { kind: "gap", index: late };
    } else focus = chain.nextStep;
  }

  const there = legs.filter((l) => l.complete).length;
  const headline = nothing
    ? "Nothing moved on the mixer during that take."
    : complete
      ? "Complete: both transitions landed close, and the mixer was ready in time."
      : `${there === 0 ? "Neither transition was" : there === legs.length ? "Both transitions were" : `The ${ORDINALS[legs.findIndex((l) => l.complete)]} transition was`} close enough, ${gaps.every((g) => g.ready) === there > 0 ? "and" : "but"} the mixer was ${gaps.every((g) => g.ready) ? "ready in time" : "not ready in time"}.`;
  const legSection = (l, i) => ({ title: `${capital(ORDINALS[i])} transition: ${chain.legs[i].lesson.name.toLowerCase()}`, complete: l.complete, stats: l.stats });
  const furthest = (l) => l.stats.filter((s) => s.counts !== false && !s.missing).reduce((a, b) => (!a || b.distance > a.distance ? b : a), null);
  const legCell = (l, i) => {
    const far = furthest(l);
    const done = l.made === l.moves;
    return { key: `leg${i}`, label: `${capital(ORDINALS[i])}: ${chain.legs[i].lesson.name.toLowerCase()}`, value: done ? (l.complete && worstRating(l) === 0 ? "all on target" : `furthest: ${far.label.toLowerCase()}, ${far.value}`) : `${l.made} of ${l.moves} moves`, rating: l.complete ? Math.min(1, worstRating(l)) : 2, distance: done ? far.distance : Infinity, unit: "beats" };
  };
  return {
    complete,
    headline,
    focus,
    worst,
    unseen: [...new Set(gaps.flatMap((g) => g.unseen))],
    sections: legs.flatMap((l, i) => [legSection(l, i), ...(gaps[i] ? [{ title: "In between", complete: gaps[i].ready, stats: gaps[i].stats }] : [])]),
    columns: legs.flatMap((l, i) => [legCell(l, i), ...(gaps[i] ? [{ ...gaps[i].stats[0], key: `ready${i}` }] : [])]),
  };
}

// ================================================================ a recipe from the player's own set

/** FlowGraph's techniques, as transitionTechniques in packages/contracts/src/graph.ts has them. */
export const TECHNIQUES = {
  blend: "blend",
  "long-blend": "long blend",
  cut: "cut",
  "echo-out": "echo out",
  "filter-sweep": "filter sweep",
  "loop-build": "loop build",
  "acapella-over": "acapella over",
  "genre-flip": "genre flip",
  "reverb-tail": "reverb tail",
  backspin: "backspin",
  custom: "custom",
};
const MAX_BARS = 128; // transitionBarsSchema
const TEMPOS = [60, 200]; // what a lesson is playable at; FlowGraph itself takes 20 to 300

/** A move this short is a swap: it happens on a beat, however long the transition is. */
const SWAP_BEATS = 2;
const isSwap = (m) => m.to - m.from <= SWAP_BEATS;

/** The coarsest line a beat sits on, so a move keeps to the same kind of place: a phrase, a bar or a beat. */
const grain = (beat) => [PHRASE_BEATS, BEATS_PER_BAR, 1].find((g) => divides(g, beat)) ?? 0.25;

/**
 * Where each beat of a lesson goes when it is made `bars` long.
 *
 * A fade's start and end move in proportion, to the nearest bar line. A swap
 * keeps its own length and moves to the nearest line of the kind it was on:
 * a bass swap on the first beat of a phrase stays on the first beat of one.
 * Everything between is spread evenly.
 *
 * Returns { map } or { problem }, in words the page can show.
 */
function planStretch(source, bars) {
  const beats = bars * BEATS_PER_BAR;
  const factor = beats / source.beats;
  const anchors = new Map([[0, 0], [source.beats, beats]]);
  const swaps = [];
  for (const m of source.moves) {
    if (isSwap(m)) {
      const g = grain(m.mid);
      const to = Math.round((m.mid * factor) / g) * g;
      if ((m.mid > 0 && to <= 0) || (m.mid < source.beats && to >= beats)) {
        const line = g === PHRASE_BEATS ? "the first beat of a four-bar phrase" : "the first beat of a bar";
        return { problem: `the ${swapName(source, m)} has to land on ${line}, with part of the transition on each side of it, and there is no room for that` };
      }
      anchors.set(m.mid, to);
      swaps.push({ ...m, to });
    } else {
      for (const b of [m.from, m.to]) if (!anchors.has(b)) anchors.set(b, Math.round((b * factor) / BEATS_PER_BAR) * BEATS_PER_BAR);
    }
  }
  const line = [...anchors].sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < line.length; i++) {
    if (line[i][1] <= line[i - 1][1]) return { problem: "some of its moves would have less than a bar, or would run into each other" };
  }
  const map = (beat) => {
    const swap = source.moves.find((m) => isSwap(m) && beat >= m.from && beat <= m.to);
    if (swap) return anchors.get(swap.mid) + (beat - swap.mid);
    if (anchors.has(beat)) return anchors.get(beat);
    const i = line.findIndex(([b]) => b > beat);
    const [b0, t0] = line[i - 1];
    const [b1, t1] = line[i];
    return t0 + ((beat - b0) * (t1 - t0)) / (b1 - b0);
  };
  return { map };
}
const pairOf = (lesson, m) => lesson.pairs.find((p) => p.out === m.key || p.in === m.key) ?? null;
const swapName = (lesson, m) => (pairOf(lesson, m)?.label ?? m.label).toLowerCase();

/**
 * What a transition lesson uses that this page does not follow: buttons,
 * effects, the crossfader or a pulled record. Its own page listens to those,
 * scores them and makes their sound, so a recipe for one is played there.
 * Empty when the lesson is all channel faders, EQs and filters.
 */
export function ownPageNeeds(source) {
  const out = [];
  const controls = (source.presses ?? []).map((p) => p.control.split(".")[1]);
  if (controls.includes("paddle") || source.laneKeys.includes("fx.depth")) out.push("the effects");
  if (controls.some((c) => c.startsWith("loop"))) out.push("the loop buttons");
  if (controls.some((c) => c !== "paddle" && !c.startsWith("loop"))) out.push("the deck's buttons");
  if (source.spins?.length) out.push("the record");
  if (source.cuts?.length || source.laneKeys.includes("crossfader")) out.push("the crossfader");
  return out;
}

/** Why a transition lesson's moves cannot be fitted to other lengths. Empty when they can: what a new transition needs. */
export function stretchProblems(source) {
  const out = [];
  const timed = [...(source.presses ?? []), ...(source.cuts ?? []), ...(source.spins ?? [])];
  if (timed.length) out.push(`${listText(timed.map((t) => `"${t.key}"`))} cannot be moved to another bar yet`);
  for (const key of source.laneKeys) {
    const [role, control] = key.split(".");
    if (!ROLE_NAMES[role] || !CONTROL_NAMES[control]) out.push(`"${key}" is not a channel fader, EQ or filter`);
  }
  for (const m of source.moves) if (!isSwap(m) && !(divides(BEATS_PER_BAR, m.from) && divides(BEATS_PER_BAR, m.to))) out.push(`the fade "${m.key}" does not start and end on bar lines`);
  if (source.steps.some((s) => !s.during && /\bbars?\b/i.test(s.text ?? s))) out.push("a setup step mentions bars, which would be wrong at another length");
  return out;
}

const subject = (m) => {
  const [role, control] = m.lane.split(".");
  return { control, the: `the ${ROLE_NAMES[role]} ${CONTROL_NAMES[control]}` };
};
/** A beat in words: "the start of bar 5", "halfway through bar 2". */
const beatText = (beat) => {
  const bar = Math.floor(beat / BEATS_PER_BAR) + 1;
  const rest = beat % BEATS_PER_BAR;
  return rest === 0 ? `the start of bar ${bar}` : rest === 2 ? `halfway through bar ${bar}` : `beat ${Math.floor(rest) + 1} of bar ${bar}`;
};

/** A move's words at its new place. The lesson's own words name bars, so they only fit its own length. */
function moveWords(m) {
  const { control, the } = subject(m);
  const verb = verbFor(control);
  const goal = goalText(control, m.toValue);
  const rest = placeText(control, m.fromValue);
  if (isSwap(m)) {
    const bar = `bar ${Math.floor(m.mid / BEATS_PER_BAR) + 1}`;
    return {
      target: `on the first beat of ${bar}`,
      advice: { alreadyThere: `Leave ${the} ${rest} until ${bar}.`, notMoved: `At the start of ${bar}, ${verb} ${the} ${goal}.`, notFinished: `${capital(verb)} ${the} ${goal} at ${bar}, not just part of the way.` },
      coach: { late: `Move ${the} a touch sooner: right on the first beat of ${bar}.`, early: `Wait for the first beat of ${bar} before you move ${the}.`, slow: `Move ${the} in one go.`, quick: `Move ${the} in one go.` },
    };
  }
  const span = barsText(m.from, m.to);
  const start = m.from / BEATS_PER_BAR + 1;
  const end = `the end of bar ${m.to / BEATS_PER_BAR}`;
  const count = (m.to - m.from) / BEATS_PER_BAR;
  return {
    target: `half done at ${beatText(m.mid)}`,
    advice: {
      alreadyThere: `Start with ${the} ${rest}, and ${verb} it ${goal} over ${span}.`,
      notMoved: `Over ${span}, ${verb} ${the} ${goal}.`,
      notFinished: `${capital(verb)} ${the} ${goal} by ${end}.`,
    },
    coach: {
      late: `Start moving ${the} as bar ${start} begins.`,
      early: `Leave ${the} ${rest} until bar ${start}.`,
      slow: `Move ${the} a little faster: ${placeText(control, m.toValue)} by ${end}.`,
      quick: `Move ${the} more slowly, spread over ${count === 1 ? "the whole bar" : `all ${word(count)} bars`}.`,
    },
  };
}

/** The playing steps at a new length: moves that happen together make one step. */
function moveSteps(moves) {
  const groups = [];
  for (const m of [...moves].sort((a, b) => a.from - b.from)) {
    const g = groups.find((x) => x[0].from === m.from && x[0].to === m.to);
    if (g) g.push(m);
    else groups.push([m]);
  }
  return groups.map((g) => {
    const [a] = g;
    const each = g.map((m) => `${verbFor(subject(m).control)} ${subject(m).the} ${goalText(subject(m).control, m.toValue)}`);
    const all = each.join(" while you ");
    const hands = g.length > 1 ? ", with both hands" : "";
    if (isSwap(a)) return { text: `Start of bar ${Math.floor(a.mid / BEATS_PER_BAR) + 1}${hands}: ${all}, in one go, on the first beat of the bar.`, during: [a.mid, a.mid] };
    return { text: `${capital(barsText(a.from, a.to))}${hands}: ${all}, slowly and evenly, to be there by the end of bar ${a.to / BEATS_PER_BAR}.`, during: [a.from, a.to] };
  });
}

/**
 * A transition lesson at another length. At its own length every number and
 * word is the lesson's own, so it scores exactly as the original does.
 *
 * Returns { lesson } or { problem }.
 */
export function stretchTransition(source, bars, extra = {}) {
  const plan = planStretch(source, bars);
  if (plan.problem) return plan;
  const { map } = plan;
  const own = bars === source.bars;
  const lanes = Object.fromEntries(Object.entries(source.lanes).map(([k, keys]) => [k, keys.map(([b, v]) => [map(b), v])]));
  const factor = bars / source.bars;
  // A longer fade is allowed more room, but not twice as much for twice the length: the 32-bar lesson allows
  // half as much again as the 16-bar one. Never so much that a fade in the wrong bars would count.
  const moves = source.moves.map((m) => ({ ...m, from: map(m.from), to: map(m.to) }));
  const shortest = Math.min(...moves.filter((m) => !isSwap(m)).map((m) => m.to - m.from));
  const bands = { ...source.bands };
  if (bands.ramp) {
    const [good, close] = bands.ramp.map((b) => Math.round(b * Math.sqrt(factor) * 4) / 4);
    bands.ramp = [Math.min(good, shortest / 4), Math.min(close, shortest / 2)];
  }
  const spec = { ...source, bars, lanes, moves, bands, ...extra };
  if (own) return { lesson: defineTransition(spec) };

  // Build once to know where each move starts and ends on its control, then give each its words.
  const built = defineTransition(spec);
  const words = new Map(built.moves.map((m) => [m.key, moveWords(m)]));
  const advice = {};
  for (const m of built.moves) advice[m.key] = words.get(m.key).coach;
  const pairs = built.pairs.map((p) => {
    const bar = `bar ${Math.floor(built.moves.find((m) => m.key === p.out).mid / BEATS_PER_BAR) + 1}`;
    const name = p.label.toLowerCase();
    advice[p.key] = { ...source.advice[p.key], late: `Make the ${name} a touch sooner: right on the first beat of ${bar}.`, early: `Wait for the first beat of ${bar} before the ${name}.` };
    return { ...p, target: `on the first beat of ${bar}` };
  });
  return {
    lesson: defineTransition({
      ...spec,
      moves: moves.map((m) => ({ ...m, target: words.get(m.key).target, advice: words.get(m.key).advice })),
      pairs,
      advice,
      steps: [...source.steps.filter((s) => !s.during), ...moveSteps(built.moves)],
      nextStep: "Every move was close to the recipe. Now play it on the two tracks themselves.",
    }),
  };
}

/** "1 min 2 s" for a number of bars at a tempo. */
export function durationText(bars, bpm) {
  const s = Math.round((bars * BEATS_PER_BAR * 60) / bpm);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`;
}

/** Read a recipe from pasted JSON. Returns { recipe } or { problem }. */
export function readRecipe(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { problem: "That is not JSON this page can read. Paste one transition, from its first { to its last }." };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { problem: "Paste one transition: an object with a technique, bars and bpm." };
  return { recipe: data };
}

/** The same recipe from the page's address: "technique=blend&bars=32&bpm=124". Numbers that are not numbers stay as they are, to be refused by name. */
export function recipeFromAddress(query) {
  const q = new URLSearchParams(query);
  const number = (k) => (!q.get(k) ? null : Number.isNaN(Number(q.get(k))) ? q.get(k) : Number(q.get(k)));
  const recipe = { technique: q.get("technique"), bars: number("bars"), bpm: number("bpm") };
  for (const k of ["from", "to"]) if (q.get(k)) recipe[k] = q.get(k);
  return recipe;
}
export function recipeToAddress(recipe) {
  const q = new URLSearchParams();
  for (const k of ["technique", "bars", "bpm", "from", "to"]) if (recipe[k] !== null && recipe[k] !== undefined) q.set(k, String(recipe[k]));
  return q.toString();
}

/**
 * Make a lesson from a recipe: { technique, bars, bpm, from?, to? }, where
 * technique and bars are as FlowGraph's transitionSchema has them. FlowGraph
 * keeps no tempo with a transition (it belongs to the tracks), so bpm is
 * added to it.
 *
 * @param transitions  the transition lessons there are
 * @param shortest     { technique: { bars, why } } for a technique that stops
 *                     being itself below a length its moves would still fit
 * Returns { lesson, bpm, note } or { problem }, in words the page can show.
 * A lesson that needs its own page comes back as { elsewhere: { id, bpm },
 * note }, or with a problem instead of the note when the recipe's length is
 * not the lesson's: those are not made longer or shorter yet.
 */
export function lessonFromRecipe(recipe, transitions, shortest = {}) {
  const { technique, bars, bpm } = recipe;
  const have = [...new Set(transitions.map((t) => t.technique))];
  const haveText = `There are lessons for the ${listText(have.map((t) => TECHNIQUES[t] ?? t))}.`;
  if (!technique) return { problem: `The recipe does not name a technique. ${haveText}` };
  const name = Object.hasOwn(TECHNIQUES, technique) ? TECHNIQUES[technique] : null;
  if (!name) return { problem: `"${technique}" is not one of FlowGraph's techniques. ${haveText}` };
  if (technique === "custom") return { problem: `This transition is marked custom: what to do is in its notes, not in its technique, so there is nothing to make a lesson from. ${haveText}` };
  const fits = transitions.filter((t) => t.technique === technique);
  if (!fits.length) return { problem: `There is no lesson for the ${name} yet. ${haveText}` };
  if (bars === null || bars === undefined) return { problem: "This transition has no length yet. Decide how many bars it is, and the lesson can be made." };
  if (!Number.isInteger(bars) || bars < 1 || bars > MAX_BARS) return { problem: `The length has to be a whole number of bars from 1 to ${MAX_BARS}, not ${JSON.stringify(bars)}.` };
  if (bpm === null || bpm === undefined) return { problem: "The recipe has no tempo. FlowGraph keeps the tempo with the tracks, not with the transition, so add it as \"bpm\"." };
  if (typeof bpm !== "number" || !Number.isFinite(bpm)) return { problem: `The tempo has to be a number, not ${JSON.stringify(bpm)}.` };
  if (bpm < TEMPOS[0] || bpm > TEMPOS[1]) return { problem: `${bpm} beats a minute is outside ${TEMPOS[0]} to ${TEMPOS[1]}. Check whether the track was counted at half or double its speed.` };

  // With more than one lesson for a technique, the one nearest in length.
  const source = fits.reduce((a, b) => (Math.abs(b.bars - bars) < Math.abs(a.bars - bars) ? b : a));
  const needs = ownPageNeeds(source);
  if (needs.length) {
    const elsewhere = { id: source.id, bpm };
    const why = `It uses ${listText(needs)}, so it is played on the transition lessons page`;
    if (bars === source.bars) return { elsewhere, note: `${withA(name)} in ${plural(bars, "bar")} at ${bpm} is ${durationText(bars, bpm)}. ${why}.` };
    return { elsewhere, problem: `The ${name} can only be practised at its lesson's own ${plural(source.bars, "bar")} so far, not ${bars}. ${why}.` };
  }
  const cannot = stretchProblems(source);
  if (cannot.length) return { problem: `There is a ${name} lesson, but its moves cannot be fitted to a recipe yet: ${cannot.join("; ")}.` };
  const why = (n) => {
    if (n % 4) return "it is not a whole number of four-bar phrases, so the old track would go out in the middle of one";
    if (shortest[technique] && n < shortest[technique].bars) return shortest[technique].why;
    return planStretch(source, n).problem ?? null;
  };
  const wrong = why(bars);
  if (wrong) {
    const find = (step) => {
      for (let n = bars + step; n >= 1 && n <= MAX_BARS; n += step) if (!why(n)) return n;
      return null;
    };
    const near = [find(-1), find(1)].filter((n) => n !== null);
    return { problem: `${withA(name)} in ${plural(bars, "bar")} does not work as music: ${wrong}. Try ${near.join(" or ")} bars.` };
  }

  const swap = source.moves.find(isSwap);
  const factor = bars / source.bars;
  const length = durationText(bars, bpm);
  const tracks = recipe.from && recipe.to ? `${recipe.from} into ${recipe.to}. ` : "";
  const made = stretchTransition(source, bars, {
    id: `${technique}-${bars}`,
    title: `From your set — ${source.name}`,
    ...(factor === 1 ? {} : { blurb: `The ${source.name.toLowerCase()} recipe, made ${bars} bars long instead of the lesson's ${source.bars}. The fades are ${factor > 1 ? "longer" : "shorter"} to match${swap ? `, and the ${swapName(source, swap)} is still made in one go, on the first beat of a phrase` : ""}.` }),
  });
  if (made.problem) return { problem: `${withA(name)} in ${plural(bars, "bar")} does not work: ${made.problem}.` };
  const slow = bars > 64 ? " That is a long time to hold two tracks together, so check that both really have that much to play." : "";
  return { lesson: made.lesson, bpm, note: `${tracks}${plural(bars, "bar")} at ${bpm} beats a minute is ${length}.${slow}` };
}

/* global console, process */
/**
 * Checks lessons 6 to 9 against simulated takes with known mistakes.
 * Run from the repo root: node docs/spikes/midi-probe/check-scratches.js
 *
 * The takes are sent the way the deck sends them: a platter message only when
 * the record has moved a tenth of a degree, a crossfader message only when
 * its 7-bit value changes, and never closer together than the fastest rates
 * seen on the hardware (FINDINGS.md: about 1,000 a second for the platter and
 * 370 a second for the crossfader).
 */
import { scoreAttempt, statKeys, statLabel, summarise } from "./scratch-engine.js";
import { LESSONS, lessonById } from "./lessons.js";

let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? `  (${detail})` : ""}`);
};

const TEMPOS = [60, 75, 90];
const DECK_1 = { closedEnd: 1, cutIn: 0.05 }; // silent at the right-hand end
const DECK_2 = { closedEnd: 0, cutIn: 0.05 }; // silent at the left-hand end
const OPEN = 0.85;
const SHUT = 1;
const FADER_GAP_MS = 1000 / 370;

/**
 * A take played by a simulated hand. record(beat) and fader(beat) give the
 * record's degrees and the crossfader (deck 1's way round) at that beat;
 * lateMs shifts both, tempo scales the hand's speed, wobble adds an unsteady
 * hand of that many degrees. The fader takes rampMs to slide between its
 * resting place and the silent end, as a hand does. faderGapMs is the
 * shortest time between two crossfader messages. With everyStep the deck is
 * taken to walk through every one of its 128 steps in turn, the worst reading
 * of that rate: the reported fader then lags behind a quick hand.
 */
function play(lesson, { bpm = 90, record = null, fader = null, lateMs = 0, tempo = 1, stroke = 1, wobble = 0, deck = 1, rampMs = 15, faderGapMs = FADER_GAP_MS, everyStep = false } = {}) {
  const beatMs = 60000 / bpm;
  const samples = [];
  const faderSamples = [];
  let lastDeg = null;
  let lastValue = null;
  let lastFaderMs = -Infinity;
  let at = null;
  for (let ms = -0.15 * beatMs; ms <= (lesson.beats + 0.3) * beatMs; ms += 1) {
    const beat = ms / beatMs;
    const own = (beat - lateMs / beatMs) * tempo;
    const still = own < 0 || own > lesson.beats;
    const shake = still ? 0 : wobble * (Math.sin(ms / 9) + Math.sin(ms / 23));
    const deg = Math.round((still ? 0 : (record ?? lesson.position)(own) * stroke + shake) * 10) / 10;
    if (deg !== lastDeg) samples.push({ beat, deg });
    lastDeg = deg;
    if (fader) {
      const to = fader(own);
      const most = (SHUT - OPEN) / rampMs;
      at = at === null ? to : at + Math.max(-most, Math.min(most, to - at));
    }
    if (fader && ms - lastFaderMs >= faderGapMs) {
      let value = Math.round((deck === 1 ? at : 1 - at) * 127) / 127;
      if (everyStep && lastValue !== null) value = Math.round(127 * lastValue + Math.sign(Math.round(127 * (value - lastValue)))) / 127;
      if (value !== lastValue) {
        faderSamples.push({ beat, value });
        lastFaderMs = ms;
      }
      lastValue = value;
    }
  }
  return { samples, faderSamples };
}

function score(lesson, opts = {}) {
  const take = play(lesson, opts);
  const cal = opts.cal ?? (opts.deck === 2 ? DECK_2 : DECK_1);
  const result = scoreAttempt(take.samples, lesson, 60000 / (opts.bpm ?? 90), lesson.fader ? { samples: take.faderSamples, cal } : null);
  return { result, sum: summarise(result) };
}
const stat = (sum, key) => sum.stats.find((s) => s.key === key);
const ratings = (sum) => sum.stats.map((x) => `${x.key}:${x.rating}`).join(" ");
const allOnTarget = (sum) => sum.stats.every((s) => s.rating === 0);

/** The record as a lesson with these keys would move it. */
const ease = (keys, cycle, size = 70) => (beat) => {
  const u = beat - Math.floor(beat / cycle) * cycle;
  let i = 0;
  while (i < keys.length - 2 && u >= keys[i + 1][0]) i++;
  const [t0, a] = keys[i];
  const [t1, b] = keys[i + 1];
  return size * (a + ((b - a) * (1 - Math.cos((Math.PI * (u - t0)) / (t1 - t0)))) / 2);
};
const babyRecord = lessonById("baby").position;

// ---------------------------------------------------------------- the lessons as data

check("the lessons are numbered in the order they are listed", LESSONS.every((l, i) => l.number === i + 1 && l.title.startsWith(`Lesson ${i + 1} — ${l.name}`)));
for (const lesson of LESSONS.slice(5)) {
  check(`${lesson.id}: every number it shows has a name`, statKeys(lesson).every((k) => statLabel(lesson, k)), statKeys(lesson).map((k) => statLabel(lesson, k)).join(", "));
  for (const bpm of TEMPOS) {
    for (const deck of [1, 2]) {
      const { sum } = score(lesson, { bpm, deck, fader: lesson.fader ? (b) => (lesson.faderOpen(b) ? OPEN : SHUT) : null });
      check(`${lesson.id} played as its example, deck ${deck} at ${bpm}: complete, everything on target`, sum.complete && allOnTarget(sum), `${ratings(sum)}`);
      check(`${lesson.id} deck ${deck} at ${bpm}: the scorecard and the takes table show the same numbers in the same order`, sum.stats.map((s) => s.key).join() === statKeys(lesson).join());
    }
  }
  const nothing = scoreAttempt([], lesson, 1000, lesson.fader ? { samples: [], cal: DECK_1 } : null);
  check(`${lesson.id} with no input at all: says so`, /No scratch came through/.test(summarise(nothing).headline) && !summarise(nothing).complete);
  const still = score(lesson, { record: () => 0, fader: lesson.fader ? () => OPEN : null });
  check(`${lesson.id} with nothing moved: says so`, /No scratch came through/.test(still.sum.headline) && !still.sum.complete);
  const { result, sum } = score(lesson, { fader: lesson.fader ? (b) => (lesson.faderOpen(b) ? OPEN : SHUT) : null });
  check(`${lesson.id}: a saved take reads the same`, JSON.stringify(summarise(JSON.parse(JSON.stringify(result)))) === JSON.stringify(sum));
}
check("lessons 1 to 5 carry nothing new", LESSONS.slice(0, 5).every((l) => !("strokeParts" in l) && !("parts" in score(l, { fader: () => OPEN }).result)));

// ---------------------------------------------------------------- tear

const tear = lessonById("tear");
/** A tear hand: the pull stops for `stop` beats, its middle `at` of the way through the pull's time, `share` of the way back; `slow` keeps it creeping. */
const tearRecord = ({ at = 0.5, share = 0.5, stop = 0.06 } = {}) => {
  const mid = 0.5 + 0.5 * at;
  return ease([[0, 0], [0.5, 1], [mid - stop / 2, 1 - share], [mid + stop / 2, 1 - share], [1, 0]], 1);
};
{
  const plan = tear.strokeParts;
  check("tear plan: the push whole, the pull broken once, halfway in time and travel", plan.high.length === 0 && plan.low.length === 1 && Math.abs(plan.low[0].at - 0.5) < 1e-9 && Math.abs(plan.low[0].share - 0.5) < 1e-9, JSON.stringify(plan));
  check("tear: turns and timing are the baby scratch's", JSON.stringify(tear.turnarounds()) === JSON.stringify(lessonById("baby").turnarounds()));
}
for (const bpm of TEMPOS) {
  const { sum, result } = score(tear, { bpm, record: babyRecord });
  check(`a baby scratch in the tear lesson at ${bpm}: no tears, not complete, told to stop halfway`, result.parts.right === 0 && result.parts.extra === 0 && !sum.complete && /Pull halfway, stop/.test(sum.focus), sum.focus);
}
{
  const { result } = score(tear, { record: babyRecord, wobble: 0.6 });
  check("a baby scratch from an unsteady hand: still no tears", result.parts.right === 0 && result.parts.extra === 0, `${result.parts.right} tears, ${result.parts.extra} extra`);
}
{
  const { sum, result } = score(tear, { wobble: 0.6 });
  check("tears from an unsteady hand: complete", sum.complete && result.parts.right >= 7, `${result.parts.right}; ${ratings(sum)}`);
}
{
  const { sum } = score(tear, { record: tearRecord({ stop: 0 }) });
  check("tears with no real stop, only a dip to nothing: complete", sum.complete, `${stat(sum, "torn").value}`);
}
{
  const { sum, result } = score(tear, { record: tearRecord({ at: 0.6, share: 0.72 }) });
  check("tears with a long first part: counted, sizes to work on, told to stop sooner", result.parts.right === 8 && stat(sum, "partSizes").rating === 2 && /Stop sooner/.test(sum.focus), `${stat(sum, "partSizes").value}; ${sum.focus}`);
}
{
  const { sum } = score(tear, { record: tearRecord({ at: 0.4, share: 0.28 }) });
  check("tears with a short first part: told to pull further before stopping", /Pull further before you stop/.test(sum.focus), sum.focus);
}
{
  const early = tearRecord({ at: 0.4, share: 0.3 });
  const late = tearRecord({ at: 0.6, share: 0.7 });
  const { sum, result } = score(tear, { record: (b) => (Math.floor(b) % 2 ? late(b) : early(b)) });
  check("uneven tears, early then late: they do not average out", Math.abs(result.parts.firstShare - 0.5) < 0.05 && stat(sum, "partSizes").rating === 2 && /same spot/.test(sum.focus), `${stat(sum, "partSizes").value}; ${sum.focus}`);
}
{
  const { sum } = score(tear, { record: tearRecord({ at: 0.79, share: 0.5, stop: 0.03 }) });
  check("equal parts but the break falls late in time: place is the thing to work on, told to speed up the first part", stat(sum, "partSizes").rating === 0 && stat(sum, "breakPlace").rating >= 1 && /quicker/.test(sum.focus), `${stat(sum, "breakPlace").value}; ${sum.focus}`);
}
{
  // The pull slows to about two thirds of its speed halfway, and carries on.
  const speed = Array.from({ length: 501 }, (_, i) => Math.sin((Math.PI * i) / 500) * (1 - 0.45 * Math.exp(-(((i / 500 - 0.5) / 0.1) ** 2))));
  const way = speed.reduce((sums, v) => [...sums, (sums.at(-1) ?? 0) + v], []);
  const soft = (b) => {
    const u = b - Math.floor(b);
    return u < 0.5 ? babyRecord(b) : 70 * (1 - way[Math.round((u - 0.5) * 1000)] / way[500]);
  };
  const { sum, result } = score(tear, { record: soft });
  check("a slow-down that is not a stop: not a tear, told to bring it almost to a stop", result.parts.right === 0 && result.parts.shallow >= 6 && /almost to a stop/.test(sum.focus), `${result.parts.shallow} shallow; ${sum.focus}`);
}
{
  const { sum, result } = score(tear, { record: (b) => (Math.floor(b) % 2 ? babyRecord(b) : tear.position(b)) });
  check("every other pull torn: 4 of 8, not complete", result.parts.right === 4 && !sum.complete && /^Tears: Some pulls/.test(sum.focus), sum.focus);
}
{
  const three = ease([[0, 0], [0.5, 1], [0.64, 0.67], [0.68, 0.67], [0.82, 0.33], [0.86, 0.33], [1, 0]], 1);
  const { sum, result } = score(tear, { bpm: 60, record: three });
  check("pulls in three parts: not counted, told to break each pull once", result.parts.tooMany === 8 && !sum.complete && /Break each pull once/.test(sum.focus), sum.focus);
}
{
  const both = ease([[0, 0], [0.22, 0.5], [0.28, 0.5], [0.5, 1], [0.72, 0.5], [0.78, 0.5], [1, 0]], 1);
  const { sum, result } = score(tear, { record: both });
  check("pushes torn as well: reported as extra, not complete, told to keep the push whole", result.parts.right === 8 && result.parts.extra === 8 && !sum.complete && /push in one smooth move/.test(sum.focus), `${stat(sum, "torn").value}; ${sum.focus}`);
}
{
  const { sum } = score(tear, { lateMs: -110 });
  check("good tears played early: tears on target, timing is the thing to work on", stat(sum, "torn").rating === 0 && /^Timing/.test(sum.focus), sum.focus);
}

// ---------------------------------------------------------------- two-click flare

const two = lessonById("two-click-flare");
/** A flare hand: open, clicked shut for `length` beats at each of `places` through every half-beat stroke; places(stroke) may vary them. */
const flareHand = ({ places = [0.32, 0.68], length = 0.08 } = {}) => (beat) => {
  if (beat < 0) return OPEN;
  const stroke = Math.floor(beat * 2);
  const u = (beat * 2 - stroke) / 2;
  return (typeof places === "function" ? places(stroke) : places).some((p) => Math.abs(u - p * 0.5) < length / 2) ? SHUT : OPEN;
};
const chirpHand = (beat) => {
  if (beat < 0) return OPEN;
  const since = beat - Math.round(beat * 2) / 2;
  return since >= -0.1 && since < 0 ? SHUT : OPEN;
};
{
  const e = two.strokeExpect;
  check("two-click plan: two clicks a third and two thirds through each stroke, turns open", ["high", "low"].every((k) => e[k].clicks === 2 && Math.abs(e[k].clickPlaces[0] - 0.32) < 0.01 && Math.abs(e[k].clickPlaces[1] - 0.68) < 0.01 && e[k].openAtTurn), JSON.stringify(e.high.clickPlaces));
  check("the one-click flare shows no click spacing", !statKeys(lessonById("flare")).includes("clickGap") && statKeys(two).includes("clickGap"));
}
for (const bpm of TEMPOS) {
  const { sum, result } = score(two, { bpm, fader: flareHand({ places: [0.5], length: 0.1 }) });
  check(`a one-click flare in the two-click lesson at ${bpm}: none count, not complete, told two`, result.fader.right === 0 && !sum.complete && /most had only one/.test(sum.focus), sum.focus);
}
{
  const { sum, result } = score(two, { fader: flareHand({ places: [0.25, 0.5, 0.75], length: 0.05 }) });
  check("three clicks per stroke: reported as extra, not complete", result.fader.extraClicks >= 14 && !sum.complete && /some strokes had more/.test(sum.focus), `${result.fader.extraClicks} with extra; ${sum.focus}`);
}
{
  const { sum, result } = score(two, { fader: flareHand({ places: (s) => (s % 4 === 3 ? [0.32] : [0.32, 0.68]) }) });
  check("one stroke in four missing its second click: 12 of 16, close, still complete", result.fader.right === 12 && stat(sum, "flares").rating === 1 && sum.complete, `${stat(sum, "flares").value}`);
}
{
  const { sum, result } = score(two, { fader: flareHand({ places: [0.4, 0.6], length: 0.05 }) });
  check("both clicks bunched in the middle: counted, told to leave more room", result.fader.right === 16 && stat(sum, "clickGap").rating === 1 && /more room/.test(sum.focus), `${stat(sum, "clickGap").value}; ${sum.focus}`);
}
{
  const { sum } = score(two, { fader: flareHand({ places: [0.2, 0.8] }) });
  check("clicks near the ends of the stroke: told to bring them closer", stat(sum, "clickGap").rating === 2 && /closer together/.test(sum.focus), `${stat(sum, "clickGap").value}; ${sum.focus}`);
}
{
  const { sum, result } = score(two, { fader: flareHand({ places: (s) => (s % 2 ? [0.2, 0.78] : [0.41, 0.59]), length: 0.05 }) });
  check("uneven spacing, wide then narrow: it does not average out", Math.abs(result.fader.clickGapMs - result.fader.idealClickGapMs) < 10 && stat(sum, "clickGap").rating === 2 && /same gap in every stroke/.test(sum.focus), `${stat(sum, "clickGap").value}; ${sum.focus}`);
}
{
  const { sum } = score(two, { fader: flareHand({ places: [0.18, 0.5] }) });
  check("both clicks early in the stroke: place is the thing to work on", stat(sum, "clickPlace").rating >= 1 && /later/.test(sum.focus), `${stat(sum, "clickPlace").value}; ${sum.focus}`);
}
{
  const { sum, result } = score(two, { fader: flareHand({ places: [0.5], length: 0.26 }) });
  check("two clicks run into one (fader not back open between them): counted as one, told why", result.fader.oneFewer === 16 && /run into one/.test(sum.focus), sum.focus);
}
{
  const { sum, result } = score(two, { fader: chirpHand });
  check("a chirp hand in the two-click lesson: told to keep the turns open", result.fader.right === 0 && !sum.complete && /open as the record turns/.test(sum.focus), sum.focus);
}
{
  const { sum } = score(two, { fader: () => OPEN });
  check("two-click with the fader never moved: says it never crossed", !sum.complete && /never crossed/.test(sum.focus), sum.focus);
}
{
  const { sum, result } = score(two, { fader: flareHand(), cal: { closedEnd: 1, cutIn: 0.25 } });
  check("two-click with the cut-in set past where the hand rests: silent throughout, not complete", result.fader.right === 0 && !sum.complete, sum.focus);
}
{
  const { sum } = score(two, { fader: flareHand(), faderGapMs: 8 });
  check("two-click with the crossfader reporting only every 8 ms: still complete", sum.complete, ratings(sum));
}

// ---------------------------------------------------------------- orbit

const orbit = lessonById("orbit");
const flare = lessonById("flare");
const oneClick = { places: [0.5], length: 0.1 };
/** A record that rests `top` beats at the top of each push and `bottom` beats before each next push, both centred on the turn, so the clicks are still kept. */
const restingRecord = ({ top = 0, bottom = 0 } = {}) => ease([[0, 0], [bottom / 2, 0], [0.5 - top / 2, 1], [0.5 + top / 2, 1], [1 - bottom / 2, 0], [1, 0]].filter(([t], i, all) => i === 0 || t > all[i - 1][0]), 1);
{
  check("orbit plan: 16 orbits, a click in each half, turns open", orbit.turnarounds().length === 32 && ["high", "low"].every((k) => orbit.strokeExpect[k].clicks === 1 && orbit.strokeExpect[k].openAtTurn));
}
for (const bpm of TEMPOS) {
  // The difference from lesson 5: the same hands, stopping at every turn.
  const hands = { bpm, record: restingRecord({ top: 0.24, bottom: 0.24 }), fader: flareHand(oneClick) };
  const asFlare = score(flare, hands);
  const asOrbit = score(orbit, hands);
  check(`flares that stop at every turn, at ${bpm}: complete in lesson 5, not here, told to keep moving`, asFlare.sum.complete && asFlare.result.fader.right === 16 && !asOrbit.sum.complete && asOrbit.result.fader.right <= 1 && /stops at the turns/.test(asOrbit.sum.focus), `${stat(asOrbit.sum, "turnRest").value}; ${asOrbit.sum.focus}`);
}
{
  const { sum, result } = score(orbit, { record: restingRecord({ top: 0.3 }), fader: flareHand(oneClick) });
  check("a stop at the top of each push only: named", result.fader.right === 0 && /top of the push/.test(sum.focus), sum.focus);
}
{
  const { sum, result } = score(orbit, { record: restingRecord({ bottom: 0.3 }), fader: flareHand(oneClick) });
  check("a stop between orbits only: named; the first has nothing to join", result.fader.right === 1 && /stops at the bottom/.test(sum.focus), sum.focus);
}
{
  const { sum } = score(orbit, { record: restingRecord({ top: 0.08, bottom: 0.08 }), fader: flareHand(oneClick) });
  check("a brief ease at the turns: still complete", sum.complete, `${stat(sum, "rounds").value}; ${stat(sum, "turnRest").value}`);
}
{
  const { sum, result } = score(orbit, { fader: flareHand({ places: (s) => (s % 2 ? [] : [0.5]), length: 0.1 }) });
  check("flares on the pushes only: no orbits, told the pull is missing its click", result.fader.right === 0 && !sum.complete && /pull is missing it/.test(sum.focus), sum.focus);
}
{
  const { sum, result } = score(orbit, { fader: flareHand({ places: (s) => (s === 15 ? [] : [0.5]), length: 0.1 }) });
  check("one missed click in the middle: 15 orbits, longest run 8, complete, told to carry on", result.fader.right === 15 && result.fader.longestRun === 8 && sum.complete && /longest run was 8/.test(sum.focus), `${stat(sum, "run").value}; ${sum.focus}`);
}
{
  const { sum, result } = score(orbit, { fader: flareHand() });
  check("a two-click hand in the orbit lesson: not complete, told one click each way", result.fader.right <= 1 && !sum.complete && /One click on the push/.test(sum.focus), sum.focus);
}
{
  const { sum } = score(orbit, { fader: () => OPEN });
  check("a baby scratch in the orbit lesson: says the fader never crossed", !sum.complete && /never crossed/.test(sum.focus), sum.focus);
}
{
  const { sum, result } = score(orbit, { fader: chirpHand });
  check("a chirp hand in the orbit lesson: told to keep the turns open", result.fader.right <= 1 && /open as the record turns/.test(sum.focus), sum.focus);
}
{
  const { sum, result } = score(orbit, { fader: flareHand({ places: (s) => [s % 2 ? 0.22 : 0.3], length: 0.1 }) });
  check("clicks early in every stroke: orbits count, told to click later", result.fader.right >= 15 && /later/.test(sum.focus), `${stat(sum, "clickPlace").value}; ${sum.focus}`);
}
{
  // Eight good beats, then the hand stops.
  const { sum, result } = score(orbit, { record: (b) => (b < 8 ? orbit.position(b) : 0), fader: flareHand(oneClick) });
  check("stopping after two bars: not complete", !sum.complete && result.fader.right <= 8, `${stat(sum, "rounds").value}; ${sum.focus}`);
}

// ---------------------------------------------------------------- crab

const crab = lessonById("crab");
/** A crab hand: shut, with `taps` openings of `open` ms from the start of each one-beat stroke, `apart` ms from start to start. `back` is how far shut the fader comes between them. */
const crabHand = ({ bpm = 90, taps = 4, apart = 80, open = 40, back = SHUT, starts = null, lead = 0 } = {}) => (beat) => {
  if (beat < -0.2) return SHUT;
  const ms = 60000 / bpm;
  const stroke = Math.floor(beat + lead / ms);
  const t = (beat - stroke) * ms + lead;
  const at = starts ?? Array.from({ length: typeof taps === "function" ? taps(stroke) : taps }, (_, i) => i * apart);
  if (stroke < 0 || !at.length) return SHUT;
  if (at.some((from) => t >= from && t < from + open)) return OPEN;
  return t < at.at(-1) ? back : SHUT;
};
{
  check("crab plan: resting shut, 8 strokes of one beat, four taps from the start of each", !crab.faderOpen(-1) && crab.turnarounds().length === 8 && crab.faderTaps.length === 32 && crab.faderOpen(1) && !crab.faderOpen(1.5));
}
{
  const { sum, result } = score(crab, { fader: crabHand({ taps: 3 }) });
  check("three fingers: every crab counts, complete", result.fader.right === 8 && sum.complete && stat(sum, "tapsEach").value === "3", `${ratings(sum)}`);
}
{
  const { sum, result } = score(crab, { fader: crabHand({ apart: 50, open: 25 }), rampMs: 8 });
  check("a quick crab, a tap every 50 ms: counted, and quicker than the example is on target", result.fader.right === 8 && stat(sum, "burstLength").rating === 0, `${stat(sum, "burstLength").value}; ${sum.note}`);
}
{
  const { sum, result } = score(crab, { fader: crabHand({ taps: 2 }) });
  check("two fingers: not counted, told each finger taps", result.fader.right === 0 && !sum.complete && /fewer than 3 taps/.test(sum.focus), sum.focus);
}
{
  const { sum, result } = score(crab, { fader: crabHand({ taps: 5 }) });
  check("five taps (a bounce looks like a finger): let through, but shown", result.fader.right === 8 && stat(sum, "tapsEach").rating === 1, `${stat(sum, "tapsEach").value}; ${sum.focus}`);
}
{
  const { sum, result } = score(crab, { fader: crabHand({ taps: 8, apart: 80 }) });
  check("the fader rattled all through the stroke: too many, not complete", result.fader.tooMany >= 6 && !sum.complete && /One tap per finger/.test(sum.focus), `${stat(sum, "tapsEach").value}; ${sum.focus}`);
}
for (const bpm of TEMPOS) {
  const tap = (beat) => (beat >= 0 && beat * 2 - Math.floor(beat * 2) < 0.3 ? OPEN : SHUT);
  const { sum, result } = score(crab, { bpm, fader: tap });
  check(`a transformer in the crab lesson at ${bpm}: no crabs, not complete, and all 16 taps reported as seen`, result.fader.right === 0 && result.fader.seen.taps === 16 && !sum.complete, `${stat(sum, "tapsEach").value}; ${sum.focus} ${sum.note}`);
}
{
  const { sum, result } = score(crab, { bpm: 60, fader: crabHand({ bpm: 60, apart: 240, open: 60 }) });
  check("four taps spread over the whole stroke: not a crab, told to bring them together", result.fader.right === 0 && !sum.complete && /too far apart/.test(sum.focus), sum.focus);
}
{
  const { sum, result } = score(crab, { bpm: 60, fader: crabHand({ bpm: 60, starts: [0, 60, 380, 440], open: 30 }) });
  check("uneven: a long hole in the middle of the roll breaks it in two", result.fader.right === 0 && result.fader.spread === 8 && /too far apart/.test(sum.focus), sum.focus);
}
{
  const { sum, result } = score(crab, { fader: crabHand({ starts: [0, 50, 160, 210], open: 30 }) });
  check("a little uneven: still a crab, and nothing claimed about its evenness", result.fader.right === 8 && sum.complete && !sum.stats.some((s) => /tap.*even/i.test(s.label)));
}
{
  const { sum } = score(crab, { bpm: 60, fader: crabHand({ bpm: 60, apart: 170, open: 60 }) });
  check("a slow roll: counted, told to roll quicker", sum.complete && stat(sum, "burstLength").rating === 2 && /quicker/.test(sum.focus), `${stat(sum, "burstLength").value}; ${sum.focus}`);
}
{
  const { sum, result } = score(crab, { fader: crabHand({ taps: (s) => (s % 4 === 3 ? 1 : 4) }) });
  check("one stroke in four with a single tap: 6 of 8, close, complete", result.fader.right === 6 && stat(sum, "bursts").rating === 1 && sum.complete);
}
{
  const { sum, result } = score(crab, { fader: crabHand({ back: 0.92 }) });
  check("the fader never gets back to silence between fingers: seen as one opening, told they ran together", result.fader.right === 0 && result.fader.ranTogether >= 7 && /ran together/.test(sum.focus), `${result.fader.ranTogether} ran together; ${sum.focus}`);
}
{
  const { sum, result } = score(crab, { fader: crabHand({ lead: 60 }) });
  check("a crab whose first finger leads the turn by 60 ms: still whole", result.fader.right === 8 && sum.complete, `${stat(sum, "tapsEach").value}`);
}
{
  const { sum, result } = score(crab, { fader: () => SHUT });
  check("crab with the fader left shut: no taps, says it never crossed", result.fader.right === 0 && /never crossed/.test(sum.focus) && /saw no taps/.test(sum.note), sum.note);
  const open = score(crab, { fader: () => OPEN });
  check("crab with the fader left open: told to rest it shut", open.result.fader.right === 0 && !open.sum.complete && /Rest it shut/.test(open.sum.focus), open.sum.focus);
}
{
  // How slow could the deck's reports be before a crab is miscounted? For the notes.
  const limit = (apart, open) => {
    let last = 0;
    for (let gap = 1; gap <= 60; gap++) {
      const { result } = score(crab, { fader: crabHand({ apart, open }), rampMs: 8, faderGapMs: gap });
      if (result.fader.right < 8 || result.fader.seen.taps < 32) break;
      last = gap;
    }
    return last;
  };
  const found = [[120, 60], [80, 40], [50, 25], [40, 20]].map(([apart, open]) => `every ${apart} ms: ${limit(apart, open)} ms`);
  check("every tap is counted with reports as slow as seen on the hardware, even at a tap every 40 ms", limit(40, 20) >= 3, `slowest reports that still count them all, by tap: ${found.join(", ")}`);
}
for (const [apart, open] of [[80, 40], [60, 30], [50, 25]]) {
  const { result } = score(crab, { fader: crabHand({ apart, open }), rampMs: 8, everyStep: true });
  check(`even if the deck sends every step in turn, a crab with a tap every ${apart} ms is counted`, result.fader.right === 8, `${result.fader.seen.taps} of 32 taps seen`);
}

console.log(failures ? `\n${failures} failed` : "\nAll checks passed");
process.exitCode = failures ? 1 : 0;

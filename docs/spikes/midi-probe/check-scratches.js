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
 * hand of that many degrees. faderGapMs is the shortest time between two
 * crossfader messages.
 */
function play(lesson, { bpm = 90, record = null, fader = null, lateMs = 0, tempo = 1, stroke = 1, wobble = 0, deck = 1, faderGapMs = FADER_GAP_MS } = {}) {
  const beatMs = 60000 / bpm;
  const samples = [];
  const faderSamples = [];
  let lastDeg = null;
  let lastValue = null;
  let lastFaderMs = -Infinity;
  for (let ms = -0.15 * beatMs; ms <= (lesson.beats + 0.3) * beatMs; ms += 1) {
    const beat = ms / beatMs;
    const own = (beat - lateMs / beatMs) * tempo;
    const still = own < 0 || own > lesson.beats;
    const shake = still ? 0 : wobble * (Math.sin(ms / 9) + Math.sin(ms / 23));
    const deg = Math.round((still ? 0 : (record ?? lesson.position)(own) * stroke + shake) * 10) / 10;
    if (deg !== lastDeg) samples.push({ beat, deg });
    lastDeg = deg;
    if (fader && ms - lastFaderMs >= faderGapMs) {
      const at = fader(own);
      const value = Math.round((deck === 1 ? at : 1 - at) * 127) / 127;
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

console.log(failures ? `\n${failures} failed` : "\nAll checks passed");
process.exitCode = failures ? 1 : 0;

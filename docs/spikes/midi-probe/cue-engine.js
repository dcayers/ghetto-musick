/**
 * The maths for the cueing and timing lessons: which button presses a lesson
 * wants and when, how a take's presses compare, and a model of a second
 * track whose tempo follows the player's slider and platter.
 *
 * A press is recorded as { beat, control, on }: the beat that was sounding,
 * the control's role ("deck.pad1", "deck.loop"), and true for down or false
 * for up. The page decides which deck "deck" is.
 *
 * Beats count from 0 at the first beat after the count-in, so beat 8 is the
 * first beat of bar 3. Offsets are positive when late.
 *
 * No DOM, MIDI or audio here, so check-cue-lessons.js can test it and the
 * lessons can move into the app as they stand.
 */

const PADS = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `deck.pad${n}`);
const BUTTONS = ["deck.startStop", "deck.loop", "deck.loopHalve", ...PADS];
const isPad = (control) => PADS.includes(control);

/** The control id in rane-one-map.json for a role, on a page practising on `deck`. */
export const deckControl = (role, deck) => role.replace(/^deck\./, `deck${deck}.`);

/** The role of a control id, or null when it is on the other deck or the mixer. */
export const roleOf = (controlId, deck) => (controlId.startsWith(`deck${deck}.`) ? controlId.replace(/^deck\d\./, "deck.") : null);

/**
 * The step to light in the list at a beat: the one the lesson is in (until a
 * beat after it), or the one that starts within a bar. -1 between steps. A
 * step that comes round again has a list of times.
 */
const stepAt = (steps) => (beat) => {
  const times = steps.map((s) => (!s.during ? [] : Array.isArray(s.during[0]) ? s.during : [s.during]));
  const now = times.findIndex((t) => t.some(([from, to]) => beat >= from && beat < to + 1));
  return now >= 0 ? now : times.findIndex((t) => t.some(([from]) => beat >= from - 4 && beat < from));
};

/**
 * Build a lesson of button presses.
 *
 * spec.hits  [{ beat, control, name, reach, toggle, free }], in time order
 *   reach    how many beats early or late a press can be and still belong to this hit
 *   toggle   the button turns something on and off, so a second press undoes the first
 *   free     wanted, but its timing is not scored (stopping the deck between starts)
 * spec.need  how many scored hits must land close for the take to be complete
 * spec.spare how many extra presses are forgiven
 */
export function definePressLesson(spec) {
  const hits = spec.hits.map((h) => ({ reach: 1, toggle: false, free: false, ...h }));
  hits.forEach((h, i) => {
    if (!BUTTONS.includes(h.control)) throw new Error(`Unknown control "${h.control}"`);
    if (i > 0 && h.beat < hits[i - 1].beat) throw new Error(`Hit ${i + 1} goes back in time`);
    if (h.beat < 0 || h.beat >= spec.bars * 4) throw new Error(`Hit ${i + 1} is outside the lesson`);
  });
  const scored = hits.filter((h) => !h.free);
  if (spec.need > scored.length) throw new Error(`"${spec.id}" needs more hits than it has`);
  const pads = scored.some((h) => isPad(h.control));
  return {
    ...spec,
    kind: "presses",
    beats: spec.bars * 4,
    hits,
    scored,
    pads,
    controls: [...new Set(hits.map((h) => h.control))],
    /** Every button a take keeps: with pads, all eight, so a wrong pad can be told from a missed one. */
    listen: [...new Set([...hits.map((h) => h.control), ...(pads ? PADS : [])])],
    stepAt: stepAt(spec.steps),
    /** The next press at a beat: a hit stays "next" until half a beat after it, or halfway to the one that follows. */
    nextAt: (beat) => hits.find((h, i) => beat < h.beat + Math.min(0.5, i + 1 < hits.length ? (hits[i + 1].beat - h.beat) / 2 : 0.5)) ?? null,
  };
}

// ---------------------------------------------------------------- presses

/**
 * The separate presses in a take, in time order: [{ beat, control, up }].
 * A held button is one press however long it is held or often it repeats
 * "down". An "up" with no "down" is a button held since before the take, and
 * is no press at all.
 */
export function pressesOf(events) {
  const open = new Map();
  const out = [];
  for (const e of [...events].sort((a, b) => a.beat - b.beat)) {
    if (e.on && !open.has(e.control)) {
      const p = { beat: e.beat, control: e.control, up: null };
      open.set(e.control, p);
      out.push(p);
    } else if (!e.on && open.has(e.control)) {
      open.get(e.control).up = e.beat;
      open.delete(e.control);
    }
  }
  return out;
}

const DOUBLE = 0.75; // beats: a second press of the same button this soon after is a double press
const WRONG_WITHIN = 0.5; // beats: a different pad this near an empty hit is the wrong pad, not an extra
const WARM_UP = -1; // presses before this beat, in the count-in, are trying the button out

/**
 * Compare a take's presses with the lesson.
 *
 * A plain hit (a pad) takes the nearest press of its button; any others are
 * extras. A toggle hit (Start/Stop, Loop) takes every press in its reach
 * together, because each one undoes the last: an odd number leaves it on, and
 * the last press is when it came on; an even number leaves it as it was.
 *
 * @param events  [{ beat, control, on }]
 * @param motor   (press) => what the platter did after a Start/Stop press, from
 *                platterAfter(), or null when that is not known
 */
export function scorePresses(events, lesson, bpm, motor = () => null) {
  const beatMs = 60000 / bpm;
  const presses = pressesOf(events);
  const taken = new Set();
  const found = lesson.hits.map(() => null);
  const near = (hit, p) => p.control === hit.control && !taken.has(p) && Math.abs(p.beat - hit.beat) <= hit.reach + 1e-6;

  // Plain hits: the closest pairs first.
  const pairs = [];
  lesson.hits.forEach((hit, i) => {
    if (!hit.toggle) for (const p of presses) if (near(hit, p)) pairs.push({ i, p, d: Math.abs(p.beat - hit.beat) });
  });
  for (const { i, p } of pairs.sort((a, b) => a.d - b.d)) {
    if (found[i] || taken.has(p)) continue;
    found[i] = { state: "hit", press: p };
    taken.add(p);
  }

  // Toggles: every press in reach belongs to the nearest hit on that button.
  const zones = lesson.hits.map(() => []);
  for (const p of presses) {
    let best = -1;
    lesson.hits.forEach((hit, i) => {
      if (hit.toggle && near(hit, p) && (best < 0 || Math.abs(p.beat - hit.beat) < Math.abs(p.beat - lesson.hits[best].beat))) best = i;
    });
    if (best >= 0) zones[best].push(p);
  }
  // A very late press for one hit can fall in the next one's reach: if the earlier one had none, it was that.
  lesson.hits.forEach((hit, i) => {
    if (!hit.toggle || zones[i].length < 2 || zones[i].length % 2 === 1) return;
    for (let j = i - 1; j >= 0; j--) {
      if (lesson.hits[j].control !== hit.control) continue;
      if (zones[j].length === 0) zones[j].push(zones[i].shift());
      break;
    }
  });
  const extras = [];
  lesson.hits.forEach((hit, i) => {
    const zone = zones[i];
    if (!zone.length) return;
    const on = zone.length % 2 === 1;
    const press = on ? zone[zone.length - 1] : zone[0];
    const after = hit.free ? null : motor(press);
    // The platter is better evidence than counting: a press that stopped a running deck did not start it.
    const undone = after?.went === "down" ? "stopped" : on ? null : "twice";
    found[i] = { state: undone ? "undone" : "hit", why: undone, press, motor: after };
    for (const p of zone) {
      taken.add(p);
      if (p !== press) extras.push(p);
    }
  });

  // A different pad where one was missed.
  lesson.hits.forEach((hit, i) => {
    if (found[i] || !isPad(hit.control)) return;
    const p = presses.filter((x) => !taken.has(x) && isPad(x.control) && Math.abs(x.beat - hit.beat) <= WRONG_WITHIN).sort((a, b) => Math.abs(a.beat - hit.beat) - Math.abs(b.beat - hit.beat))[0];
    if (!p) return;
    found[i] = { state: "wrong", press: p };
    taken.add(p);
  });

  for (const p of presses) if (!taken.has(p) && p.beat >= WARM_UP) extras.push(p);
  const isDouble = (p) => presses.some((q) => q !== p && q.control === p.control && Math.abs(q.beat - p.beat) <= DOUBLE);

  return {
    lesson: lesson.id,
    bpm,
    pressed: presses.filter((p) => p.beat >= WARM_UP).length,
    hits: lesson.hits.map((hit, i) => {
      const f = found[i];
      const offset = f ? f.press.beat - hit.beat : null;
      return {
        beat: hit.beat,
        control: hit.control,
        free: hit.free,
        state: f?.state ?? "missed",
        why: f?.why ?? null,
        pressed: f?.press.control ?? null,
        offset,
        ms: offset === null ? null : offset * beatMs,
        motor: f?.motor ?? null,
      };
    }),
    extras: extras.sort((a, b) => a.beat - b.beat).map((p) => ({ beat: p.beat, control: p.control, double: isDouble(p) })),
  };
}

// ---------------------------------------------------------------- the platter

/** Ticks a platter sends in a second at 33 1/3 rpm: 3,600 a turn (FINDINGS.md). */
export const TICKS_PER_SECOND = 2000;
const TURNING = TICKS_PER_SECOND / 2; // faster than this is a motor, not a resting hand

/** The platter's count at a time, between the samples either side; null outside them. */
function ticksAt(history, ms) {
  const i = history.findIndex((h) => h.ms >= ms);
  if (i < 0 || (i === 0 && history[0].ms > ms)) return null;
  if (history[i].ms === ms) return history[i].ticks;
  const a = history[i - 1];
  const b = history[i];
  return a.ticks + ((b.ticks - a.ticks) * (ms - a.ms)) / (b.ms - a.ms);
}
/** Ticks a second between two times, from [{ ms, ticks }] in time order; null when the samples do not cover them. */
function speedBetween(history, from, to) {
  const a = ticksAt(history, from);
  const b = ticksAt(history, to);
  return a === null || b === null ? null : ((b - a) * 1000) / (to - from);
}

/**
 * What the platter did after a Start/Stop press at `ms`: { went: "up", ms } with
 * how long it took to reach 90% of its running speed, { went: "down" }, or null
 * when the history does not show either (no platter messages, a hand on it).
 * `history` needs a sample for each change, and one now and then while still.
 */
export function platterAfter(history, ms) {
  const before = speedBetween(history, ms - 150, ms);
  const later = speedBetween(history, ms + 1000, ms + 1300);
  if (before === null || later === null) return null;
  if (before > TURNING && later < TURNING / 2) return { went: "down" };
  if (before > TURNING / 2 || later < TURNING) return null;
  for (let t = ms; t <= ms + 1000; t += 10) {
    const v = speedBetween(history, t, t + 60);
    if (v !== null && v >= 0.9 * later) return { went: "up", ms: t + 30 - ms };
  }
  return { went: "up", ms: 1000 };
}

/**
 * Reads nudges from the platter: how far the hand has pushed it on or held it
 * back, over what it does by itself.
 *
 * Whether the motor is running, and whether its speed follows the tempo
 * slider, is not known in advance (FINDINGS.md only measured it with the
 * slider centred), so the reader learns the platter's own speed: at the start,
 * after Start/Stop, and after the slider moves. While it learns, nothing
 * counts as a nudge. If the speed did not change with the slider, it stops
 * relearning for it.
 */
export function createNudgeReader() {
  const WINDOW = 80; // ms the speed is measured over
  const SETTLE = 200; // ms after a disturbance before learning starts
  const LEARN = 400; // ms of steady turning that count as its own speed
  const EVEN = 0.0075; // how nearly the two halves of that must agree
  const DEAD = 0.025; // changes smaller than this are measuring noise
  const HELD = 2000; // ms without moving after which the motor must be off, not held back
  const history = [];
  let own = null; // ticks a second it does by itself; 0 stopped
  let since = -Infinity; // the last disturbance
  let first = null; // { own, slider } when first learned, to compare after the slider has moved
  let slider = null;
  let afterSlider = false;
  let movedAt = 0; // when the count last changed
  const reader = {
    /** null until a slider move has shown whether the motor's speed follows the slider. */
    followsSlider: null,
    own: () => own,
    /** Start/Stop was pressed: learn its speed again. */
    disturb(ms) {
      own = null;
      since = ms;
      first = null;
      afterSlider = false;
    },
    /**
     * @param ticks      the platter's running count
     * @param ms         when that count was true
     * @param sliderPct  the tempo slider, in percent, or null
     * @returns how far this moved the track, in seconds of music: positive is pushed ahead
     */
    update(ticks, ms, sliderPct = null) {
      if (slider !== null && sliderPct !== null && Math.abs(sliderPct - slider) > 0.05 && own !== 0 && reader.followsSlider !== false) {
        since = ms;
        afterSlider = true;
      }
      slider = sliderPct;
      const last = history[history.length - 1];
      if (last && ms <= last.ms) return 0;
      history.push({ ms, ticks });
      while (history.length > 2 && history[1].ms <= ms - LEARN) history.shift();
      if (own === null || since > -Infinity) {
        movedAt = ms;
        const from = ms - LEARN;
        if (from < since + SETTLE) return 0;
        const a = speedBetween(history, from, ms - LEARN / 2);
        const b = speedBetween(history, ms - LEARN / 2, ms);
        if (a === null || b === null) return 0;
        const still = Math.abs(a) < 40 && Math.abs(b) < 40;
        if (!still && (Math.abs(a - b) > EVEN * Math.abs(b) || b < TURNING)) return 0;
        const now = still ? 0 : (a + b) / 2;
        if (afterSlider && now && first?.own && first.slider !== null && Math.abs(slider - first.slider) >= 2.5) reader.followsSlider = Math.abs(now / first.own - 1) > 0.0125;
        own = now;
        first ??= { own, slider };
        since = -Infinity;
        afterSlider = false;
        return 0;
      }
      // The motor can start or stop without the button (from the laptop): no hand turns a record this evenly, or holds it this long.
      if (last && ticks !== last.ticks) movedAt = ms;
      if (own && ms - movedAt > HELD) own = 0;
      if (own === 0) {
        const a = speedBetween(history, ms - LEARN, ms - LEARN / 2);
        const b = speedBetween(history, ms - LEARN / 2, ms);
        if (a !== null && b > TURNING && Math.abs(a - b) <= EVEN * b) own = (a + b) / 2;
      }
      const v = speedBetween(history, ms - Math.max(WINDOW, last ? ms - last.ms : 0), ms);
      if (v === null || !last || Math.abs(v - own) <= DEAD * (own || TICKS_PER_SECOND)) return 0;
      return ((v - own) * (ms - last.ms)) / 1000 / (own || TICKS_PER_SECOND);
    },
  };
  return reader;
}

// ---------------------------------------------------------------- matching a tempo

/** The page treats the slider as 8% either way, whatever the Range button says: MIDI does not report the range. */
export const SLIDER_RANGE = 8;

/** The tempo slider's value (0 at the top, 8192 at the centre) as percent: positive, toward the bottom, is faster. */
export const sliderPct = (value) => Math.max(-1, Math.min(1, (value - 8192) / 8191)) * SLIDER_RANGE;
export const sliderPlace = (pct) => (8192 + (pct / SLIDER_RANGE) * 8191) / 16383;

/**
 * Where the slider must end for the two tempos to match, different each take
 * so it cannot be learned: 2.5 to 5% from where the slider is, and never near
 * the end of its travel. `rand` returns 0 to 1.
 */
export function pickGoal(fromPct, rand = Math.random) {
  const away = 2.5 + rand() * 2.5;
  const sides = [fromPct + away, fromPct - away].filter((g) => Math.abs(g) <= SLIDER_RANGE - 1.5);
  return sides[Math.min(sides.length - 1, Math.floor(rand() * sides.length))];
}

/**
 * The player's track against the steady one. Both count in beats of the steady
 * track. `wanted` is where the slider and the nudges put it; `played` is where
 * the sound is, which catches up smoothly so a nudge bends the pitch as a
 * record does instead of skipping.
 */
export function createChase({ goal, slider }) {
  const CATCH = 0.25; // beats taken to catch up
  let pct = slider;
  let steady = 0;
  let wanted = 0;
  let played = 0;
  let bend = 0; // extra speed until the catch-up is done
  const ratio = () => (1 + pct / 100) / (1 + goal / 100);
  return {
    /**
     * Move on by `beats`, then take the slider and nudges as they are now.
     * Returns { rate, base }: play at `rate` for `catchBeats`, then at `base`.
     */
    step(beats, sliderNow, nudgeBeats = 0) {
      steady += beats;
      wanted += ratio() * beats + nudgeBeats;
      played += ratio() * beats + bend * Math.min(beats, CATCH);
      pct = sliderNow;
      const base = ratio();
      bend = Math.max(-base, Math.min(2 - base, (wanted - played) / CATCH));
      return { rate: base + bend, base };
    },
    catchBeats: CATCH,
    /** How much faster the player's track runs than the steady one, in percent, nudges aside. */
    tempo: () => (ratio() - 1) * 100,
    /** Beats the player's track is ahead: 1 means it is a whole beat in front. */
    apart: () => played - steady,
  };
}

/** Beats apart as the ear hears it: to the nearest beat, -0.5 to 0.5. */
export const nearestBeat = (beats) => beats - Math.round(beats);

/**
 * How the match stands at one moment, for the live picture: how far off the
 * tempo and the beats are, by the same bands a take is scored with, and the
 * one thing to do about it. The tempo comes first: nudging the beats together
 * does not last while they are still sliding apart.
 *
 * @returns { rating, tempoRating, gapRating, gapMs, trend, use, say }  `trend` is what the gap is
 *          doing, `use` the control to reach for, null once matched
 */
export function matchNow({ tempo, apart }, lesson, bpm) {
  const gapMs = (nearestBeat(apart) * 60000) / bpm;
  const tempoRating = band(Math.abs(tempo), lesson.bands.tempo);
  const gapRating = band(Math.abs(gapMs), lesson.bands.apart);
  const rating = Math.max(tempoRating, gapRating);
  // The slider does not move the gap, only how fast it changes, so say which way it is going.
  const trend = !tempoRating ? "holding" : gapMs * tempo >= 0 ? "growing" : "closing";
  const now = { rating, tempoRating, gapRating, gapMs, trend };
  if (tempoRating) {
    const little = tempoRating === 1 ? " a touch" : "";
    return { ...now, use: "deck.tempo", say: tempo > 0 ? `Yours is too fast. Slide the tempo up${little}, until the marker is on the green.` : `Yours is too slow. Slide the tempo down${little}, until the marker is on the green.` };
  }
  if (gapRating) return { ...now, use: "deck.platter", say: gapMs > 0 ? "Tempo right: leave the slider. Yours is ahead, so hold the record back lightly." : "Tempo right: leave the slider. Yours is behind, so push the record on lightly." };
  return { ...now, use: null, say: "Matched. Press \"That’s matched\", or see how long it holds." };
}

/**
 * Score a take of the tempo lesson.
 *
 * @param samples [{ beat, tempo, apart }] in time order, a few a beat
 */
export function scoreTempo(samples, lesson, bpm) {
  const beatMs = 60000 / bpm;
  const last = samples[samples.length - 1] ?? null;
  if (!last) return { lesson: lesson.id, bpm, beats: 0, moved: false, tempo: null, apartMs: null, worst: null, settledSec: null };
  // Where the beats sat over the last two beats, round the beat they ended on.
  const tail = samples.filter((s) => s.beat >= last.beat - 2);
  const whole = Math.round(last.apart);
  const mean = tail.reduce((sum, s) => sum + s.apart - whole, 0) / tail.length;
  const close = lesson.bands.tempo[1];
  let settled = null;
  for (let i = samples.length - 1; i >= 0 && Math.abs(samples[i].tempo) <= close; i--) settled = samples[i].beat;
  // How often the tempo went from clearly fast to clearly slow or back. The
  // first sample is left out: the slider may have moved during the count-in.
  let passes = 0;
  let side = 0;
  for (const s of samples.slice(1)) {
    if (Math.abs(s.tempo) <= close) continue;
    if (side && Math.sign(s.tempo) !== side) passes++;
    side = Math.sign(s.tempo);
  }
  return {
    lesson: lesson.id,
    bpm,
    beats: last.beat,
    passes,
    moved: samples.some((s) => Math.abs(s.tempo - samples[0].tempo) > 0.1),
    tempo: last.tempo,
    apartMs: nearestBeat(mean) * beatMs,
    worst: samples.reduce((m, s) => Math.max(m, Math.abs(s.apart)), 0),
    settledSec: settled === null ? null : (Math.max(0, settled) * beatMs) / 1000,
  };
}

/**
 * Build the tempo lesson.
 *
 * spec.example  { goal, slider: [[beat, percent], ...], nudges: [{ from, to, beats }], bars }:
 *               what the example's hand does with the slider and the platter
 */
export function defineTempoLesson(spec) {
  const keys = spec.example.slider;
  const sliderAt = (beat) => {
    if (beat <= keys[0][0]) return keys[0][1];
    for (let i = 1; i < keys.length; i++) {
      const [b1, v1] = keys[i];
      const [b0, v0] = keys[i - 1];
      if (beat <= b1) return b1 === b0 ? v1 : v0 + ((v1 - v0) * (beat - b0)) / (b1 - b0);
    }
    return keys[keys.length - 1][1];
  };
  /** Beats the example has been nudged by, in all, up to a beat. */
  const nudgedBy = (beat) => spec.example.nudges.reduce((sum, n) => sum + n.beats * Math.max(0, Math.min(1, (beat - n.from) / (n.to - n.from))), 0);
  // The example's own course, for the graph: the same model a take runs through.
  const chase = createChase({ goal: spec.example.goal, slider: sliderAt(0) });
  const course = [{ beat: 0, tempo: chase.tempo(), apart: 0 }];
  const STEP = 0.0625;
  for (let beat = STEP; beat <= spec.example.bars * 4; beat += STEP) {
    chase.step(STEP, sliderAt(beat), nudgedBy(beat) - nudgedBy(beat - STEP));
    course.push({ beat, tempo: chase.tempo(), apart: chase.apart() });
  }
  return { ...spec, kind: "tempo", beats: spec.bars * 4, exampleBeats: spec.example.bars * 4, listen: [], sliderAt, nudgedBy, course, stepAt: stepAt(spec.steps) };
}

// ---------------------------------------------------------------- a looped track

/**
 * Where a track is when loops are set on it: position in beats at any time in
 * beats. The page uses it to put a loop's start where the press was heard, not
 * where the sound had got to by the time the message arrived.
 */
export function createLoopTrack() {
  let anchor = { time: 0, at: 0 };
  let loop = null; // { start, length }
  const at = (time) => {
    const p = anchor.at + (time - anchor.time);
    return loop && p >= loop.start + loop.length ? loop.start + ((p - loop.start) % loop.length) : p;
  };
  return {
    at,
    loop: () => loop,
    /** Loop On/Off, pressed at `heard` and acted on at `now` (beats). */
    toggle(heard, now, length) {
      const start = at(heard);
      const here = at(now);
      loop = loop ? null : { start, length };
      anchor = { time: now, at: here };
    },
    /** Halve the loop; with no loop on, nothing happens. */
    halve(now) {
      if (!loop) return;
      anchor = { time: now, at: at(now) };
      loop = { start: loop.start, length: Math.max(1 / 32, loop.length / 2) };
    },
  };
}

// ---------------------------------------------------------------- what the player sees

export const RATINGS = ["on target", "close", "to work on"];
const band = (distance, [good, close]) => (distance <= good ? 0 : distance <= close ? 1 : 2);
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const quarters = (beats) => Math.round(Math.abs(beats) * 4) / 4;

/** An offset in words: milliseconds while it is small, beats once it is half a beat or more. */
function whenText(ms, beatMs, onTime) {
  if (Math.abs(ms) <= onTime / 3) return "on the beat";
  const side = ms > 0 ? "late" : "early";
  return Math.abs(ms) >= beatMs / 2 ? `${plural(quarters(ms / beatMs), "beat")} ${side}` : `${Math.round(Math.abs(ms))} ms ${side}`;
}

/**
 * A take of a press lesson as the player sees it: whether it counts, a few
 * numbers with how near each is, and one thing to work on.
 *
 * Close enough completes a take: lesson.need hits within the close band and no
 * more than lesson.spare extra presses. Evenness and the parts are shown and
 * coached, but do not hold a take back.
 *
 * @param heard  { unknownNotes }: messages on the pads' channel the map does not know,
 *               which is what pads in another mode may send
 */
export function summarisePresses(r, lesson, heard = {}) {
  const { bands, advice } = lesson;
  const beatMs = 60000 / r.bpm;
  const scored = r.hits.map((h, i) => ({ ...h, name: lesson.hits[i].name })).filter((h) => !h.free);
  const made = scored.filter((h) => h.state === "hit");
  const right = made.filter((h) => Math.abs(h.ms) <= bands.timing[1]);
  const wrong = scored.filter((h) => h.state === "wrong");
  const undone = scored.filter((h) => h.state === "undone");
  const missed = scored.filter((h) => h.state === "missed");
  const n = scored.length;
  const stats = [];
  const add = (key, label, value, target, distance, unit, rating, extra = {}) => stats.push({ key, label, value, target, distance, unit, rating, ...extra });

  const mean = made.length ? made.reduce((s, h) => s + h.ms, 0) / made.length : null;
  const spread = made.length >= 3 ? Math.sqrt(made.reduce((s, h) => s + (h.ms - mean) ** 2, 0) / made.length) : null;

  if (lesson.report === "each") {
    scored.forEach((h, i) => {
      const target = lesson.scored[i].target;
      const label = h.name;
      if (h.state === "hit") add(`hit${i}`, label, whenText(h.ms, beatMs, bands.timing[0]), target, Math.abs(h.ms), "ms", band(Math.abs(h.ms), bands.timing));
      else add(`hit${i}`, label, h.state === "undone" ? "pressed twice" : "not pressed", target, Infinity, "ms", 2, { missing: true });
    });
  } else {
    const off = n - right.length;
    add("right", lesson.countLabel, `${right.length} of ${n}`, `all ${n}`, off, "count", off === 0 ? 0 : right.length >= lesson.need ? 1 : 2);
    for (const part of lesson.parts ?? []) {
      const mine = scored.filter((h) => h.beat >= part.from && h.beat < part.to);
      const ok = mine.filter((h) => right.includes(h)).length;
      add(`part${part.from}`, part.label, `${ok} of ${mine.length}`, `all ${mine.length}`, mine.length - ok, "count", ok === mine.length ? 0 : ok >= mine.length * 0.75 ? 1 : 2);
    }
    if (mean !== null) add("timing", "Timing", whenText(mean, beatMs, bands.timing[0]), "on the beat", Math.abs(mean), "ms", band(Math.abs(mean), bands.timing));
    if (spread !== null) add("even", "Evenness", `${Math.round(spread)} ms either way`, `within ${bands.even[0]} ms`, spread, "ms", band(spread, bands.even));
    if (lesson.pads) add("wrong", "Wrong pads", wrong.length ? `${wrong.length}` : "none", "none", wrong.length, "count", band(wrong.length, [0, 2]));
  }
  const extra = r.extras.length;
  const doubles = r.extras.filter((e) => e.double).length;
  add("extra", "Extra presses", extra ? `${extra}${doubles ? ` (${plural(doubles, "double press", "double presses")})` : ""}` : "none", "none", extra, "count", band(extra, [0, lesson.spare]));
  const ups = scored.map((h) => h.motor).filter((m) => m?.went === "up");
  if (ups.length) add("motor", "Your platter", `up to speed about ${(ups.reduce((s, m) => s + m.ms, 0) / ups.length / 1000).toFixed(2)} s after the press`, "shown, not scored", 0, "", null);

  const complete = right.length >= lesson.need && extra <= lesson.spare;

  // One thing to work on: what stops the take counting first, then the number furthest off.
  let focus;
  const none = r.pressed === 0;
  const sorted = (list) => [...list].sort((a, b) => b.level - a.level); // stable, so ties keep the order below
  if (none && heard.unknownNotes) focus = advice.otherMode;
  else if (none) focus = advice.nothing;
  else {
    const options = [];
    const say = (level, text) => text && options.push({ level, text });
    // The first slip: a double press can turn the starts after it round as well.
    if (undone.length) say(2.5, undone[0].why === "stopped" ? advice.stopped : advice.twice);
    if (wrong.length) say(wrong.length > n * 0.1 ? 2.4 : 1, advice.wrong);
    if (extra) say(extra > lesson.spare ? 2.3 : 1, doubles >= extra / 2 ? advice.double ?? advice.extra : advice.extra);
    if (lesson.report === "each") {
      scored.forEach((h, i) => {
        const a = lesson.scored[i].advice;
        if (h.state === "missed") say(2.6, a.missed);
        else if (h.state === "hit") say(band(Math.abs(h.ms), bands.timing), h.ms > 0 ? a.late : a.early);
      });
    } else {
      if (missed.length) say(missed.length > n - lesson.need ? 2.6 : missed.length > n * 0.1 ? 1.1 : 0.9, advice.missed);
      if (mean !== null) say(band(Math.abs(mean), bands.timing), mean > 0 ? advice.late : advice.early);
      if (spread !== null) say(band(spread, bands.even), advice.uneven);
    }
    const worst = sorted(options)[0];
    focus = worst && worst.level > 0 ? worst.text : lesson.nextStep;
  }

  const headline = complete
    ? `Complete: ${right.length === n ? `all ${n}` : `${right.length} of ${n}`} landed on or close to the beat.`
    : none
      ? "No presses came through during that take."
      : `${right.length} of ${n} landed on or close to the beat${right.length >= lesson.need ? `, with ${plural(extra, "extra press", "extra presses")}` : ""}.`;
  return { complete, headline, focus, stats };
}

/** The same for the tempo lesson. Complete when the tempo and the beats both ended close. */
export function summariseTempo(r, lesson) {
  const { bands, advice } = lesson;
  const beatMs = 60000 / r.bpm;
  const stats = [];
  const add = (key, label, value, target, distance, unit, rating, extra = {}) => stats.push({ key, label, value, target, distance, unit, rating, ...extra });
  if (r.tempo === null) return { complete: false, headline: "The take ended before your track came in.", focus: advice.nothing, stats };

  const fast = r.tempo > 0;
  const bpmOff = Math.abs((r.tempo / 100) * r.bpm);
  const tempoRating = band(Math.abs(r.tempo), bands.tempo);
  const apartRating = band(Math.abs(r.apartMs), bands.apart);
  add("tempo", "Tempo at the end", Math.abs(r.tempo) < 0.05 ? "matched" : `${Math.abs(r.tempo).toFixed(1)}% ${fast ? "fast" : "slow"} (${bpmOff.toFixed(1)} BPM)`, `within ${bands.tempo[0]}%`, Math.abs(r.tempo), "%", tempoRating);
  add("apart", "Beats at the end", Math.abs(r.apartMs) < 10 ? "together" : `yours ${Math.round(Math.abs(r.apartMs))} ms ${r.apartMs > 0 ? "ahead" : "behind"}`, `within ${bands.apart[0]} ms`, Math.abs(r.apartMs), "ms", apartRating);
  const q = quarters(r.worst);
  add("worst", "Furthest apart", r.worst < 0.125 ? `${Math.round(r.worst * beatMs)} ms` : `about ${plural(q, "beat")}`, `within ${bands.worst[0]} beat`, r.worst, "beats", band(r.worst, bands.worst));
  if (r.settledSec === null) add("time", "Time to match", "not matched yet", `within ${bands.time[0]} s`, Infinity, "s", 2, { missing: true });
  else add("time", "Time to match", `${Math.round(r.settledSec)} s`, `within ${bands.time[0]} s`, r.settledSec, "s", band(r.settledSec, bands.time));

  const complete = tempoRating <= 1 && apartRating <= 1;
  const options = [
    [tempoRating, r.passes >= 4 ? advice.hunting : fast ? advice.fast : advice.slow],
    [apartRating, r.apartMs > 0 ? advice.ahead : advice.behind],
    [Math.min(1, band(r.worst, bands.worst)), advice.worst],
    [Math.min(1, band(r.settledSec ?? Infinity, bands.time)), advice.time],
  ].sort((a, b) => b[0] - a[0]);
  const focus = !r.moved ? advice.nothing : options[0][0] === 0 ? lesson.nextStep : options[0][1];
  const headline = complete
    ? "Complete: the two tracks ended close together."
    : !r.moved
      ? "The tempo slider did not move during that take."
      : tempoRating === 2
        ? "The two tempos were still apart at the end."
        : "The tempos were close, but the beats ended apart.";
  return { complete, headline, focus, stats };
}

/** Either kind of take, by its lesson. */
export const summarise = (result, lesson, heard) => (lesson.kind === "tempo" ? summariseTempo(result, lesson) : summarisePresses(result, lesson, heard));

/**
 * The maths of a scratch lesson, with no browser or audio in it, so it can
 * move into the app later as it stands.
 *
 * Units: the Rane One platter reports 3,600 ticks per turn, so one tick is a
 * tenth of a degree. A record at 33⅓ rpm turns 200 degrees a second, which is
 * the speed at which a sample plays at its normal pitch.
 */

export const TICKS_PER_DEGREE = 10;
export const DEGREES_PER_SECOND_AT_33 = 200;

/**
 * Turn the platter's 7-bit tick counter into a running position in ticks.
 * The counter wraps at 128, so each new value is read as a step of -64..63
 * from the last one.
 */
export function createTickCounter() {
  let last = null;
  let position = 0;
  return {
    push(value) {
      if (last !== null) position += ((((value - last + 64) % 128) + 128) % 128) - 64;
      last = value;
      return position;
    },
    get position() {
      return position;
    },
  };
}

/**
 * Baby scratch: push the record forward on the beat, pull it back halfway to
 * the next one, with the fader open throughout. Position is in degrees from
 * where the record started; time is in beats.
 */
export const babyScratch = {
  id: "baby",
  name: "Baby scratch",
  strokeDegrees: 70,
  beats: 8,
  position(beat) {
    if (beat < 0) return 0;
    return (this.strokeDegrees * (1 - Math.cos(2 * Math.PI * beat))) / 2;
  },
  /** Degrees per beat. */
  velocity(beat) {
    if (beat < 0) return 0;
    return this.strokeDegrees * Math.PI * Math.sin(2 * Math.PI * beat);
  },
  /** Where the record should change direction: "low" starts a forward stroke, "high" starts the pull back. */
  turnarounds() {
    const out = [];
    for (let k = 0; k < this.beats; k++) {
      out.push({ kind: "low", beat: k }, { kind: "high", beat: k + 0.5 });
    }
    return out;
  },
};

/**
 * Find where a recorded movement changes direction.
 *
 * samples: [{ beat, deg }] in time order. A reversal only counts once the
 * record has come back by `hysteresis` degrees, which ignores a wobbling hand.
 * A hand often rests a moment at the end of a stroke, so each turnaround is
 * timed at the middle of the stretch spent within `plateau` degrees of the
 * extreme. That times a smooth curve and a paused one the same way.
 * Turnarounds marked `edge` have a position but no trustworthy time.
 */
export function findTurnarounds(samples, { hysteresis = 8, plateau = 2 } = {}) {
  const found = [];
  if (!samples.length) return found;
  let direction = 0;
  let hi = 0;
  let lo = 0;
  const emit = (kind, index) => {
    const level = samples[index].deg;
    let left = index;
    let right = index;
    while (left > 0 && Math.abs(samples[left - 1].deg - level) <= plateau) left--;
    while (right < samples.length - 1 && Math.abs(samples[right + 1].deg - level) <= plateau) right++;
    // At the very start or end of the recording the resting stretch is cut
    // short, so its middle says nothing about timing.
    const edge = left === 0 || right === samples.length - 1;
    found.push({ kind, deg: level, beat: (samples[left].beat + samples[right].beat) / 2, edge });
  };
  for (let i = 1; i < samples.length; i++) {
    const d = samples[i].deg;
    if (d > samples[hi].deg) hi = i;
    if (d < samples[lo].deg) lo = i;
    if (direction <= 0 && d > samples[lo].deg + hysteresis) {
      emit("low", lo);
      direction = 1;
      hi = i;
    } else if (direction >= 0 && d < samples[hi].deg - hysteresis) {
      emit("high", hi);
      direction = -1;
      lo = i;
    }
  }
  return found;
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Least-squares line through [{ x, y }]. */
function fitLine(points) {
  const mx = mean(points.map((p) => p.x));
  const my = mean(points.map((p) => p.y));
  let sxx = 0;
  let sxy = 0;
  for (const p of points) {
    sxx += (p.x - mx) ** 2;
    sxy += (p.x - mx) * (p.y - my);
  }
  const slope = sxx ? sxy / sxx : 0;
  return { slope, at: (x) => my + slope * (x - mx) };
}

/**
 * Compare an attempt with the lesson.
 *
 * Each expected turnaround is paired with the nearest one of the same kind
 * that the player made, as long as it is less than half a beat away (beyond
 * that it could belong to the neighbouring beat). Offsets are in
 * milliseconds; positive means late.
 *
 * A player who keeps a steady rhythm at the wrong speed drifts: every offset
 * is a little bigger than the last. A line fitted through the offsets
 * separates that drift from unevenness, which is how far the offsets scatter
 * around the line.
 */
export function scoreAttempt(samples, lesson, beatMs) {
  const made = findTurnarounds(samples);
  const expected = lesson.turnarounds();
  const used = new Set();
  const timed = [];
  let matched = 0;
  for (const target of expected) {
    let best = -1;
    for (let i = 0; i < made.length; i++) {
      if (used.has(i) || made[i].kind !== target.kind) continue;
      if (best === -1 || Math.abs(made[i].beat - target.beat) < Math.abs(made[best].beat - target.beat)) best = i;
    }
    if (best !== -1 && Math.abs(made[best].beat - target.beat) < 0.45) {
      used.add(best);
      matched++;
      if (!made[best].edge) timed.push({ x: target.beat, y: (made[best].beat - target.beat) * beatMs });
    }
  }
  const strokes = [];
  for (let i = 1; i < made.length; i++) strokes.push(Math.abs(made[i].deg - made[i - 1].deg));
  // Where each pull back ended, measured from where the record started. The first low is the start itself.
  const returns = made.filter((t, i) => t.kind === "low" && i > 0).map((t) => t.deg);
  // How far the middle of each push fell from the nearest click. A player can keep perfect time
  // with the middle of the push on the click, which puts every direction change a quarter beat early.
  const midPushes = [];
  for (let i = 0; i + 1 < made.length; i++) {
    if (made[i].kind !== "low" || made[i].edge || made[i + 1].edge) continue;
    const mid = (made[i].beat + made[i + 1].beat) / 2;
    midPushes.push((mid - Math.round(mid)) * beatMs);
  }

  const result = {
    bpm: 60000 / beatMs,
    expected: expected.length,
    matched,
    made,
    offsets: timed.map((t) => t.y),
    meanOffsetMs: null,
    spreadMs: null,
    startOffsetMs: null,
    endOffsetMs: null,
    playedBpm: null,
    meanStrokeDegrees: strokes.length ? mean(strokes) : null,
    targetStrokeDegrees: lesson.strokeDegrees,
    meanReturnDegrees: returns.length ? mean(returns) : null,
    midPushOffsetMs: midPushes.length >= 4 ? mean(midPushes) : null,
    pulledBackFirst: made.length > 0 && made[0].kind === "high",
  };
  if (timed.length) {
    const m = mean(result.offsets);
    result.meanOffsetMs = m;
    result.spreadMs = Math.sqrt(mean(result.offsets.map((o) => (o - m) ** 2)));
  }
  if (timed.length >= 6) {
    const line = fitLine(timed);
    result.startOffsetMs = line.at(timed[0].x);
    result.endOffsetMs = line.at(timed[timed.length - 1].x);
    result.playedBpm = 60000 / (beatMs + line.slope);
    result.spreadMs = Math.sqrt(mean(timed.map((t) => (t.y - line.at(t.x)) ** 2)));
  }
  return result;
}

const against = (ms) => (Math.abs(ms) <= 30 ? "on the click" : `about ${Math.round(Math.abs(ms) / 5) * 5} ms ${ms > 0 ? "behind" : "ahead of"} the click`);

export const RATINGS = ["on target", "close", "to work on"];
const band = (distance, good, close) => (distance <= good ? 0 : distance <= close ? 1 : 2);

/**
 * Turn a scored attempt into what the player sees: whether the take counts,
 * a handful of numbers with how near each is to its target, and one thing to
 * work on next.
 *
 * A take is complete when the rhythm is there: most of the strokes line up
 * with the clicks and the speed is about right. It does not need every
 * number on target. Each stat carries `distance`, how far it is from its
 * target in its own unit, so two takes can be compared.
 */
export function summarise(r) {
  if (r.made.length < 2) {
    return { complete: false, headline: "No scratch came through.", focus: "Check the deck picker matches the deck you used, then try again.", stats: [] };
  }
  const beatMs = 60000 / r.bpm;
  const stats = [];
  const add = (key, label, value, target, distance, unit, good, close) => stats.push({ key, label, value, target, distance, unit, rating: band(distance, good, close) });

  add("landed", "Strokes in time", `${r.matched} of ${r.expected}`, `all ${r.expected}`, r.expected - r.matched, "", 0, 4);
  if (r.meanOffsetMs !== null) {
    const off = Math.round(r.meanOffsetMs);
    add("timing", "Timing", Math.abs(off) <= 30 ? `on the click (${Math.abs(off)} ms)` : `${Math.abs(off)} ms ${off > 0 ? "late" : "early"}`, "on the click", Math.abs(r.meanOffsetMs), "ms", 40, 120);
    add("evenness", "Evenness", `varies by ${Math.round(r.spreadMs)} ms`, "under 35 ms", r.spreadMs, "ms", 35, 60);
  }
  if (r.playedBpm !== null) {
    add("tempo", "Speed", `${Math.round(r.playedBpm * 10) / 10} a minute`, `${Math.round(r.bpm)} a minute`, (Math.abs(r.playedBpm - r.bpm) / r.bpm) * 100, "%", 1.5, 3);
  }
  if (r.meanStrokeDegrees !== null) {
    add("stroke", "Stroke size", `${Math.round(r.meanStrokeDegrees)}°`, `${r.targetStrokeDegrees}°`, Math.abs(r.meanStrokeDegrees - r.targetStrokeDegrees), "°", 12, 22);
  }
  if (r.meanReturnDegrees !== null) {
    const by = Math.round(Math.abs(r.meanReturnDegrees));
    add("return", "Return point", by <= 2 ? "back to the start" : `${by}° ${r.meanReturnDegrees < 0 ? "past" : "short of"} the start`, "the start", Math.abs(r.meanReturnDegrees), "°", 8, 15);
  }

  const stat = (key) => stats.find((x) => x.key === key);
  const inTime = r.matched >= r.expected * 0.75;
  const complete = inTime && !r.pulledBackFirst && (!stat("tempo") || stat("tempo").distance <= 5);

  const drift = r.playedBpm === null ? 0 : r.endOffsetMs - r.startOffsetMs;
  const drifted = Math.abs(drift) >= 90 && Math.abs(r.playedBpm - r.bpm) >= 1;
  const driftAdvice = () =>
    `You ${drift < 0 ? "sped up" : "slowed down"}: early in the take you were ${against(r.startOffsetMs)}, and by the end ${against(r.endOffsetMs)}. ` +
    (drift < 0 ? "Let each stroke last a full half beat." : "Keep the record moving so each stroke fills its half beat.");
  const advice = {
    tempo: driftAdvice,
    timing: () => {
      if (drifted) return driftAdvice();
      const pushCentred = r.midPushOffsetMs !== null && Math.abs(r.midPushOffsetMs) <= 45 && r.meanOffsetMs <= -0.15 * beatMs;
      if (pushCentred) return "You kept time, a step ahead: the middle of each push landed on the click. Start pushing as the click sounds, not before.";
      return r.meanOffsetMs > 0 ? "Start each push a touch sooner." : "Wait for the click before you push.";
    },
    evenness: () => "Aim for the same rhythm on every stroke before going faster.",
    stroke: () => (r.meanStrokeDegrees < r.targetStrokeDegrees ? "Make each stroke a little longer." : "Make each stroke a little shorter."),
    return: () => (r.meanReturnDegrees < 0 ? "End each pull where the push began, not past it." : "Bring each pull all the way back to where the push began."),
  };

  let focus;
  if (r.pulledBackFirst) focus = "You pulled back first. Start each scratch by pushing the record forward on the click.";
  else if (!inTime) focus = `Only ${r.matched} of ${r.expected} strokes could be lined up with the clicks. Try a slower tempo and count along.`;
  else {
    // The stat furthest from its target; earlier in this list wins a tie.
    const worst = ["tempo", "timing", "evenness", "stroke", "return"]
      .map(stat)
      .filter(Boolean)
      .reduce((a, b) => (b.rating > a.rating ? b : a));
    focus = worst.rating === 0 ? "Everything is on target at this tempo. Do it again to prove it, or try the next tempo up." : `${worst.label}: ${advice[worst.key]()}`;
  }
  return { complete, headline: complete ? "Take complete." : "Not a full take yet.", focus, stats };
}

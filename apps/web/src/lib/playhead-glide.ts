/**
 * Where the playhead is between two ticks of the transport.
 *
 * The transport says where it is twenty times a second, which close in on the
 * Timeline is a step of nearly four pixels. In between, the line is drawn at
 * the last place it was told of plus the time since. Every tick is the truth,
 * so nothing adds up from one to the next.
 *
 * The clock goes at one speed or stands still, and it does not say which. What
 * can be seen is whether it has moved by as much as the time between two
 * ticks. So the line only runs on after a tick that shows that, and only as far
 * as the next place where the clock may do something else.
 */

import type { TransportSnapshot } from "./playback/controller.js";
import type { PlaybackPlan } from "./playback/plan.js";

type Transport = Pick<
  TransportSnapshot,
  "status" | "positionSeconds" | "plan" | "audition" | "loop"
>;

/** What the transport has said, and when. */
export interface Tick {
  /** Where the playhead is, on the set's clock. */
  readonly seconds: number;
  /** Milliseconds, on the clock that frames are timed by. */
  readonly atMs: number;
  readonly isRunning: boolean;
  /** What is being played. */
  readonly plan: PlaybackPlan;
  /**
   * Whether the clock can wait: for Spotify, which has to be asked and to
   * answer, or by passing over a song that cannot be played.
   */
  readonly canWait: boolean;
  /** The next place where it may jump, or start to wait. */
  readonly untilSeconds: number;
}

export interface Glide extends Tick {
  /** True when it was seen to move, and so is taken to be moving still. */
  readonly isMoving: boolean;
}

/** Twice the time between two ticks. If none has come by then, something is wrong. */
const MOST_AHEAD_SECONDS = 0.1;
/** Less than a tick apart, two words from the transport are about one look at its clock. */
const ONE_LOOK_SECONDS = 0.035;
/** A loop runs on the audio clock, which is read in steps of its own. */
const OFF_BY_SECONDS = 0.03;

export function tickOf(transport: Transport, atMs: number): Tick {
  const { status, positionSeconds: seconds, audition, loop } = transport;
  const plan = audition?.plan ?? transport.plan;
  const canWait = plan.entries.some(({ medium }) => medium !== "file");
  const turns = [audition?.endSeconds ?? plan.totalSeconds];
  if (audition === null && loop?.isOn === true && loop.refusal === null) turns.push(loop.endSeconds);
  if (canWait) {
    for (const entry of plan.entries) turns.push(entry.soundFromSeconds, entry.soundUntilSeconds);
  }
  return {
    seconds,
    atMs,
    isRunning: status === "playing",
    plan,
    canWait,
    untilSeconds: Math.min(...turns.filter((turn) => turn > seconds)),
  };
}

export function afterTick(last: Glide | null, tick: Tick): Glide {
  if (last === null || !last.isRunning || !tick.isRunning) return { ...tick, isMoving: false };
  const moved = tick.seconds - last.seconds;
  const elapsed = (tick.atMs - last.atMs) / 1000;
  // At the start of a song, or after an edit, it may have begun to wait.
  const mayWait =
    tick.canWait && (tick.plan !== last.plan || tick.seconds >= last.untilSeconds);
  if (moved === 0 && elapsed < ONE_LOOK_SECONDS) {
    return { ...tick, atMs: last.atMs, isMoving: last.isMoving && !mayWait };
  }
  const isOnTime = moved > 0 && Math.abs(moved - elapsed) <= OFF_BY_SECONDS;
  return { ...tick, isMoving: isOnTime && !mayWait };
}

/** Where to draw it now. */
export function placeAt(glide: Glide, nowMs: number): number {
  const { seconds, atMs, isMoving, untilSeconds } = glide;
  if (!isMoving) return seconds;
  const since = Math.min(Math.max(0, (nowMs - atMs) / 1000), MOST_AHEAD_SECONDS);
  return Math.min(seconds + since, untilSeconds);
}

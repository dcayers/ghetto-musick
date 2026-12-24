/**
 * The transport: play, pause, seek, and the clock they move.
 *
 * Holds the one piece of state Play has — where in the set it is and whether
 * it is running — and turns the passing of time into calls on the engine.
 * Everything it touches is handed in (the clock, the timer, the engine, the
 * announcer), so the rules below are tested without a browser.
 *
 * The clock is the wall clock: while playing, the position advances by the
 * time that has passed, and the decks are kept in step with it. An audio
 * element is not the clock, because for most of a mix there are two of them
 * and during a skip there is none.
 *
 * ## The cursor
 *
 * The position is there whether or not anything is playing. While stopped it
 * is the cursor: `seek` and `step` put it somewhere without a sound, and Play
 * starts from it. While playing it is the playhead, and Stop brings it back to
 * where Play started from, so that "play, listen, stop, adjust, play again"
 * hears the same stretch each time. A second Stop goes to the start.
 *
 * ## Hearing one mix
 *
 * `hear` plays a window of the set, one mix with a few bars either side, and
 * then puts the set back where it was (`audition.ts` works the window out).
 * While that lasts, everything above goes by the audition's plan instead of
 * the set's. The set's place is kept aside, because losing it is the cost the
 * DJ would otherwise pay for checking a mix.
 */

import { formatDuration } from "../workspace-data.js";
import type { Audition } from "./audition.js";
import {
  EMPTY_PLAN,
  cutNotice,
  playBlocker,
  playBlockerFix,
  samePlace,
  settle,
  skippedMessage,
  stepTarget,
  type PlaybackPlan,
} from "./plan.js";

export type TransportStatus = "stopped" | "playing" | "paused";

/** The mix being heard on its own, and where in it the clock is. */
export interface AuditionNow extends Audition {
  readonly positionSeconds: number;
}

export interface TransportSnapshot {
  readonly status: TransportStatus;
  /**
   * Always on the set's clock, with `plan` the set's plan. While stopped, the
   * cursor. While a pair that is not in the set is being heard, this is where
   * the set was left.
   */
  readonly positionSeconds: number;
  /**
   * The same, except that a mix heard on its own does not move it: until that
   * is over, this is where the cursor was left.
   */
  readonly cursorSeconds: number;
  readonly plan: PlaybackPlan;
  readonly audition: AuditionNow | null;
  /** True when an audition starts over at its end instead of stopping. */
  readonly looping: boolean;
}

/** Where the set goes back to when a mix has been heard. */
interface Place {
  /** Never playing: an audition ends in quiet, and Play carries on from here. */
  readonly status: "stopped" | "paused";
  readonly positionSeconds: number;
}

/** The part of the engine the transport drives. */
export interface TransportEngine {
  sync(
    plan: PlaybackPlan,
    positionSeconds: number,
    playing: boolean,
    nowSeconds: number,
    jumped?: boolean,
  ): void;
  reset(): void;
  /**
   * True when the last `sync` could not start what is due yet, because
   * something else has to fall silent first. The clock waits with it.
   */
  readonly waiting?: boolean;
}

export interface TransportDeps {
  readonly engine: TransportEngine;
  /** Milliseconds, monotonic. */
  readonly now: () => number;
  /** Calls `tick` repeatedly until the returned function is called. */
  readonly startTicking: (tick: () => void) => () => void;
  readonly announce: (message: string) => void;
  readonly announceFailure: (message: string) => void;
  readonly onChange: (snapshot: TransportSnapshot) => void;
}

/** How far into the outgoing song's own audio the hearing of a mix starts. */
const windowInSong = ({ startSeconds, outgoingZeroSeconds }: Audition): number =>
  startSeconds - outgoingZeroSeconds;

export class TransportController {
  private status: TransportStatus = "stopped";
  /**
   * While stopped this can be past the end of a set that has just been made
   * shorter. It is shown at the end and kept as it was, so that undoing the
   * edit puts the cursor back too.
   */
  private position = 0;
  /** Where Stop brings the cursor back to: where this run of Play started. */
  private origin = 0;
  /** The cursor was put somewhere while paused, so Play is a new start. */
  private isPlaced = false;
  private plan: PlaybackPlan = EMPTY_PLAN;
  private setName = "";
  private audition: Audition | null = null;
  private place: Place = { status: "stopped", positionSeconds: 0 };
  private looping = false;
  private lastTickAt = 0;
  /** The time since the last step was spent waiting, not playing. */
  private isWaiting = false;
  private stopTicking: (() => void) | null = null;

  constructor(private readonly deps: TransportDeps) {}

  snapshot(): TransportSnapshot {
    const { status, plan, audition, looping } = this;
    const cursorSeconds = this.cursor();
    return {
      status,
      plan,
      looping,
      cursorSeconds,
      positionSeconds: audition?.inSet === true ? this.position : cursorSeconds,
      audition: audition === null ? null : { ...audition, positionSeconds: this.position },
    };
  }

  /** Where the cursor is in the set, held inside it. */
  private cursor(): number {
    const seconds = this.audition === null ? this.position : this.place.positionSeconds;
    return Math.min(seconds, this.plan.totalSeconds);
  }

  /** What is being played: the set, or the one mix. `position` is on its clock. */
  private heard(): PlaybackPlan {
    const { audition } = this;
    if (audition === null) return this.plan;
    return this.looping
      ? { ...audition.plan, repeatFromSeconds: audition.startSeconds }
      : audition.plan;
  }

  private publish(): void {
    this.deps.onChange(this.snapshot());
  }

  private nowSeconds(): number {
    return this.deps.now() / 1000;
  }

  private setTicking(on: boolean): void {
    if (on && this.stopTicking === null) {
      this.lastTickAt = this.deps.now();
      this.stopTicking = this.deps.startTicking(() => this.tick());
    } else if (!on && this.stopTicking !== null) {
      this.stopTicking();
      this.stopTicking = null;
    }
  }

  private syncEngine(jumped = false): void {
    this.deps.engine.sync(
      this.heard(),
      this.position,
      this.status === "playing",
      this.nowSeconds(),
      jumped,
    );
    this.isWaiting = this.deps.engine.waiting === true;
  }

  /**
   * Moves to where there is something to hear, saying what was passed over.
   * Returns false when nothing is left, having ended the set.
   */
  private settleAt(position: number, lead = ""): boolean {
    if (this.audition !== null) return this.settleInMix(this.audition, position);
    const settled = settle(this.plan, position);
    const skipped = skippedMessage(settled.skipped);
    if (settled.positionSeconds === null) {
      this.finish([lead, skipped].filter(Boolean).join(" "));
      return false;
    }
    this.position = settled.positionSeconds;
    const said = [lead, skipped].filter(Boolean).join(" ");
    if (said !== "") this.deps.announce(said);
    return true;
  }

  /**
   * As `settleAt`, inside the mix being heard: at its end it starts over when
   * looping, and otherwise gives the set back. A song with no audio is passed
   * over without a word, because the start of the audition has named it.
   */
  private settleInMix(audition: Audition, position: number): boolean {
    const { plan, startSeconds, endSeconds, into } = audition;
    const at = (seconds: number) => settle(plan, seconds).positionSeconds;
    const next =
      (position < endSeconds ? at(position) : null) ?? (this.looping ? at(startSeconds) : null);
    if (next === null) {
      this.leaveMix(`End of the mix into ${into}.`);
      return false;
    }
    this.position = next;
    return true;
  }

  /** Quiet, with the set where it was before the mix was heard. */
  private leaveMix(message: string): void {
    const { place } = this;
    this.audition = null;
    const back =
      place.status === "stopped" || playBlocker(this.plan) !== null
        ? null
        : settle(this.plan, place.positionSeconds).positionSeconds;
    if (back === null) {
      this.halt();
      this.deps.announce(message);
      return;
    }
    this.setTicking(false);
    this.status = "paused";
    this.position = back;
    // The decks are let go of, not moved back: Play loads what it needs.
    this.deps.engine.reset();
    this.publish();
    this.deps.announce(`${message} Back at ${formatDuration(back)}.`);
  }

  private finish(lead: string): void {
    this.halt();
    this.sayBack([lead, `End of ${this.setName}.`].filter(Boolean).join(" "));
  }

  /** Said on stopping, with where the cursor went back to when it is not the start. */
  private sayBack(message: string): void {
    const cursor = this.cursor();
    this.deps.announce(cursor > 0 ? `${message} Back at ${formatDuration(cursor)}.` : message);
  }

  /** Quiet, with the cursor back where Play started from, without a word. */
  private halt(): void {
    this.setTicking(false);
    this.status = "stopped";
    this.position = this.origin;
    this.audition = null;
    this.deps.engine.reset();
    this.publish();
  }

  /**
   * The set changed under the transport, or a track turned out to be
   * unplayable. The position is kept: the clock is the set's, and an edit
   * that moves a track moves what is at 1:42, not the listener.
   *
   * `audition` is the mix being heard, worked out again from what changed, or
   * null when there is no such mix any more. Not read while none is heard.
   */
  setPlan(plan: PlaybackPlan, setName: string, audition: Audition | null = null): void {
    this.plan = plan;
    this.setName = setName;
    if (this.audition !== null) {
      this.replan(this.audition, audition);
      return;
    }
    if (this.status === "stopped") {
      this.publish();
      return;
    }
    if (playBlocker(plan) !== null) {
      // Nothing left that can be played: the last audible track was removed,
      // or it failed. A transport parked over silence would look broken.
      this.halt();
      return;
    }
    if (this.settleAt(Math.min(this.position, plan.totalSeconds))) {
      this.syncEngine(true);
      this.publish();
    }
  }

  /**
   * As `setPlan`, when nobody edited the set: something about its songs has
   * been found out, most often how long one of them is. An edit moves the
   * songs under the clock. This moves the clock with the songs, so that a
   * length read from a file is not heard as a skip, and a cursor left at the
   * start of a song is still there.
   */
  correctPlan(plan: PlaybackPlan, setName: string, audition: Audition | null = null): void {
    const before = this.plan;
    this.origin = samePlace(before, plan, this.origin);
    if (this.audition === null) {
      this.position = samePlace(before, plan, this.position);
    } else {
      const { place } = this;
      this.place = {
        ...place,
        positionSeconds: samePlace(before, plan, place.positionSeconds),
      };
      // `replan` keeps to the outgoing song. What is being heard is the mix,
      // which has moved along that song by as much as its end has.
      if (audition !== null) this.position += windowInSong(audition) - windowInSong(this.audition);
    }
    this.setPlan(plan, setName, audition);
  }

  /**
   * The mix being heard was edited, or something before it in the set was.
   *
   * The place is kept in the outgoing song and not on the clock: taking a
   * track out of the start of the set moves the mix, and the DJ is still
   * listening to the mix. A window that now starts later is started from its
   * new beginning.
   */
  private replan(before: Audition, after: Audition | null): void {
    if (after === null || after.blocker !== null) {
      this.leaveMix(
        after === null
          ? `The mix into ${before.into} is gone.`
          : `The mix into ${before.into} stopped. ${after.blocker}`,
      );
      return;
    }
    this.audition = after;
    const place = this.position - before.outgoingZeroSeconds + after.outgoingZeroSeconds;
    if (this.settleAt(Math.max(place, after.startSeconds))) {
      this.syncEngine(true);
      this.publish();
    }
  }

  /**
   * Plays one mix on its own, from its start. Called while another is being
   * heard it changes to this one, and the set still goes back to where it was
   * before the first.
   */
  hear(audition: Audition): void {
    if (audition.blocker !== null) {
      this.deps.announceFailure(`Cannot play the mix into ${audition.into}. ${audition.blocker}`);
      return;
    }
    if (this.audition === null) {
      if (this.status === "playing") this.advance();
      // From a stop, the cursor is what there is to go back to.
      if (this.status === "stopped") this.origin = this.position;
      this.place = {
        status: this.status === "stopped" ? "stopped" : "paused",
        positionSeconds: this.position,
      };
    }
    this.audition = audition;
    this.status = "playing";
    this.deps.announce(
      [`Hearing the mix into ${audition.into}.`, audition.note].filter(Boolean).join(" "),
    );
    this.setTicking(true);
    this.moveTo(audition.startSeconds);
  }

  /** Whether an audition starts over at its end. Can be changed during one. */
  setLooping(looping: boolean): void {
    if (looping === this.looping) return;
    this.looping = looping;
    this.publish();
    this.deps.announce(
      looping
        ? "Loop on. A mix you hear repeats until you stop it."
        : "Loop off. A mix you hear plays once.",
    );
  }

  /** From the cursor when stopped, and on from where it is when paused. */
  play(): void {
    if (this.status === "playing" || this.refused(this.heard())) return;
    if (this.status === "stopped") {
      const from = this.cursor();
      // With only silence after the cursor, the press still has to play
      // something, and the set from its start is what Play has always been.
      if (settle(this.plan, from).positionSeconds !== null) this.start(from);
      else this.start(0, `Nothing plays after ${formatDuration(from)}.`);
      return;
    }
    if (this.isPlaced) this.origin = this.position;
    this.isPlaced = false;
    this.status = "playing";
    if (!this.settleAt(this.position)) return;
    this.deps.announce(`Playing from ${formatDuration(this.position)}.`);
    this.setTicking(true);
    this.syncEngine(true);
    this.publish();
  }

  /**
   * Plays the set from a place in it, whatever it was doing. This is a new
   * start, so it is where Stop comes back to. A mix being heard on its own is
   * over.
   */
  playFrom(positionSeconds: number): void {
    if (this.refused(this.plan)) return;
    const from = Math.min(Math.max(0, positionSeconds), this.plan.totalSeconds);
    if (settle(this.plan, from).positionSeconds === null) {
      this.deps.announceFailure(
        `Nothing in ${this.setName} can be played from ${formatDuration(from)} on.`,
      );
      return;
    }
    this.start(from);
  }

  private start(from: number, lead = ""): void {
    this.audition = null;
    this.origin = from;
    this.isPlaced = false;
    this.status = "playing";
    this.lastTickAt = this.deps.now();
    const where = from > 0 ? ` from ${formatDuration(from)}` : lead === "" ? "" : " from the start";
    // What to expect is said with the start, while it can still be a surprise
    // avoided.
    const said = [lead, `Playing ${this.setName}${where}.`, cutNotice(this.plan)];
    if (!this.settleAt(from, said.filter(Boolean).join(" "))) return;
    this.setTicking(true);
    this.syncEngine(true);
    this.publish();
  }

  /** True when there is nothing to play, having said why. */
  private refused(plan: PlaybackPlan): boolean {
    const blocker = playBlocker(plan);
    if (blocker === null) return false;
    // With what to do about it, where there is something: for a set of
    // Spotify tracks this press is how a sighted DJ finds out.
    const fix = playBlockerFix(this.plan);
    this.deps.announceFailure(
      `Cannot play ${this.setName}: ${blocker}.${fix === null ? "" : ` ${fix}`}`,
    );
    return true;
  }

  pause(): void {
    if (this.status !== "playing") return;
    this.advance();
    this.setTicking(false);
    this.status = "paused";
    this.syncEngine();
    this.deps.announce(`Paused at ${formatDuration(this.position)}.`);
    this.publish();
  }

  toggle(): void {
    if (this.status === "playing") this.pause();
    else this.play();
  }

  /**
   * Ends playback, with the cursor back where Play started from. Once stopped,
   * takes the cursor to the start. While a mix is being heard on its own, ends
   * only that, and returns to where the set was.
   */
  stop(): void {
    if (this.status === "stopped") {
      if (this.position === 0) return;
      this.put(0);
      this.deps.announce("Cursor at the start.");
      return;
    }
    if (this.audition !== null) {
      this.leaveMix("Stopped.");
      return;
    }
    this.halt();
    this.sayBack("Playback stopped.");
  }

  /** As `stop`, but silent: for when the set itself went away. */
  abandon(): void {
    if (this.status !== "stopped") this.halt();
  }

  /**
   * Puts the cursor where it was left in a set that is being opened. Said
   * before `setPlan`, while the plan is still the set before it, so it is not
   * held to that one's length.
   */
  open(cursorSeconds: number): void {
    this.abandon();
    this.origin = cursorSeconds;
    this.position = cursorSeconds;
  }

  /** Moves the cursor while stopped: no sound, and nothing to settle for. */
  private put(positionSeconds: number): void {
    this.position = positionSeconds;
    this.publish();
  }

  /** The browser refused to start audio; hold the transport where it is. */
  blocked(): void {
    if (this.status !== "playing") return;
    this.setTicking(false);
    this.status = "paused";
    this.syncEngine();
    this.deps.announceFailure("The browser blocked the audio from starting. Press Play again.");
    this.publish();
  }

  /** Paused where it is, without the word `pause` says. */
  private suspend(): void {
    if (this.status !== "playing") return;
    this.advance();
    this.setTicking(false);
    this.status = "paused";
    this.syncEngine();
    this.publish();
  }

  /**
   * Something outside the transport could not carry on — Spotify refused a
   * command, or is no longer open. Held where it is, so that Play resumes
   * from here once the DJ has put it right. Said even when already paused:
   * a pause that did not reach Spotify is news either way.
   */
  hold(message: string): void {
    this.suspend();
    this.deps.announceFailure(message);
  }

  /**
   * The listener took over from outside: paused in the Spotify app, or put
   * something else on there. Not a failure, so not said as one.
   */
  interrupted(message: string): void {
    if (this.status !== "playing") return;
    this.suspend();
    this.deps.announce(message);
  }

  /** To a place on the clock of what is being played. */
  private moveTo(position: number, lead = ""): void {
    this.lastTickAt = this.deps.now();
    if (!this.settleAt(position, lead)) return;
    this.syncEngine(true);
    this.publish();
  }

  /**
   * To a place in the set. While stopped that only moves the cursor: it can
   * rest on a song with no audio, because an effect can be laid there too.
   *
   * Inside the window of a mix being heard, that is a place in the mix. A
   * place anywhere else is the DJ asking for the set: the audition is over,
   * and the set goes on from there, playing or paused as the audition was.
   */
  seek(positionSeconds: number): void {
    const clamped = Math.min(Math.max(0, positionSeconds), this.plan.totalSeconds);
    if (this.status === "stopped") {
      this.put(clamped);
      return;
    }
    const { audition } = this;
    if (audition === null) {
      if (this.status === "paused") this.isPlaced = true;
      this.moveTo(clamped);
      return;
    }
    if (
      audition.inSet &&
      clamped >= audition.startSeconds &&
      clamped < audition.endSeconds
    ) {
      this.moveTo(clamped);
      return;
    }
    if (playBlocker(this.plan) !== null) {
      this.leaveMix("Stopped.");
      return;
    }
    this.audition = null;
    // Nothing was playing before the mix, so this is where Play started.
    if (this.place.status === "stopped") this.origin = clamped;
    this.moveTo(clamped, `Back to ${this.setName}, at ${formatDuration(clamped)}.`);
  }

  /** To a place in the mix being heard, on its own clock. Stays inside it. */
  seekInMix(positionSeconds: number): void {
    const { audition } = this;
    if (audition === null) return;
    this.moveTo(
      Math.min(Math.max(audition.startSeconds, positionSeconds), audition.endSeconds),
    );
  }

  /**
   * A song ran out before the plan's length for it, so the clock moves on to
   * `positionSeconds`, on the clock of what is playing. Not a `seek`: nobody
   * asked to leave the mix being heard.
   */
  songEnded(positionSeconds: number): void {
    if (this.status === "stopped") return;
    this.moveTo(positionSeconds);
  }

  /**
   * The previous (-1) or next (1) track that has audio. In a mix being heard
   * on its own, back is the start of it, and there is no next.
   */
  step(direction: -1 | 1): void {
    if (this.audition !== null) {
      if (direction === -1) this.seekInMix(this.audition.startSeconds);
      return;
    }
    const target = stepTarget(this.plan, this.cursor(), direction);
    if (target === null) return;
    this.seek(target);
    // Playing, the step is heard. Stopped, it has to be said.
    if (this.status !== "stopped") return;
    this.deps.announce(`Cursor at ${formatDuration(target)}.`);
  }

  /**
   * The clock's part of a tick: add the time that has passed. Time in which
   * the song that is due was held back is not time in the set, or the song
   * would start that far into itself.
   */
  private advance(): void {
    const now = this.deps.now();
    if (!this.isWaiting) this.position += Math.max(0, now - this.lastTickAt) / 1000;
    this.lastTickAt = now;
  }

  tick(): void {
    if (this.status !== "playing") return;
    this.advance();
    if (this.audition === null && this.position >= this.plan.totalSeconds) {
      this.finish("");
      return;
    }
    const advanced = this.position;
    if (!this.settleAt(advanced)) return;
    // A settle that moved the position is a jump the decks should follow at
    // once; an ordinary tick lets them be.
    this.syncEngine(this.position !== advanced);
    this.publish();
  }
}

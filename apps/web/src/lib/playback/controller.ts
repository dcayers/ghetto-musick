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
 *
 * ## The loop
 *
 * A stretch of the set that Play goes round and round in while it is on
 * (`loop.ts`). It is on the set's clock, and the cursor and the playhead are
 * what they are without it. From a stop, Play starts at the cursor if that is
 * in the loop, and at the loop's start if not. From a pause it goes on where it
 * was, in the loop or out of it. The playhead goes back when it runs into the
 * loop's end, not whenever it is past it, so a DJ who goes somewhere after the
 * loop hears what is there. A mix heard on its own has a loop of its own, and
 * this one waits until that is over.
 *
 * An edit moves the loop with the music it is on. While the playhead is in the
 * loop it goes along, or an edit to an earlier song would throw it out. When
 * the edit takes some of that music out of the set, the loop is round what is
 * left, and gone when nothing is. It is as it was once the music is back.
 *
 * With a song on Spotify in it, a loop that comes round sooner than Spotify
 * can be told is stopped at the end of its first whole pass. The songs' lengths
 * in the library said that it would not, and one of them is wrong.
 */

import { formatDuration } from "../workspace-data.js";
import type { Audition } from "./audition.js";
import {
  carriedLoop,
  carriedPlace,
  cutToSet,
  hasSpotify,
  isInLoop,
  isLoopHeard,
  isSameSet,
  lengthOf,
  loopRefusal,
  loopedPlan,
  mixRefusal,
  restoredLoop,
  shortMixMessage,
  shortPassMessage,
  shortestLoop,
  type LoopRegion,
} from "./loop.js";
import {
  EMPTY_PLAN,
  cutNotice,
  playBlocker,
  playBlockerFix,
  samePlace,
  settle,
  skippedMessage,
  soundingAt,
  stepTarget,
  type MovedBy,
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
  /** The stretch of the set that is played round and round. Null for none. */
  readonly loop: LoopNow | null;
}

/** The loop, as it is drawn and said. The same object until any of it changes. */
export interface LoopNow extends LoopRegion {
  readonly isOn: boolean;
  /** Why it is not looped though it is on: an edit has made it too short. */
  readonly refusal: string | null;
  /** Spotify plays some of it, so it comes round roughly on time. */
  readonly isApproximate: boolean;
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
    /** Who put it there. The clock, when that is left out. */
    by?: MovedBy,
  ): void;
  /** Stops everything. `by` says who stopped it: a press of Stop, or the set itself. */
  reset(by: MovedBy): void;
  /**
   * True when the last `sync` could not start what is due yet, because
   * something else has to fall silent first. The clock waits with it.
   */
  readonly waiting?: boolean;
  /**
   * True when the loop has come round so soon that Spotify may not be told to
   * play again for longer than a loop can be left silent.
   */
  readonly isTooSoon?: boolean;
  /**
   * Where what is sounding has got to, on the clock of the plan, when the
   * engine knows better than the wall clock: a loop of files runs on the audio
   * clock. Null when it does not.
   */
  readonly heardAt?: number | null;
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

/** Why the transport is held when the browser does not let it make a sound. */
export const BLOCKED = "The browser blocked the audio from starting. Press Play again.";
const NOTHING_IN_LOOP = "Nothing in the loop can be played. Move the loop, or turn it off.";
/**
 * A song that is over this soon after the loop's start had nothing there. More
 * than the half second between two looks at whether it has run out.
 */
const SILENT_PASS_SECONDS = 1;
/** Two passes that differ by less are as long: the clock is read once a tick. */
const PASS_TOLERANCE_SECONDS = 0.05;
/** Two places closer than this are the same one: points are kept to the millisecond. */
const SAME_SECONDS = 0.0015;

/** The loop as it was before an edit. */
interface LoopBefore {
  readonly loop: LoopNow | null;
  /** The set it was in, by which it is known when that is back. */
  readonly plan: PlaybackPlan;
}
/** As many of them as are kept: more steps than anybody undoes by ear. */
const LOOPS_BEFORE = 50;

/** The playhead as it was in a loop that is gone, while it is on another song for it. */
interface Away {
  readonly plan: PlaybackPlan;
  readonly positionSeconds: number;
  readonly originSeconds: number;
  /** The place in the set it was put on. */
  readonly setItemId: string;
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
  private loop: LoopNow | null = null;
  /** The plan as the loop has it, kept until either changes. */
  private looped: { of: PlaybackPlan; loop: LoopNow; plan: PlaybackPlan } | null = null;
  /** What was last said to be passed over in the loop, which is said once and not at every pass. */
  private saidInLoop: string | null = null;
  /** Why the mix being heard is not repeated, as it was last said. */
  private saidOnce: string | null = null;
  /** Passes in a row in which a song was over before anything of it was heard. */
  private silentPasses = 0;
  /** When this pass began, in seconds. Null when it was not played from the loop's start. */
  private passSince: number | null = null;
  /** The loop before each edit since the DJ set it, the first of them first. */
  private before: readonly LoopBefore[] = [];
  private away: Away | null = null;
  /** Another set is being opened, whose songs are not where the last one's went. */
  private isOpening = false;
  private lastTickAt = 0;
  /** The time since the last step was spent waiting, not playing. */
  private isWaiting = false;
  private stopTicking: (() => void) | null = null;

  constructor(private readonly deps: TransportDeps) {}

  snapshot(): TransportSnapshot {
    const { status, plan, audition, looping, loop } = this;
    const cursorSeconds = this.cursor();
    return {
      status,
      plan,
      looping,
      loop,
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
    if (audition === null) return this.heardFrom(this.position);
    return this.isRepeated(audition)
      ? { ...audition.plan, repeatFromSeconds: audition.startSeconds }
      : audition.plan;
  }

  /** Whether the mix starts over at its end. One that is too short for that plays once. */
  private isRepeated(audition: Audition): boolean {
    return this.looping && this.refusalOf(audition) === null;
  }

  /** Why it is not, when the DJ has asked for that; null when it is. */
  private refusalOf(audition: Audition): string | null {
    return this.looping ? mixRefusal(audition.plan, audition) : null;
  }

  /** The loop, when it is on and can be played. */
  private loopNow(): LoopNow | null {
    const { loop } = this;
    return this.audition === null && loop?.isOn === true && loop.refusal === null ? loop : null;
  }

  /** The set as it goes on from a place in it: round the loop, unless that is behind. */
  private heardFrom(positionSeconds: number): PlaybackPlan {
    const loop = this.loopNow();
    if (loop === null || positionSeconds >= loop.endSeconds) return this.plan;
    if (this.looped?.of !== this.plan || this.looped.loop !== loop) {
      this.looped = { of: this.plan, loop, plan: loopedPlan(this.plan, loop) };
    }
    return this.looped.plan;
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

  private syncEngine(jumped = false, by: MovedBy = "clock"): void {
    this.deps.engine.sync(
      this.heard(),
      this.position,
      this.status === "playing",
      this.nowSeconds(),
      jumped,
      by,
    );
    this.isWaiting = this.deps.engine.waiting === true;
  }

  /**
   * Moves to where there is something to hear, saying what was passed over.
   * Returns false when nothing is left, having ended the set.
   */
  private settleAt(position: number, lead = ""): boolean {
    if (this.audition !== null) return this.settleInMix(this.audition, position);
    const plan = this.heardFrom(position);
    let settled = settle(plan, position);
    // The rest of the loop is silent, so it comes round sooner.
    if (settled.positionSeconds === null && plan.repeatFromSeconds !== undefined) {
      const loop = this.loopNow();
      if (loop !== null && this.hasLoopedTooSoon(loop, 0)) return false;
      settled = settle(plan, plan.repeatFromSeconds);
    }
    let skipped = skippedMessage(settled.skipped);
    if (plan.isRegion === true && skipped !== null) {
      if (skipped === this.saidInLoop) skipped = null;
      else this.saidInLoop = skipped;
    }
    if (settled.positionSeconds === null && plan.isRegion === true) {
      this.halt();
      this.deps.announceFailure(NOTHING_IN_LOOP);
      return false;
    }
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
    let next = position < endSeconds ? at(position) : null;
    if (next === null && this.isRepeated(audition)) {
      if (this.shortPassSeconds(plan, audition) !== null) {
        this.leaveMix(shortMixMessage(plan, audition), true);
        return false;
      }
      next = at(startSeconds);
    }
    if (next === null) {
      // Said as it started, unless an edit has made it too short since.
      const refusal = this.refusalOf(audition);
      const once =
        refusal === null || refusal === this.saidOnce ? "" : ` It plays once now: ${refusal}`;
      this.leaveMix(`End of the mix into ${into}.${once}`);
      return false;
    }
    this.position = next;
    return true;
  }

  /** Quiet, with the set where it was before the mix was heard. */
  private leaveMix(message: string, isFailure = false, by: MovedBy = "set"): void {
    const { place } = this;
    const say = isFailure ? this.deps.announceFailure : this.deps.announce;
    this.audition = null;
    this.passSince = null;
    const back =
      place.status === "stopped" || playBlocker(this.plan) !== null
        ? null
        : settle(this.plan, place.positionSeconds).positionSeconds;
    if (back === null) {
      this.halt(by);
      say(message);
      return;
    }
    this.setTicking(false);
    this.status = "paused";
    this.position = back;
    // The decks are let go of, not moved back: Play loads what it needs.
    this.deps.engine.reset(by);
    this.publish();
    say(`${message} Back at ${formatDuration(back)}.`);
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

  /**
   * Quiet, with the cursor back where Play started from, without a word. What
   * Spotify has on by then is only stopped without a question for a press.
   */
  private halt(by: MovedBy = "set"): void {
    this.setTicking(false);
    this.status = "stopped";
    this.position = this.origin;
    this.audition = null;
    this.passSince = null;
    // The cursor is where Play started, or where an edit has put that. An undo
    // gives back that place, and not where the playhead was.
    const { away } = this;
    if (away !== null) this.away = { ...away, positionSeconds: away.originSeconds };
    this.deps.engine.reset(by);
    this.publish();
  }

  /** The playhead was put somewhere, so this pass is not a whole one, and no undo moves it back. */
  private forgetPlace(): void {
    this.passSince = null;
    this.away = null;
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
    const was = this.placeInLoop();
    this.carry(plan, true);
    this.replace(plan, setName, audition, was);
  }

  /** How far into the loop the playhead is, and how long the loop is. */
  private placeInLoop(): readonly [into: number, length: number] | null {
    const { loop } = this;
    return loop === null
      ? null
      : [this.position - loop.startSeconds, loop.endSeconds - loop.startSeconds];
  }

  private replace(
    plan: PlaybackPlan,
    setName: string,
    audition: Audition | null,
    was: readonly [into: number, length: number] | null,
  ): void {
    this.plan = plan;
    this.setName = setName;
    this.isOpening = false;
    if (this.loop !== null) this.loop = this.loopOf(this.loop, this.loop.isOn);
    // A pass goes on through a change that leaves the loop and the playhead in
    // it as they were, and is not a whole one through any other.
    const is = this.placeInLoop();
    if (was === null || is === null || is.some((at, n) => Math.abs(at - was[n]!) > SAME_SECONDS)) {
      this.passSince = null;
    }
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
      this.syncEngine(true, "edit");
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
    const was = this.placeInLoop();
    this.carry(plan, false);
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
    this.replace(plan, setName, audition, was);
  }

  /* --------------------------------------------------------- the loop -- */

  /**
   * Takes the loop along with the music it is on, and the playhead that is in
   * it. While a mix is heard on its own that is the place the set goes back to.
   */
  private carry(plan: PlaybackPlan, isEdit: boolean): void {
    const { loop, away, plan: before, origin, audition, place } = this;
    if (this.isOpening || isSameSet(before, plan)) return;
    const isStopped = (audition === null ? this.status : place.status) === "stopped";
    const position = audition === null ? this.position : place.positionSeconds;
    const putAt = (positionSeconds: number) => {
      if (audition === null) this.position = positionSeconds;
      else this.place = { ...place, positionSeconds };
    };
    const isPlayed = loop?.isOn === true && loop.refusal === null;
    const isInside = isEdit && !isStopped && isPlayed && isInLoop(loop, position);
    this.loop = isEdit ? this.loopAfterEdit(plan) : this.loopOn(plan, false);

    if (isInside) {
      if (isInLoop(loop, origin)) this.origin = carriedPlace(before, plan, origin);
      let to = carriedPlace(before, plan, position);
      // What was playing has been trimmed off, or taken out.
      if (this.loop !== null && !isInLoop(this.loop, to)) to = this.loop.startSeconds;
      putAt(to);
      const now = soundingAt(plan, to).at(-1)?.entry;
      if (this.loop === null && now !== undefined) {
        this.away = {
          plan: before,
          positionSeconds: position,
          originSeconds: origin,
          setItemId: now.setItemId,
        };
      }
    } else if (loop === null && this.loop !== null && away !== null) {
      this.away = null;
      // The song it was put on is being played for want of the one that is back.
      if (soundingAt(before, position).at(-1)?.entry.setItemId !== away.setItemId) return;
      this.origin = carriedPlace(away.plan, plan, away.originSeconds);
      putAt(carriedPlace(away.plan, plan, away.positionSeconds));
    }
  }

  /** The loop with its music, or what is left of it, on another plan of the set. */
  private loopOn(plan: PlaybackPlan, isEdit: boolean): LoopNow | null {
    const { loop } = this;
    const region = loop && carriedLoop(this.plan, plan, loop, isEdit);
    return region && { ...loop!, ...region };
  }

  /**
   * Where the loop is after an edit, or null when it is gone.
   *
   * An undo leads back to a set that there has been, and the loop is what it
   * was in that. After any other edit it is the loop as the DJ made it, when all
   * the music of that is in the set, and else what is left of the last one.
   */
  private loopAfterEdit(plan: PlaybackPlan): LoopNow | null {
    const { loop } = this;
    // Turned off or on since, it is still the same loop.
    const isAsNow = (was: LoopNow | null): LoopNow | null =>
      was && { ...was, isOn: loop?.isOn ?? was.isOn };

    const undone = this.before.findIndex((was) => isSameSet(was.plan, plan));
    if (undone !== -1) {
      const was = this.before[undone]!;
      this.before = this.before.slice(0, undone);
      return isAsNow(was.loop);
    }
    if (loop === null && this.before.length === 0) return null;
    this.before = [...this.before, { loop, plan: this.plan }].slice(-LOOPS_BEFORE);
    for (const was of this.before) {
      const region = was.loop && restoredLoop(was.plan, plan, was.loop);
      if (region !== null) return isAsNow({ ...was.loop!, ...region });
    }
    return this.loopOn(plan, true);
  }

  /** The same object when nothing in it is different. */
  private loopOf(region: LoopRegion, isOn: boolean): LoopNow {
    const { startSeconds, endSeconds } = region;
    const refusal = loopRefusal(this.plan, region);
    const isApproximate = hasSpotify(this.plan, region);
    const { loop } = this;
    return loop !== null &&
      loop.startSeconds === startSeconds &&
      loop.endSeconds === endSeconds &&
      loop.isOn === isOn &&
      loop.refusal === refusal &&
      loop.isApproximate === isApproximate
      ? loop
      : { startSeconds, endSeconds, isOn, refusal, isApproximate };
  }

  /**
   * Puts the loop round a stretch of the set, as much of it as the set has, or
   * says why not and leaves the one there was. `isOn` is left as it is when it
   * is not given, and a first loop is on.
   */
  setLoop(region: LoopRegion, isOn = this.loop?.isOn ?? true): string | null {
    const cut = cutToSet(this.plan, region);
    const refusal = loopRefusal(this.plan, cut);
    if (refusal !== null) return refusal;
    this.before = [];
    this.changeLoop(this.loopOf(cut, isOn));
    return null;
  }

  turnLoop(isOn: boolean): void {
    if (this.loop !== null) this.changeLoop(this.loopOf(this.loop, isOn));
  }

  clearLoop(): void {
    this.before = [];
    this.changeLoop(null);
  }

  /**
   * The playhead stays where it is, unless it was going round and the loop's
   * end is now behind it, or the loop has just been turned on behind it. Then
   * it would never come to the loop, and goes to its start. That is no press of
   * Play: what the listener has on in Spotify by then is left on.
   */
  private changeLoop(loop: LoopNow | null): void {
    if (loop === this.loop) return;
    const isPlaying = this.status === "playing" && this.audition === null;
    if (isPlaying) this.catchUp();
    const before = this.loopNow();
    this.loop = loop;
    this.saidInLoop = null;
    this.silentPasses = 0;
    this.passSince = null;
    const now = this.loopNow();
    if (isPlaying) {
      const isBehind = now !== null && this.position >= now.endSeconds;
      if (isBehind && (before === null || this.position < before.endSeconds)) {
        this.moveTo(now.startSeconds, "", "set");
        return;
      }
      this.syncEngine();
    }
    this.publish();
  }

  /** Round to the loop's start by as much as the clock has run past its end. */
  private roundLoop(loop: LoopRegion, position: number): number {
    const past = position - loop.endSeconds;
    return loop.startSeconds + (past % (loop.endSeconds - loop.startSeconds));
  }

  /**
   * Counts a pass that ended `pastSeconds` ago. When it was too short for the
   * songs on Spotify in it, says how long it was. Each pass tells Spotify to
   * play them again, and going on would tell it that many times a minute.
   */
  private shortPassSeconds(plan: PlaybackPlan, region: LoopRegion, pastSeconds = 0): number | null {
    const endedAt = this.nowSeconds() - pastSeconds;
    const { passSince } = this;
    // A page that was held up can have missed whole passes.
    this.passSince = endedAt + pastSeconds - (pastSeconds % lengthOf(region));
    if (passSince === null) return null;
    const lasted = endedAt - passSince;
    return lasted < shortestLoop(plan, region) - PASS_TOLERANCE_SECONDS ? lasted : null;
  }

  /** Stops the loop, and says why, when the pass that is over was too short. */
  private hasLoopedTooSoon(loop: LoopNow, pastSeconds: number): boolean {
    const lasted = this.shortPassSeconds(this.plan, loop, pastSeconds);
    if (lasted === null) return false;
    this.halt();
    this.deps.announceFailure(
      lasted < SILENT_PASS_SECONDS ? NOTHING_IN_LOOP : shortPassMessage(this.plan, loop),
    );
    return true;
  }

  /**
   * The same in the middle of a pass, or of one that was not played from the
   * loop's start. Spotify may not be told to play again for so long that the
   * loop would be silent, with Pause on the button.
   */
  private stopTooSoon(): void {
    const { audition } = this;
    const loop = this.loopNow();
    if (audition !== null) this.leaveMix(shortMixMessage(audition.plan, audition), true);
    else if (loop !== null) {
      this.halt();
      this.deps.announceFailure(shortPassMessage(this.plan, loop));
    }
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
    this.passSince = null;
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
      this.syncEngine(true, "edit");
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
      if (this.status === "playing") this.catchUp();
      // From a stop, the cursor is what there is to go back to.
      if (this.status === "stopped") this.origin = this.position;
      this.place = {
        status: this.status === "stopped" ? "stopped" : "paused",
        positionSeconds: this.position,
      };
    }
    this.audition = audition;
    this.status = "playing";
    const refusal = this.refusalOf(audition);
    this.saidOnce = refusal;
    this.deps.announce(
      [
        `Hearing the mix into ${audition.into}.`,
        audition.note,
        refusal === null ? null : `It plays once: ${refusal}`,
      ]
        .filter(Boolean)
        .join(" "),
    );
    this.passSince = this.nowSeconds();
    this.setTicking(true);
    this.moveTo(audition.startSeconds);
  }

  /** Whether an audition starts over at its end. Can be changed during one. */
  setLooping(looping: boolean): void {
    if (looping === this.looping) return;
    this.looping = looping;
    this.publish();
    if (!looping) {
      this.deps.announce("Loop off. A mix you hear plays once.");
      return;
    }
    const { audition } = this;
    const refusal = audition === null ? null : this.refusalOf(audition);
    this.saidOnce = refusal;
    this.deps.announce(
      `Loop on. A mix you hear repeats until you stop it.${
        refusal === null ? "" : ` This one plays once: ${refusal}`
      }`,
    );
  }

  /**
   * On from where it is when paused, wherever that is. When stopped, from the
   * cursor, or from the loop's start when the cursor is not in the loop.
   */
  play(): void {
    if (this.status === "playing" || this.refused(this.heard())) return;
    const isStopped = this.status === "stopped";
    const loop = this.loopNow();
    if (loop !== null && (isStopped || isInLoop(loop, this.position))) {
      if (!isLoopHeard(this.plan, loop)) {
        this.deps.announceFailure(NOTHING_IN_LOOP);
        return;
      }
      if (!isInLoop(loop, this.position)) {
        this.start(loop.startSeconds);
        return;
      }
    }
    if (isStopped) {
      const from = this.cursor();
      // With only silence after the cursor, the press still has to play
      // something, and the set from its start is what Play has always been.
      if (loop !== null || settle(this.plan, from).positionSeconds !== null) this.start(from);
      else this.start(0, `Nothing plays after ${formatDuration(from)}.`);
      return;
    }
    if (this.isPlaced) this.origin = this.position;
    this.isPlaced = false;
    this.status = "playing";
    if (!this.settleAt(this.position)) return;
    this.deps.announce(`Playing from ${formatDuration(this.position)}.`);
    this.setTicking(true);
    this.syncEngine(true, "press");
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
    this.saidInLoop = null;
    this.silentPasses = 0;
    this.origin = from;
    this.isPlaced = false;
    this.forgetPlace();
    if (from === this.loopNow()?.startSeconds) this.passSince = this.nowSeconds();
    this.status = "playing";
    this.lastTickAt = this.deps.now();
    const where = from > 0 ? ` from ${formatDuration(from)}` : lead === "" ? "" : " from the start";
    // What to expect is said with the start, while it can still be a surprise
    // avoided.
    const said = [lead, `Playing ${this.setName}${where}.`, cutNotice(this.plan)];
    if (!this.settleAt(from, said.filter(Boolean).join(" "))) return;
    this.setTicking(true);
    this.syncEngine(true, "press");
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
    this.catchUp();
    this.setTicking(false);
    this.passSince = null;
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
      this.leaveMix("Stopped.", false, "press");
      return;
    }
    this.halt("press");
    this.sayBack("Playback stopped.");
  }

  /** As `stop`, but silent: for when the set itself went away. */
  abandon(): void {
    if (this.status !== "stopped") this.halt();
  }

  /**
   * Puts the cursor where it was left in a set that is being opened. Said
   * before `setPlan`, while the plan is still the set before it, so it is not
   * held to that one's length. The same goes for its loop.
   */
  open(cursorSeconds: number, loop: LoopNow | null = null): void {
    this.abandon();
    this.loop = loop;
    this.before = [];
    this.forgetPlace();
    this.isOpening = true;
    this.origin = cursorSeconds;
    this.position = cursorSeconds;
  }

  /** Moves the cursor while stopped: no sound, and nothing to settle for. */
  private put(positionSeconds: number): void {
    this.forgetPlace();
    this.position = positionSeconds;
    this.publish();
  }

  /** The browser refused to start audio; hold the transport where it is. */
  blocked(): void {
    if (this.status !== "playing") return;
    this.setTicking(false);
    this.status = "paused";
    this.syncEngine();
    this.deps.announceFailure(BLOCKED);
    this.publish();
  }

  /** Paused where it is, without the word `pause` says. */
  private suspend(): void {
    if (this.status !== "playing") return;
    this.catchUp();
    this.setTicking(false);
    this.passSince = null;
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
  private moveTo(position: number, lead = "", by: MovedBy = "press"): void {
    this.lastTickAt = this.deps.now();
    if (!this.settleAt(position, lead)) return;
    this.syncEngine(true, by);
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
    this.forgetPlace();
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
    this.passSince = null;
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
    const loop = this.loopNow();
    const isRound =
      loop !== null && this.position < loop.endSeconds && positionSeconds >= loop.endSeconds;
    if (isRound) {
      if (this.hasLoopedTooSoon(loop, 0)) return;
      // The loop is past the end of the audio that the song really has. Going
      // round it again would be silence for good, with Pause on the button.
      const isSilent = this.position - loop.startSeconds < SILENT_PASS_SECONDS;
      this.silentPasses = isSilent ? this.silentPasses + 1 : 0;
      if (this.silentPasses > 1) {
        this.silentPasses = 0;
        this.halt();
        this.deps.announceFailure(NOTHING_IN_LOOP);
        return;
      }
    }
    this.moveTo(isRound ? loop.startSeconds : positionSeconds, "", "set");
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
    const { heardAt = null } = this.deps.engine;
    if (heardAt !== null) this.position = heardAt;
    else if (!this.isWaiting) this.position += Math.max(0, now - this.lastTickAt) / 1000;
    this.lastTickAt = now;
  }

  /**
   * `advance` at any other moment than a tick. A pass that has ended since the
   * last one has come round here too, or what is done next would be done past
   * the loop.
   */
  private catchUp(): void {
    const before = this.position;
    this.advance();
    const loop = this.loopNow();
    if (loop !== null && before < loop.endSeconds && this.position >= loop.endSeconds) {
      this.position = this.roundLoop(loop, this.position);
    }
  }

  tick(): void {
    if (this.status !== "playing") return;
    const before = this.position;
    this.advance();
    const advanced = this.position;
    const loop = this.loopNow();
    if (loop !== null && before < loop.endSeconds && advanced >= loop.endSeconds) {
      if (this.hasLoopedTooSoon(loop, advanced - loop.endSeconds)) return;
      this.position = this.roundLoop(loop, advanced);
    } else if (this.audition === null && advanced >= this.plan.totalSeconds) {
      this.finish("");
      return;
    }
    if (!this.settleAt(this.position)) return;
    // A settle that moved the position is a jump the decks should follow at
    // once; an ordinary tick lets them be.
    this.syncEngine(this.position !== advanced);
    if (this.deps.engine.isTooSoon === true) this.stopTooSoon();
    else this.publish();
  }
}

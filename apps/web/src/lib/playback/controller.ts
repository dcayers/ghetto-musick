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
 */

import { formatDuration } from "../workspace-data.js";
import {
  EMPTY_PLAN,
  cutNotice,
  playBlocker,
  playBlockerFix,
  settle,
  skippedMessage,
  stepTarget,
  type PlaybackPlan,
} from "./plan.js";

export type TransportStatus = "stopped" | "playing" | "paused";

export interface TransportSnapshot {
  readonly status: TransportStatus;
  readonly positionSeconds: number;
  readonly plan: PlaybackPlan;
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

export class TransportController {
  private status: TransportStatus = "stopped";
  private position = 0;
  private plan: PlaybackPlan = EMPTY_PLAN;
  private setName = "";
  private lastTickAt = 0;
  private stopTicking: (() => void) | null = null;

  constructor(private readonly deps: TransportDeps) {}

  snapshot(): TransportSnapshot {
    return { status: this.status, positionSeconds: this.position, plan: this.plan };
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
      this.plan,
      this.position,
      this.status === "playing",
      this.nowSeconds(),
      jumped,
    );
  }

  /**
   * Moves to where there is something to hear, saying what was passed over.
   * Returns false when nothing is left, having ended the set.
   */
  private settleAt(position: number, lead = ""): boolean {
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

  private finish(lead: string): void {
    this.halt();
    this.deps.announce([lead, `End of ${this.setName}.`].filter(Boolean).join(" "));
  }

  /** Back to the start, silent, without a word. */
  private halt(): void {
    this.setTicking(false);
    this.status = "stopped";
    this.position = 0;
    this.deps.engine.reset();
    this.publish();
  }

  /**
   * The set changed under the transport, or a track turned out to be
   * unplayable. The position is kept: the clock is the set's, and an edit
   * that moves a track moves what is at 1:42, not the listener.
   */
  setPlan(plan: PlaybackPlan, setName: string): void {
    this.plan = plan;
    this.setName = setName;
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

  play(): void {
    if (this.status === "playing") return;
    const blocker = playBlocker(this.plan);
    if (blocker !== null) {
      // With what to do about it, where there is something: for a set of
      // Spotify tracks this press is how a sighted DJ finds out.
      const fix = playBlockerFix(this.plan);
      this.deps.announceFailure(
        `Cannot play ${this.setName}: ${blocker}.${fix === null ? "" : ` ${fix}`}`,
      );
      return;
    }
    const resuming = this.status === "paused";
    // Said with the start, while it can still be a surprise avoided.
    const lead = resuming
      ? ""
      : [`Playing ${this.setName}.`, cutNotice(this.plan)].filter(Boolean).join(" ");
    this.status = "playing";
    if (!this.settleAt(resuming ? this.position : 0, lead)) return;
    if (resuming) this.deps.announce(`Playing from ${formatDuration(this.position)}.`);
    this.setTicking(true);
    this.syncEngine(true);
    this.publish();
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

  /** Ends playback and returns to the start. */
  stop(): void {
    if (this.status === "stopped") return;
    this.halt();
    this.deps.announce("Playback stopped.");
  }

  /** As `stop`, but silent: for when the set itself went away. */
  abandon(): void {
    if (this.status !== "stopped") this.halt();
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

  seek(positionSeconds: number): void {
    if (this.status === "stopped") return;
    const clamped = Math.min(Math.max(0, positionSeconds), this.plan.totalSeconds);
    this.lastTickAt = this.deps.now();
    if (!this.settleAt(clamped)) return;
    this.syncEngine(true);
    this.publish();
  }

  /** The previous (-1) or next (1) track that has audio. */
  step(direction: -1 | 1): void {
    if (this.status === "stopped") return;
    const target = stepTarget(this.plan, this.position, direction);
    if (target === null) return;
    this.seek(target);
  }

  /** The clock's part of a tick: add the time that has passed. */
  private advance(): void {
    const now = this.deps.now();
    this.position += Math.max(0, now - this.lastTickAt) / 1000;
    this.lastTickAt = now;
  }

  tick(): void {
    if (this.status !== "playing") return;
    this.advance();
    if (this.position >= this.plan.totalSeconds) {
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

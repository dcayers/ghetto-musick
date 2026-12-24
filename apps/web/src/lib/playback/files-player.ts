/**
 * Everything played from files: the decks (`engine.ts`), and for a loop the
 * player that keeps it on the audio clock (`loop-player.ts`).
 *
 * The decks play first, always: they can start at once, and a loop's songs have
 * to be decoded before they can be played from memory. When that is done the
 * decks play on to the loop's end, and from there on it goes round in memory.
 * When it is turned off, the decks are started again unheard, brought into step
 * with what is sounding, and take over.
 *
 * Until the songs are decoded, and for a loop that cannot be played from memory
 * at all (`loop-audio.ts`), the decks go round it. The jump is then made at a
 * step of the transport and is heard as a skip. It still comes at the right
 * time, by the page's clock, and does not get later from one pass to the next.
 */

import type { PlaybackEngine } from "./engine.js";
import { DRIFT_TOLERANCE_SECONDS } from "./engine.js";
import type { Clip, LoopAudio, Stretch } from "./loop-audio.js";
import { AHEAD_SECONDS, EDGE_SECONDS, LoopPlayer, regionOf, stretchesOf } from "./loop-player.js";
import type { PlaybackPlan } from "./plan.js";

export interface Stage {
  readonly context: AudioContext;
  /** What every deck plays through. */
  readonly decks: GainNode;
}

/** A place this near to where the loop is, is where the loop is. */
const SAME_PLACE_SECONDS = 0.05;
/** The least time there has to be before the jump for it to be laid out. */
const LATEST_SECONDS = 0.05;
/** How long the decks are given to get into step before they take over as they are. */
const REHEARSAL_SECONDS = 2;

export class FilesPlayer {
  private readonly loop = new LoopPlayer();
  private clips: ReadonlyMap<string, Clip> = new Map();
  /** Clock time from which the decks have been getting ready to take over from the loop. */
  private rehearsingSince: number | null = null;
  /** When the decks are shut off, on the audio clock. Infinity while they are open. */
  private shutAt = Number.POSITIVE_INFINITY;
  private areDecksHeld = false;
  private needs: { of: PlaybackPlan; stretches: readonly Stretch[] | null } | null = null;

  constructor(
    private readonly engine: PlaybackEngine,
    private readonly audio: LoopAudio,
    private readonly stage: () => Stage | null,
  ) {}

  /** Where the loop has got to on the audio clock, or null while the decks go by the page's. */
  get heardAt(): number | null {
    return this.loop.isOn ? this.loop.tell() : null;
  }

  /** The songs of the plan's loop, in memory; null while they are not all there. */
  private hold(plan: PlaybackPlan, stage: Stage | null): ReadonlyMap<string, Clip> | null {
    const region = regionOf(plan);
    if (region === null || stage === null) return null;
    if (this.needs?.of !== plan) this.needs = { of: plan, stretches: stretchesOf(plan, region) };
    const { stretches } = this.needs;
    return stretches === null ? null : this.audio.hold(stretches, stage.context);
  }

  sync(
    plan: PlaybackPlan,
    positionSeconds: number,
    playing: boolean,
    nowSeconds: number,
    jumped = false,
  ): void {
    const stage = this.stage();
    const clips = this.hold(plan, stage);
    if (stage === null) {
      this.loop.stop();
      this.engine.sync(plan, positionSeconds, playing, nowSeconds, jumped);
      return;
    }
    if (!playing) {
      // Paused, the audio clock stands still and everything on it is held.
      const isHeld =
        this.loop.isOn &&
        !this.loop.isWaiting &&
        this.rehearsingSince === null &&
        clips !== null &&
        Math.abs(positionSeconds - this.loop.toldAt) < SAME_PLACE_SECONDS;
      if (isHeld) return;
      this.leave(stage);
      this.engine.sync(plan, positionSeconds, false, nowSeconds, jumped);
      this.areDecksHeld = true;
      return;
    }
    if (this.loop.isOn) this.goRound(stage, plan, clips, positionSeconds, nowSeconds, jumped);
    else this.playDecks(stage, plan, clips, positionSeconds, nowSeconds, jumped);
  }

  private playDecks(
    stage: Stage,
    plan: PlaybackPlan,
    clips: ReadonlyMap<string, Clip> | null,
    positionSeconds: number,
    nowSeconds: number,
    jumped: boolean,
  ): void {
    const region = regionOf(plan);
    this.open(stage);
    if (clips !== null && region !== null) {
      const { context } = stage;
      const lead = this.engine.leadOf(plan, positionSeconds);
      // Somewhere the decks are not, so there is nothing of theirs to wait for.
      const isElsewhere = lead === null || Math.abs(lead) > DRIFT_TOLERANCE_SECONDS;
      if (jumped && isElsewhere && positionSeconds >= region.startSeconds) {
        this.clips = new Map(clips);
        this.loop.start(context, plan, this.clips, positionSeconds);
        this.shut(stage, context.currentTime);
        this.quietDecks();
        return;
      }
      const left = region.endSeconds - positionSeconds - (lead ?? 0);
      if (!isElsewhere && left < AHEAD_SECONDS && left > LATEST_SECONDS) {
        this.clips = new Map(clips);
        // From where the deck is, which may be a little ahead of the clock or
        // behind it: the jump comes when the music gets there.
        this.loop.start(context, plan, this.clips, positionSeconds + lead, true);
        this.shut(stage, this.loop.endsAt);
      }
    }
    this.engine.sync(plan, positionSeconds, true, nowSeconds, jumped);
    this.areDecksHeld = true;
  }

  private goRound(
    stage: Stage,
    plan: PlaybackPlan,
    clips: ReadonlyMap<string, Clip> | null,
    positionSeconds: number,
    nowSeconds: number,
    jumped: boolean,
  ): void {
    const isMoved = jumped && Math.abs(positionSeconds - this.loop.toldAt) > SAME_PLACE_SECONDS;
    // Only the loop itself is in memory, and not what leads into it.
    if (positionSeconds < (regionOf(plan)?.startSeconds ?? 0) - SAME_PLACE_SECONDS) clips = null;
    if (clips === null && (isMoved || this.loop.isWaiting)) {
      this.leave(stage);
      this.engine.sync(plan, positionSeconds, true, nowSeconds, jumped);
      this.areDecksHeld = true;
      return;
    }
    if (clips !== null) {
      this.clips = new Map(clips);
      this.rehearsingSince = null;
    }
    this.loop.follow(plan, this.clips, positionSeconds);
    if (this.loop.isWaiting) {
      this.shut(stage, this.loop.endsAt);
      this.engine.sync(plan, positionSeconds, true, nowSeconds, jumped);
      return;
    }
    if (clips !== null) {
      this.quietDecks();
      return;
    }
    // Turned off, or moved to where there is more to decode: the decks are to
    // take over, and what is in memory plays on until they can.
    const isFirst = this.rehearsingSince === null;
    this.rehearsingSince ??= nowSeconds;
    this.areDecksHeld = true;
    this.engine.sync(plan, positionSeconds, true, nowSeconds, isFirst || jumped, true);
    if (
      this.engine.isInStep(plan, positionSeconds) ||
      nowSeconds - this.rehearsingSince > REHEARSAL_SECONDS
    ) {
      this.leave(stage);
    }
  }

  /** The loop falls silent and the decks can be heard. */
  private leave(stage: Stage): void {
    this.loop.stop();
    this.rehearsingSince = null;
    this.open(stage);
  }

  private quietDecks(): void {
    if (!this.areDecksHeld) return;
    this.areDecksHeld = false;
    this.engine.reset();
  }

  private open({ context, decks }: Stage): void {
    if (this.shutAt === Number.POSITIVE_INFINITY) return;
    const now = context.currentTime;
    const isShut = now >= this.shutAt;
    this.shutAt = Number.POSITIVE_INFINITY;
    decks.gain.cancelScheduledValues(0);
    decks.gain.setValueAtTime(isShut ? 0 : 1, now);
    decks.gain.linearRampToValueAtTime(1, now + EDGE_SECONDS);
  }

  /** Shuts the decks off at a moment, as the loop's first pass begins. */
  private shut({ context, decks }: Stage, at: number): void {
    if (this.shutAt === at) return;
    const now = context.currentTime;
    const isShut = now >= this.shutAt;
    this.shutAt = at;
    if (isShut) return;
    decks.gain.cancelScheduledValues(0);
    decks.gain.setValueAtTime(1, now);
    decks.gain.setValueAtTime(1, Math.max(at, now));
    decks.gain.linearRampToValueAtTime(0, Math.max(at, now) + EDGE_SECONDS);
  }

  /** Stops everything and lets go of the decks' files. The loop's songs are kept for the next Play. */
  reset(): void {
    this.loop.stop(0.015);
    this.rehearsingSince = null;
    this.areDecksHeld = false;
    // Shut, they stay so until they are next played: they take a moment to
    // fall silent, and may have been getting ready where nobody could hear.
    this.engine.reset();
  }

  /** Lets go of the loop's songs, once there is no loop to play. */
  forgetLoop(): void {
    if (!this.loop.isOn) this.audio.clear();
  }

  /** As `PlaybackEngine.replaceDecks`: the context they and the loop were on is gone. */
  replaceDecks(): void {
    this.loop.stop();
    this.audio.clear();
    this.rehearsingSince = null;
    this.shutAt = Number.POSITIVE_INFINITY;
    this.engine.replaceDecks();
  }
}

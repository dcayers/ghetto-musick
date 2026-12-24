/**
 * The Spotify side of Play: one remote control, kept in step with the plan.
 *
 * FlowGraph does not play Spotify's audio. A track the library knows by its
 * Spotify id is played by the listener's own Spotify app, and this module is
 * what tells it to: play this track from here, pause. The commands go to
 * FlowGraph's API, which holds the access token and passes them on (ADR-0014).
 *
 * It is driven exactly as `engine.ts` is — told where the transport's clock is
 * and whether it is running — and the two sit side by side: that one owns the
 * tracks played from files, this one the tracks Spotify plays. The plan never
 * has both sounding at once (`plan.ts`, "Tracks on Spotify").
 *
 * ## What is different about a remote
 *
 *  - **It is slow.** A command takes a few tenths of a second to land, and
 *    there is no telling exactly how many. So nothing here is done ahead of
 *    time to hide that: a start is sent when the track is due and is heard a
 *    moment late. A *stop* before a file comes in is the one thing sent early,
 *    because the alternative is the two sounding together for that moment,
 *    which is the overlap Spotify's policy forbids. A short gap is the price.
 *    Early is only a guess at the delay, and a press of Next gives no warning
 *    at all, so a file that is due also waits for the answer (`blocking`).
 *  - **Someone else holds the controls too.** The listener can pause Spotify,
 *    or put something else on, from the app itself. That is found by asking
 *    Spotify every few seconds, and when it has happened the transport is told
 *    and nothing more is sent: their Spotify is theirs. So a pause is only
 *    ever sent for something that this started (`ours`), and where that is not
 *    known Spotify is asked first (`askBeforeStopping`).
 *  - **Its copy of a track may be shorter** than the length the library has
 *    for it. Left alone the set would sit in silence until the clock caught
 *    up, so the transport is moved on when Spotify's copy runs out. Only near
 *    the end of that copy can it have run out: near an out point or a cut, a
 *    pause is the listener's.
 */

import { firstInLoop } from "./loop.js";
import {
  MOVE_ON_SECONDS,
  goOf,
  isAudible,
  runOf,
  songSecondsAt,
  soundingAt,
  type PlaybackPlan,
} from "./plan.js";

export interface SpotifyStarted {
  readonly spotifyId: string;
  /** The track on Spotify, for the link its policy asks for. */
  readonly url: string;
  /** Where it is sounding: the listener's own name for the device. */
  readonly deviceName: string;
}

export interface SpotifyObserved {
  /** Null when the account has no Spotify open anywhere. */
  readonly deviceName: string | null;
  readonly isPlaying: boolean;
  readonly progressSeconds: number | null;
  readonly item: {
    readonly spotifyId: string;
    readonly title: string;
    readonly artist: string;
    readonly album: string | null;
    readonly durationSeconds: number | null;
    readonly artworkUrl: string | null;
    readonly url: string;
  } | null;
}

/**
 * A command that was answered with a no: Spotify was not told, or would not.
 *
 * Any other rejection leaves it open whether the command arrived. The answer
 * may be all that was lost.
 */
export class SpotifyRefusal extends Error {}

/**
 * FlowGraph's API, as far as this module uses it. A rejection's message is
 * shown to the DJ, and a `SpotifyRefusal` says that nothing came of it.
 */
export interface SpotifyCommands {
  play(trackId: string, positionMs: number): Promise<SpotifyStarted>;
  pause(): Promise<void>;
  observe(): Promise<SpotifyObserved>;
}

/** What Spotify is playing for us, for the transport to show. */
export interface SpotifyNowPlaying {
  readonly trackId: string;
  readonly url: string;
  readonly deviceName: string | null;
  /** Spotify's own details and artwork, once it has been asked. */
  readonly title: string | null;
  readonly artist: string | null;
  readonly album: string | null;
  readonly artworkUrl: string | null;
}

/**
 * Why Spotify stopped doing what it was asked.
 *
 *  - `paused`   — paused from the Spotify app.
 *  - `replaced` — something else was put on there.
 *  - `closed`   — Spotify is no longer open on any device.
 */
export type SpotifyInterruption = "paused" | "replaced" | "closed";

export interface SpotifyRemoteOptions {
  readonly commands: SpotifyCommands;
  /** A command failed. The transport should hold; the message says why. */
  readonly onFailure: (message: string) => void;
  /** The listener took over in Spotify. The transport should hold. */
  readonly onInterrupted: (why: SpotifyInterruption) => void;
  /** Spotify's copy of the track ran out early: move the transport to here. */
  readonly onEnded: (untilSeconds: number) => void;
  readonly onNowPlaying: (now: SpotifyNowPlaying | null) => void;
  /** Runs a callback after the current `sync` has finished. */
  readonly defer?: (callback: () => void) => void;
}

/** How late a command is assumed to land until one has been measured. */
export const ASSUMED_LATENCY_SECONDS = 0.6;
/** The most a measurement is believed: past this something else is wrong. */
export const MAX_LATENCY_SECONDS = 2;
/** Added to the latency when stopping ahead of a file, so a slow stop still lands first. */
export const STOP_MARGIN_SECONDS = 0.4;
/** How far the plan and Spotify may disagree about the place before it is told again. */
export const RESTART_TOLERANCE_SECONDS = 1.5;
/** How long after a start before Spotify is first asked what it is doing. */
export const FIRST_LOOK_SECONDS = 2;
/** How often after that. Spotify's quota for a personal app is unpublished, so: gently. */
export const LOOK_EVERY_SECONDS = 5;
/** A track this close to the end of Spotify's copy that has stopped is taken to have finished. */
export const END_WINDOW_SECONDS = LOOK_EVERY_SECONDS + 2;
/**
 * How long a file waits for Spotify to say it has stopped. Longer than a rate
 * limit that the server waits out, and a start that was already on its way.
 */
export const STOP_PATIENCE_SECONDS = 8;
/** How far Spotify may drift from the clock before it is put back. */
export const DRIFT_TOLERANCE_SECONDS = 3;
/** The least time between two such corrections. */
export const CORRECTION_INTERVAL_SECONDS = 10;

interface Want {
  readonly key: string;
  readonly trackId: string;
  readonly title: string;
  readonly artist: string;
  /** Seconds into the track the clock is at. */
  readonly offset: number;
  /** Seconds into the track at which the plan stops it. */
  readonly stopOffset: number;
  /** The whole track's length as the library has it, wherever the plan stops it. */
  readonly wholeSeconds: number | null;
  /** The clock time of that stop. */
  readonly untilSeconds: number;
  /** True when the next thing heard is another Spotify track. */
  readonly continues: boolean;
}

/**
 * Something Spotify may be playing because of us. By Spotify's id for it, or,
 * for a start that was never answered, by the names the library has: the id is
 * in the answer.
 */
type Ours = { readonly spotifyId: string } | { readonly title: string; readonly artist: string };

/** What Spotify has said about its copy of a track. */
interface Copy {
  readonly spotifyId: string;
  /** Null until it has been asked what it is playing. */
  readonly lengthSeconds: number | null;
}

interface Held {
  readonly key: string;
  readonly trackId: string;
  /**
   *  - `starting`  — a play has been sent and not answered.
   *  - `playing`   — Spotify said it started.
   *  - `pausing`   — a pause has been sent and not answered.
   *  - `paused`    — paused, by us or from the app.
   *  - `unknown`   — a start failed, or Spotify moved on by itself: it may
   *                  be making sound we started and should be stopped.
   *  - `unsure`    — a start failed, and what is on may as well be the
   *                  listener's. Spotify is asked before it is told anything.
   *  - `unstopped` — a pause failed, or Spotify could not say. It may be
   *                  sounding still, and is left alone unless a file has to
   *                  wait for it.
   */
  state: "starting" | "playing" | "pausing" | "paused" | "unknown" | "unsure" | "unstopped";
  /**
   * What it may be playing because of us: this track, and the one before it
   * until Spotify has said that this one replaced it.
   */
  ours: readonly Ours[];
  /**
   * The one before it was not being watched any more when this was sent, so
   * the listener may have put on something of their own since.
   */
  readonly isStale: boolean;
  /** Clock time the play was sent, and where in the track the plan was then. */
  readonly startedAt: number;
  readonly offsetAtStart: number;
  /** Clock time of the last deliberate re-send, for drift corrections. */
  readonly correctedAt: number;
  readonly wholeSeconds: number | null;
  untilSeconds: number;
  /** The latency has been measured from this start. */
  measured: boolean;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

function messageOf(error: unknown): string {
  return error instanceof Error && error.message !== ""
    ? error.message
    : "Spotify could not be reached.";
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function isAmong(ours: readonly Ours[], item: NonNullable<SpotifyObserved["item"]>): boolean {
  return ours.some((song) =>
    "spotifyId" in song
      ? song.spotifyId === item.spotifyId
      : sameName(song.title, item.title) && sameName(song.artist, item.artist),
  );
}

export class SpotifyRemote {
  private want: Want | null = null;
  private held: Held | null = null;
  /** A command is in flight. Only one ever is: the next is decided when it lands. */
  private busy = false;
  private looking = false;
  private nextLookAt = Number.POSITIVE_INFINITY;
  private now = 0;
  private latency = ASSUMED_LATENCY_SECONDS;
  /**
   * A track whose start has just failed. Not tried again until the transport
   * has stopped and been started, so a failure cannot repeat twenty times a
   * second for as long as the clock runs.
   */
  private refused: string | null = null;
  /** By track. Kept, so that a song is not asked for past the end of its copy. */
  private readonly copies = new Map<string, Copy>();
  /** Clock time `onEnded` was last called. */
  private endedAt = Number.NEGATIVE_INFINITY;
  /** The clock is where a file should be heard. */
  private fileDue = false;
  /** Clock time from which a file has waited for Spotify to stop. */
  private blockedSince: number | null = null;
  /** The DJ has been told that Spotify did not stop for the file that is due. */
  private gaveUp = false;
  private shown: SpotifyNowPlaying | null = null;
  private readonly defer: (callback: () => void) => void;

  constructor(private readonly options: SpotifyRemoteOptions) {
    this.defer = options.defer ?? ((callback) => queueMicrotask(callback));
  }

  /** True while Spotify is doing something this told it to. */
  get commanding(): boolean {
    const state = this.held?.state ?? "paused";
    return state !== "paused" && state !== "unsure" && state !== "unstopped";
  }

  /**
   * True while a file is due and Spotify may still be making sound that this
   * started. The file has to wait, and the clock with it.
   */
  get blocking(): boolean {
    return this.fileDue && this.held !== null && this.held.state !== "paused";
  }

  /**
   * Brings Spotify into line with the clock. Same shape as `PlaybackEngine.sync`.
   */
  sync(plan: PlaybackPlan, positionSeconds: number, playing: boolean, nowSeconds: number): void {
    this.now = nowSeconds;
    if (!playing) this.refused = null;
    this.fileDue =
      playing && soundingAt(plan, positionSeconds).some(({ entry }) => entry.medium === "file");
    if (!this.fileDue) this.gaveUp = false;

    let want = playing ? wantedAt(plan, positionSeconds) : null;
    const held = this.held;

    if (want !== null) {
      if (held !== null && held.key === want.key) held.untilSeconds = want.untilSeconds;

      const length = this.copies.get(want.trackId)?.lengthSeconds ?? null;
      // Spotify's copy is shorter than the plan's length for the track.
      if (length !== null && length < want.stopOffset - 0.25) {
        if (want.offset >= length - (want.continues ? 0.2 : 0)) {
          this.end(want);
          // The next song replaces whatever is on, so there is nothing to
          // stop first, and there is nothing of this one to start. What is
          // wanted is as it was until the transport has moved.
          if (want.continues) return;
        }
        want = { ...want, stopOffset: length };
      }
    }

    // Before a file, or the end of the set, the stop is sent early: it has to
    // have landed by the time anything else is heard.
    if (
      want !== null &&
      !want.continues &&
      want.stopOffset - want.offset <= this.latency + STOP_MARGIN_SECONDS
    ) {
      want = null;
    }

    this.want = want;
    this.reconcile();
    this.waitForQuiet();
    this.look();
  }

  /** The transport stopped: stop Spotify too, and show nothing. */
  reset(): void {
    this.want = null;
    this.refused = null;
    this.endedAt = Number.NEGATIVE_INFINITY;
    this.fileDue = false;
    this.gaveUp = false;
    this.blockedSince = null;
    this.publish(null);
    this.reconcile();
  }

  private expected(held: Held): number {
    return held.offsetAtStart + (this.now - held.startedAt);
  }

  private reconcile(): void {
    if (this.busy) return;
    const { want, held } = this;

    if (want === null) {
      if (held === null || held.state === "paused") return;
      if (held.state === "unsure") this.askBeforeStopping(held);
      else if (held.state !== "unstopped") this.sendPause(held);
      else if (this.fileDue && !this.gaveUp) this.askBeforeStopping(held);
      return;
    }
    if (want.key === this.refused) return;

    if (
      held === null ||
      held.key !== want.key ||
      held.state !== "playing" ||
      Math.abs(this.expected(held) - want.offset) > RESTART_TOLERANCE_SECONDS
    ) {
      this.sendPlay(want);
    }
  }

  private sendPlay(want: Want): void {
    const previous = this.held?.state === "paused" ? null : this.held;
    const held: Held = {
      key: want.key,
      trackId: want.trackId,
      state: "starting",
      startedAt: this.now,
      offsetAtStart: want.offset,
      correctedAt: this.now,
      ours: previous?.ours ?? [],
      isStale: previous?.state === "unsure" || previous?.state === "unstopped",
      wholeSeconds: want.wholeSeconds,
      untilSeconds: want.untilSeconds,
      measured: false,
    };
    this.held = held;

    this.run(
      this.options.commands
        .play(want.trackId, Math.max(0, Math.round(want.offset * 1000)))
        .then((started) => {
          held.state = "playing";
          held.ours = [{ spotifyId: started.spotifyId }];
          this.copies.set(held.trackId, {
            spotifyId: started.spotifyId,
            lengthSeconds: this.copies.get(held.trackId)?.lengthSeconds ?? null,
          });
          this.nextLookAt = this.now + FIRST_LOOK_SECONDS;
          // Not shown for a start the transport has since stopped: the stop
          // that follows it is already decided.
          if (this.want !== null && this.want.key === held.key) {
            this.publish({
              trackId: held.trackId,
              url: started.url,
              deviceName: started.deviceName,
              title: null,
              artist: null,
              album: null,
              artworkUrl: null,
            });
          }
        }),
      (message, error) => {
        this.notStarted(held, want, error instanceof SpotifyRefusal);
        // As for a start that worked: by now the transport may have stopped,
        // or be on another song. Then this is not why that song is silent,
        // and refusing this one would leave the next Play waiting for a stop
        // that has already been.
        if (this.want === null || this.want.key !== held.key) return;
        this.refused = held.key;
        this.options.onFailure(message);
      },
    );
  }

  /**
   * What a start that failed leaves on, and so what may be done about it.
   *
   * Whatever Spotify was doing before, it may still be doing. When that is a
   * song of ours that was on until now, it is stopped. When it can be the
   * listener's own music, Spotify is asked first. And when the start was
   * refused with nothing of ours before it, it can only be the listener's:
   * FlowGraph has nothing on there, and sends nothing.
   */
  private notStarted(held: Held, want: Want, isRefused: boolean): void {
    if (isRefused && held.ours.length === 0) {
      this.held = null;
      return;
    }
    held.state = held.ours.length > 0 && !held.isStale ? "unknown" : "unsure";
    if (isRefused) return;
    const spotifyId = this.copies.get(want.trackId)?.spotifyId;
    held.ours = [
      ...held.ours,
      spotifyId === undefined ? { title: want.title, artist: want.artist } : { spotifyId },
    ];
  }

  private sendPause(held: Held): void {
    // A stop that only tidies up after a failure has nothing new to report.
    const tidying = held.state === "unknown";
    held.state = "pausing";

    this.run(
      this.options.commands.pause().then(() => {
        held.state = "paused";
      }),
      (message) => {
        // Given up on, not retried: with the network down a retry would loop.
        held.state = "unstopped";
        // The DJ has pressed Play since. The start that follows replaces what
        // did not stop, and holding the transport now would lose it.
        if (this.want !== null) return;
        const why = `Spotify did not pause. ${message}`;
        if (this.fileDue) this.sayNotStopped(why);
        else if (!tidying) this.options.onFailure(why);
      },
    );
  }

  /** A file has waited too long to be left waiting without a word. */
  private waitForQuiet(): void {
    if (!this.blocking) {
      this.blockedSince = null;
      return;
    }
    this.blockedSince ??= this.now;
    if (this.gaveUp || this.now - this.blockedSince < STOP_PATIENCE_SECONDS) return;
    this.gaveUp = true;
    this.defer(() => this.sayNotStopped("Spotify did not pause. It has not answered."));
  }

  private sayNotStopped(why: string): void {
    this.gaveUp = true;
    this.options.onFailure(`${why} Pause it there, then press Play.`);
  }

  /**
   * What is on may be ours, and may be the listener's. Either a start failed
   * without a word on whether it arrived, or a pause failed earlier, the DJ
   * was told, and now a file is due again.
   *
   * Spotify is asked before it is told anything: the listener may have paused
   * it, or have something of their own on. That is not ours to stop, and a
   * file is not started over it either. When Spotify cannot even be asked,
   * nothing is sent. A file that is due then waits for the DJ to see to it,
   * and the next press of Play is taken as their word that it is quiet, or a
   * lost connection would take the files with it.
   */
  private askBeforeStopping(held: Held): void {
    const isSecondTry = held.state === "unstopped";
    held.state = "unstopped";
    const letGo = () => {
      if (this.held === held) this.held = null;
    };
    this.run(
      this.options.commands.observe().then((seen) => {
        if (seen.deviceName === null || !seen.isPlaying) {
          // Quiet now, which is all a file needs. Without one due it is kept
          // in mind: a start that was lost on the way may be late, not gone.
          if (this.fileDue) letGo();
        } else if (seen.item !== null && isAmong(held.ours, seen.item)) {
          // Stopped by the `reconcile` that follows.
          held.state = "unknown";
        } else if (this.fileDue) {
          this.sayNotStopped("Spotify is playing something else.");
        }
      }),
      (message) => {
        if (isSecondTry) letGo();
        else if (this.fileDue) {
          this.sayNotStopped(`Spotify may still be playing, and could not be asked. ${message}`);
        }
      },
    );
  }

  private run(work: Promise<void>, failed: (message: string, error: unknown) => void): void {
    this.busy = true;
    work
      .catch((error: unknown) => failed(messageOf(error), error))
      .finally(() => {
        this.busy = false;
        // The plan may have moved on while the command was in flight.
        this.reconcile();
      });
  }

  private end({ untilSeconds }: Pick<Want, "untilSeconds">): void {
    if (this.now - this.endedAt < MOVE_ON_SECONDS) return;
    this.endedAt = this.now;
    this.defer(() => this.options.onEnded(untilSeconds));
  }

  private publish(now: SpotifyNowPlaying | null): void {
    if (now === null && this.shown === null) return;
    this.shown = now;
    this.options.onNowPlaying(now);
  }

  /* ----------------------------------------------------------- looking -- */

  private look(): void {
    const held = this.held;
    if (
      this.busy ||
      this.looking ||
      held === null ||
      held.state !== "playing" ||
      this.now < this.nextLookAt
    ) {
      return;
    }
    this.looking = true;
    const done = () => {
      this.looking = false;
      this.nextLookAt = this.now + LOOK_EVERY_SECONDS;
    };
    this.options.commands.observe().then(
      (seen) => {
        done();
        this.observed(held, seen);
      },
      // A look that failed says nothing about the music. The next one may work,
      // and a command that fails will say so itself.
      done,
    );
  }

  private observed(held: Held, seen: SpotifyObserved): void {
    // Stale: a command has gone out since the question was asked.
    if (this.held !== held || held.state !== "playing" || this.busy) return;

    if (seen.deviceName === null) {
      this.held = null;
      this.publish(null);
      this.options.onInterrupted("closed");
      return;
    }

    const copy = this.copies.get(held.trackId);
    const item = seen.item !== null && seen.item.spotifyId === copy?.spotifyId ? seen.item : null;
    if (item !== null) {
      if (item.durationSeconds !== null) {
        this.copies.set(held.trackId, {
          spotifyId: item.spotifyId,
          lengthSeconds: item.durationSeconds,
        });
      }
      this.publish({
        trackId: held.trackId,
        url: item.url,
        deviceName: seen.deviceName,
        title: item.title,
        artist: item.artist,
        album: item.album,
        artworkUrl: item.artworkUrl,
      });
    }

    const expected = this.expected(held);
    // The end of the song itself, not of what the plan plays of it. A song
    // that an out point, a cut or an audition stops early cannot have run out
    // there, so what happened is something the listener did.
    const length = item?.durationSeconds ?? copy?.lengthSeconds ?? held.wholeSeconds;
    const nearEnd = length !== null && expected >= length - END_WINDOW_SECONDS;

    if (item === null) {
      if (nearEnd) {
        // The track ran out and Spotify went on to something of its own
        // choosing. That is sound we started, so it is ours to stop.
        held.state = "unknown";
        if (seen.item !== null) held.ours = [...held.ours, { spotifyId: seen.item.spotifyId }];
        this.end(held);
      } else {
        this.held = null;
        this.publish(null);
        this.options.onInterrupted("replaced");
      }
      return;
    }

    if (!seen.isPlaying) {
      held.state = "paused";
      if (nearEnd) this.end(held);
      else this.options.onInterrupted("paused");
      return;
    }

    if (seen.progressSeconds === null) return;
    const drift = seen.progressSeconds - expected;

    if (!held.measured) {
      held.measured = true;
      // Behind by a little is the command's own delay, and is what the early
      // stop has to allow for next time.
      if (drift < 0 && drift > -DRIFT_TOLERANCE_SECONDS) {
        this.latency = clamp(-drift, 0.2, MAX_LATENCY_SECONDS);
      }
    }

    const want = this.want;
    if (
      want !== null &&
      want.key === held.key &&
      Math.abs(drift) > DRIFT_TOLERANCE_SECONDS &&
      this.now - held.correctedAt >= CORRECTION_INTERVAL_SECONDS
    ) {
      this.sendPlay(want);
    }
  }
}

/** The Spotify track the plan has sounding at a moment, if there is one. */
function wantedAt(plan: PlaybackPlan, positionSeconds: number): Want | null {
  const sounding = soundingAt(plan, positionSeconds).find(
    ({ entry }) => entry.medium === "spotify",
  );
  if (!sounding) return null;

  const { entry, offsetSeconds } = sounding;
  // A song that was split is one song to Spotify. It is told to play it once,
  // and what comes after it is what comes after the last part of it.
  const last = runOf(plan, entry).at(-1)!;
  // At the end of a loop that is what the loop starts over with: with Spotify at
  // both ends the jump is the one command to play from there, and no pause.
  const next =
    plan.entries.find((other) => other.index > last.index && isAudible(other)) ??
    firstInLoop(plan);
  return {
    key: goOf(plan, entry),
    trackId: entry.trackId,
    title: entry.title,
    artist: entry.artist,
    offset: offsetSeconds,
    stopOffset: songSecondsAt(last, last.soundUntilSeconds),
    wholeSeconds: entry.audioSeconds,
    untilSeconds: last.soundUntilSeconds,
    continues: next?.medium === "spotify",
  };
}

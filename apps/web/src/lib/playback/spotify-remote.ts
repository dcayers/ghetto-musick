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
 *  - **Someone else holds the controls too.** The listener can pause Spotify,
 *    or put something else on, from the app itself. That is found by asking
 *    Spotify every few seconds, and when it has happened the transport is told
 *    and nothing more is sent: their Spotify is theirs.
 *  - **Its copy of a track may be shorter** than the length the library has
 *    for it. Left alone the set would sit in silence until the clock caught
 *    up, so the transport is moved on when Spotify's copy runs out.
 */

import { isAudible, songSecondsAt, soundingAt, type PlaybackPlan } from "./plan.js";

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

/** FlowGraph's API, as far as this module uses it. A rejection's message is shown to the DJ. */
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
/** A track this close to its end that has stopped is taken to have finished. */
export const END_WINDOW_SECONDS = LOOK_EVERY_SECONDS + 2;
/** How far Spotify may drift from the clock before it is put back. */
export const DRIFT_TOLERANCE_SECONDS = 3;
/** The least time between two such corrections. */
export const CORRECTION_INTERVAL_SECONDS = 10;

interface Want {
  readonly key: string;
  readonly trackId: string;
  /** Seconds into the track the clock is at. */
  readonly offset: number;
  /** Seconds into the track at which the plan stops it. */
  readonly stopOffset: number;
  /** The clock time of that stop. */
  readonly untilSeconds: number;
  /** True when the next thing heard is another Spotify track. */
  readonly continues: boolean;
}

interface Held {
  readonly key: string;
  readonly trackId: string;
  /**
   *  - `starting` — a play has been sent and not answered.
   *  - `playing`  — Spotify said it started.
   *  - `paused`   — paused, by us or from the app.
   *  - `unknown`  — a command failed, or Spotify moved on by itself: it may
   *                 be making sound we started and should be stopped.
   */
  state: "starting" | "playing" | "paused" | "unknown";
  /** Clock time the play was sent, and where in the track the plan was then. */
  readonly startedAt: number;
  readonly offsetAtStart: number;
  /** Clock time of the last deliberate re-send, for drift corrections. */
  readonly correctedAt: number;
  spotifyId: string | null;
  /** Spotify's own length for its copy, once it has said. */
  lengthSeconds: number | null;
  stopOffset: number;
  untilSeconds: number;
  /** The latency has been measured from this start. */
  measured: boolean;
  /** `onEnded` has been called for it. */
  ended: boolean;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

function messageOf(error: unknown): string {
  return error instanceof Error && error.message !== ""
    ? error.message
    : "Spotify could not be reached.";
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
  private shown: SpotifyNowPlaying | null = null;
  private readonly defer: (callback: () => void) => void;

  constructor(private readonly options: SpotifyRemoteOptions) {
    this.defer = options.defer ?? ((callback) => queueMicrotask(callback));
  }

  /** True while Spotify may be making sound that this started. */
  get commanding(): boolean {
    return this.held !== null && this.held.state !== "paused";
  }

  /**
   * Brings Spotify into line with the clock. Same shape as `PlaybackEngine.sync`.
   */
  sync(plan: PlaybackPlan, positionSeconds: number, playing: boolean, nowSeconds: number): void {
    this.now = nowSeconds;
    if (!playing) this.refused = null;

    let want = playing ? wantedAt(plan, positionSeconds) : null;
    const held = this.held;

    if (want !== null && held !== null && held.key === want.key) {
      held.stopOffset = want.stopOffset;
      held.untilSeconds = want.untilSeconds;

      const length = held.lengthSeconds;
      // Spotify's copy is shorter than the plan's length for the track.
      if (length !== null && length < want.stopOffset - 0.25) {
        if (want.offset >= length - (want.continues ? 0.2 : 0)) this.end(held);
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
    this.look();
  }

  /** The transport stopped: stop Spotify too, and show nothing. */
  reset(): void {
    this.want = null;
    this.refused = null;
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
      if (held !== null && held.state !== "paused") this.sendPause(held);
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
    const previous = this.held;
    const held: Held = {
      key: want.key,
      trackId: want.trackId,
      state: "starting",
      startedAt: this.now,
      offsetAtStart: want.offset,
      correctedAt: this.now,
      spotifyId: null,
      // Kept across a seek within the same track: its length has not changed.
      lengthSeconds: previous !== null && previous.key === want.key ? previous.lengthSeconds : null,
      stopOffset: want.stopOffset,
      untilSeconds: want.untilSeconds,
      measured: false,
      ended: false,
    };
    this.held = held;

    this.run(
      this.options.commands
        .play(want.trackId, Math.max(0, Math.round(want.offset * 1000)))
        .then((started) => {
          held.state = "playing";
          held.spotifyId = started.spotifyId;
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
      (message) => {
        // Whatever Spotify was doing before, it may still be doing.
        held.state = "unknown";
        this.refused = held.key;
        this.options.onFailure(message);
      },
    );
  }

  private sendPause(held: Held): void {
    // A stop that only tidies up after a failure has nothing new to report.
    const tidying = held.state === "unknown";
    held.state = "paused";

    this.run(this.options.commands.pause(), (message) => {
      // Given up on, not retried: with the network down a retry would loop.
      if (this.held === held) this.held = null;
      if (!tidying) this.options.onFailure(`Spotify did not pause. ${message}`);
    });
  }

  private run(work: Promise<void>, failed: (message: string) => void): void {
    this.busy = true;
    work
      .catch((error: unknown) => failed(messageOf(error)))
      .finally(() => {
        this.busy = false;
        // The plan may have moved on while the command was in flight.
        this.reconcile();
      });
  }

  private end(held: Held): void {
    if (held.ended) return;
    held.ended = true;
    const until = held.untilSeconds;
    this.defer(() => this.options.onEnded(until));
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

    const item = seen.item !== null && seen.item.spotifyId === held.spotifyId ? seen.item : null;
    if (item !== null) {
      if (item.durationSeconds !== null) held.lengthSeconds = item.durationSeconds;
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
    const stop = Math.min(held.stopOffset, held.lengthSeconds ?? Number.POSITIVE_INFINITY);
    const nearEnd = expected >= stop - END_WINDOW_SECONDS;

    if (item === null) {
      if (nearEnd) {
        // The track ran out and Spotify went on to something of its own
        // choosing. That is sound we started, so it is ours to stop.
        held.state = "unknown";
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
  const next = plan.entries.find((other) => other.index > entry.index && isAudible(other));
  return {
    key: `${entry.index}:${entry.trackId}`,
    trackId: entry.trackId,
    offset: offsetSeconds,
    stopOffset: songSecondsAt(entry, entry.soundUntilSeconds),
    untilSeconds: entry.soundUntilSeconds,
    continues: next !== undefined && next.medium === "spotify",
  };
}

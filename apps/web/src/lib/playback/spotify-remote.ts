/**
 * The Spotify side of Play: one remote control, kept in step with the plan.
 *
 * FlowGraph does not play Spotify's audio. A track the library knows by its
 * Spotify id is played by the listener's own Spotify, in its app or in this
 * browser tab, and this module is what tells it to: play this track from here,
 * pause. The commands go to FlowGraph's API, which passes them on (ADR-0014).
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
 *    up, so the transport is moved on when Spotify's copy runs out. Whether it
 *    ran out or was paused, Spotify does not say, so both the clock and what it
 *    says of its place have to agree that it is over (`hasRunOut`). When they
 *    do not, the pause is the listener's.
 *
 * ## Round and round
 *
 * In a loop the same few commands come again at every pass, with nobody at the
 * controls of FlowGraph. A look from seconds ago is not good enough for them:
 * what the listener has done since would be undone, every time round. So
 * Spotify is asked just before each of them, and the command goes when the
 * answer is that the music is still ours (`mayGo`). The question is sent as long
 * ahead as an answer takes. When it is later than that, the clock waits for it,
 * for as long as Spotify answers at all. What the DJ presses here is sent at once.
 *
 * All that begins where the loop does. A set on its way to a loop goes by the
 * rules of the set, however near the loop is. A song that starts just where the
 * loop does is the first of the loop's own.
 *
 * ## After a stretch without Spotify
 *
 * While a file plays nothing of ours is on Spotify, so it is not looked at, and
 * the listener may have put on something of their own. So a set that comes to a
 * song on Spotify by itself asks once what is on, ahead of the song
 * (`Entrance`). Music that is not ours is left on, and the set is held. That
 * was heard ahead of the song, and the music can be over by then, so it is asked
 * once more at the song before the set is held for it. No answer holds up
 * nothing: the set was playing, and goes on.
 *
 * ## Who moved the clock
 *
 * Only a press is sent without a question, and only a press takes back one that
 * is out. The place does not tell a press from the rest: an edit moves it, and
 * Play can be pressed right where the set waits. So it is passed in (`MovedBy`).
 * A press is always carried out when the DJ could tell the difference: for
 * another place than the song is at, and for another device.
 *
 * Many presses in a row are two plays a second at the most, and the last of them
 * is always sent.
 *
 * An edit is no word on what is on in Spotify, so it is asked before it is told
 * of one. A key that is held down makes many of them. They are gathered (`Edit`)
 * while our song plays on where it was, and are one play in the end. What comes
 * of edits is among the plays that nobody pressed for, and those are held to so
 * many a minute.
 *
 * An edit waits only for as long as our song is heard where it was. Once that is
 * over the song goes on from its new place, or the set is held when there may be
 * no more plays. And a song that the clock has come to by itself is no edit,
 * whatever is being edited just then.
 *
 * ## When the set is over
 *
 * Only a press of Pause or Stop pauses Spotify without a question. A set that
 * ends in any other way, at its end or by an edit, may end with the listener's
 * own music on. When that cannot be found out nothing is stopped, and the DJ is
 * told which song may still be playing (`Held.isAtEnd`).
 *
 * Spotify may go on to a song of its own when ours is over, and that is not ours
 * to stop. So at the end of the set the pause has to be there in time, and the
 * question goes ahead of it by as much as the slowest of the last answers took.
 */

import {
  MOST_PLAYS_A_MINUTE,
  firstInLoop,
  mostInAMinute,
  playsAhead,
} from "./loop.js";
import {
  MOVE_ON_SECONDS,
  goOf,
  heardSeconds,
  isAudible,
  nextAudible,
  nextThrough,
  runOf,
  settle,
  songSecondsAt,
  soundingAt,
  type MovedBy,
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

/**
 * Why the set cannot go on.
 *
 *  - `theirs`   — the listener's own music is on where a song would start.
 *  - `sounding` — Spotify may be playing where a file should be heard, or
 *                 silence. That is so after a Stop as well.
 *  - `failed`   — a song did not start, or Spotify could not be asked, or may
 *                 not be told to play again yet.
 */
export type HeldBecause = "theirs" | "sounding" | "failed";

export interface SpotifyRemoteOptions {
  readonly commands: SpotifyCommands;
  /** The transport should hold. The message says what is wrong, and what to do about it. */
  readonly onFailure: (message: string, why: HeldBecause) => void;
  /** The listener took over in Spotify. The transport should hold. */
  readonly onInterrupted: (why: SpotifyInterruption) => void;
  /** Spotify's copy of the track ran out early: move the transport to here. */
  readonly onEnded: (untilSeconds: number) => void;
  readonly onNowPlaying: (now: SpotifyNowPlaying | null) => void;
  /** The set goes on, and something about it is not as the transport shows it. */
  readonly onBehind?: (message: string) => void;
  /**
   * Whether a song that is sent now goes to another device than the one of ours
   * that is on, or on its way. The DJ has chosen one since.
   */
  readonly isToMove?: () => boolean;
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
/** The same for a place that the DJ has pressed for. Less than this is not heard as another one. */
export const PRESS_TOLERANCE_SECONDS = 0.35;
/**
 * How long there has to be no other edit before Spotify is told of the last. A
 * key that is held down begins to repeat after half a second.
 */
export const EDITS_PAUSE_SECONDS = 0.7;
/** The least time between two plays that the DJ has pressed for. */
export const PRESSES_APART_SECONDS = 0.5;
/** How long after a start before Spotify is first asked what it is doing. */
export const FIRST_LOOK_SECONDS = 2;
/** How often after that. Spotify's quota for a personal app is unpublished, so: gently. */
export const LOOK_EVERY_SECONDS = 5;
/**
 * What Spotify says of its place in a song that is over: back at the start of
 * it, or at its end. It documents neither. A song that says it is anywhere else
 * has been paused.
 */
const AT_START_SECONDS = 0.5;
const AT_END_SECONDS = 0.02;
/** How long before the end of a copy that is shorter than the plan the next song is sent for. */
const SHORT_COPY_SECONDS = 0.2;
/** How much shorter than the plan has it a copy is before it counts as that. */
const SHORT_BY_SECONDS = 0.25;
/** How far the clock may be ahead of when a command was seen coming. */
const DUE_TOLERANCE_SECONDS = 0.1;
/** How long after a command is due its answer is aimed at. One from before that is not gone by. */
const ANSWER_MARGIN_SECONDS = 0.05;
/**
 * A question that took this much longer than the last one may have been answered
 * from too long ago, and is asked once more. That one counts however long it
 * takes: Spotify has become slow, and a third would be no newer.
 */
const SLOW_ANSWER_SECONDS = 1;
/** How long after a question that failed it is asked again. A blip is over by then. */
const ASK_AGAIN_SECONDS = 1;
/**
 * How long the question may take, at the least, that goes before a song which a
 * set comes to by itself. It is asked that long ahead. Nothing is known of
 * Spotify when a set starts with files, and the first answer is a slow one.
 */
export const ENTRANCE_SECONDS = 2;
/**
 * For how long the DJ is left without a word when Spotify may not be told to
 * play yet: in the silence of a loop, or with an edit that is not heard.
 */
const LONGEST_WITHOUT_WORD_SECONDS = 2;
/** By how much it may take longer than the slowest of the last answers. */
const ANSWER_SLACK_SECONDS = 0.5;
/** Two places closer than this are the same one. */
const SAME_PLACE_SECONDS = 0.005;
/** For how long after a pause Spotify may still say that the song is playing. */
const PAUSE_SHOWS_SECONDS = 5;
/**
 * How long a file, or a loop, waits without a word from Spotify. Longer than a
 * rate limit that the server waits out, and a start that was already on its way.
 */
export const STOP_PATIENCE_SECONDS = 8;
/** How far Spotify may drift from the clock before it is put back. */
export const DRIFT_TOLERANCE_SECONDS = 3;
/** The least time between two such corrections. */
export const CORRECTION_INTERVAL_SECONDS = 10;
/**
 * A track this close to its end by the clock can be over. Spotify is put back
 * when it is further out than the tolerance, and a look comes a little late.
 */
export const END_WINDOW_SECONDS = DRIFT_TOLERANCE_SECONDS + 1;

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
  readonly title: string;
  /**
   *  - `starting`  — a play has been sent and not answered.
   *  - `playing`   — Spotify said it started.
   *  - `pausing`   — a pause has been sent and not answered.
   *  - `paused`    — paused, by us or from the app.
   *  - `unknown`   — a start failed: it may be making sound we started and
   *                  should be stopped.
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
  /** What was ours before Spotify said that it started this. */
  before: readonly Ours[];
  /** Clock time at which it said so. Just after that it may still say what was on before. */
  answeredAt: number;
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
  /** Clock time it was heard to be paused. */
  pausedAt: number;
  /** The latency has been measured from this start. */
  measured: boolean;
  /**
   * The DJ has pressed for something else than this: for quiet while it was
   * still on its way, for another place in it, or for another device. The next
   * play is another one, and is sent, also when it is for the same place.
   */
  isLeft: boolean;
  /**
   * The set ended with this on, and not by a press. Nothing comes after it that
   * would show that it was not stopped, so the DJ has to be told of that.
   */
  isAtEnd: boolean;
  /**
   * The DJ has been told to pause this in Spotify and then to press Play
   * (`sayNotStopped`). The next Play is their word that it is quiet. After any
   * other message a Play says nothing of Spotify, and Spotify is asked.
   */
  isTold: boolean;
}

/** A command that the clock of a loop has come to, until Spotify has been asked. */
interface Due {
  /** Where it plays from. Null for a pause. An edit can change it while Spotify is asked. */
  offset: number | null;
  /** Clock time from which there has been no answer: when it was due, or the last one. */
  silentSince: number;
  /** Clock time from which to ask. */
  askFrom: number;
  /** The last question could not be asked. */
  hasFailed: boolean;
  /** Spotify has said that the music is ours, and took longer over it than it did before. */
  hasAnswered: boolean;
  /** The passes are shorter than a loop's may be, by Spotify's copy of a song (`isTooShort`). */
  isTooSoon: boolean;
  /** Clock time from which the play may go, when the six of the minute are used up. */
  freeAt: number | null;
  /** What the DJ has been told of that. */
  said: Said | null;
}

/** What comes first of what the DJ can be told of when Spotify may not be told to play yet. */
type Said = "room" | "next" | "over";

/**
 * What edits have made of our song that is on, until Spotify is asked about it.
 * In a silence there is nothing to ask about, and then it is only until there
 * may be one more play.
 */
interface Edit {
  /** The song that is wanted because of it. */
  readonly key: string;
  /** Clock time of the last of them. */
  readonly at: number;
  /** What the DJ has been told of when it is heard. */
  said: Said | null;
}

/** A song that a set comes to by itself, with nothing of ours on Spotify before it. */
interface Entrance {
  /** Where in the song it starts, once the clock is there. The clock waits then. */
  offset: number | null;
  /** Clock time since which it waits there. */
  since: number | null;
  /** Clock time of the question. Null while there is one to ask. */
  askedAt: number | null;
  /** It was asked with the clock at the song, and not ahead of it. */
  isFresh: boolean;
  /** What came of it. */
  word: "go" | "taken" | "told" | null;
  /**
   * What a question that failed, or took too long, comes to. The set goes on,
   * unless something was on when Spotify was asked ahead of the song.
   */
  otherwise: "go" | "taken";
  /** What is on there that is not ours. Null when Spotify does not say. */
  other: SpotifyObserved["item"];
}

const AT_MOST = `${MOST_PLAYS_A_MINUTE} times a minute at the most`;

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
  /** The DJ has pressed for that, and it is still to be carried out. */
  private isPressed = false;
  /** Clock time from which that has waited without a word from Spotify. */
  private pressWaitsSince = 0;
  private held: Held | null = null;
  /** A command is in flight. Only one ever is: the next is decided when it lands. */
  private busy = false;
  /** Clock time of the last play that was pressed for, since the transport was last stopped. */
  private pressedAt = Number.NEGATIVE_INFINITY;
  /** The question that has not been answered yet, and the clock time it was asked. */
  private asking: { readonly since: number; readonly seen: Promise<SpotifyObserved> } | null = null;
  private nextLookAt = Number.POSITIVE_INFINITY;
  /** How long the last few answers took. */
  private answerSeconds: readonly number[] = [];
  /** The clock is in what goes round: a loop, or a mix that is heard again and again. */
  private isRepeating = false;
  /**
   * Clock time of the loop's next command, or of the stop at the end of the set,
   * as far as is known. Infinity when neither is the next.
   */
  private dueAt = Number.POSITIVE_INFINITY;
  /** Clock time at which the clock comes to the next command of any kind. */
  private nextAt = Number.POSITIVE_INFINITY;
  /** Nothing comes after what is on: the next command is the stop at the end of the set. */
  private isLast = false;
  /** Whether Spotify has been asked ahead of `dueAt`, and has said that the music is ours. */
  private askedAhead: "no" | "asked" | "ours" = "no";
  private due: Due | null = null;
  private edit: Edit | null = null;
  private entrance: Entrance | null = null;
  /** Clock time at which the set comes to that song, while it is ahead. */
  private entranceAt = Number.POSITIVE_INFINITY;
  /** Clock times of the last minute's plays that nobody pressed for, since the transport was last stopped. */
  private plays: readonly number[] = [];
  /** How long until each play of the next minute that the clock will come to by itself. */
  private ahead: () => readonly number[] = () => [];
  /** Whether Spotify's copy of a song in the loop is over sooner than the plan has it. */
  private isOverSooner: () => boolean = () => false;
  /** Clock time at which the clock came into the loop, or the DJ last pressed for something in it. */
  private loopSince: number | null = null;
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
  /** That, or one is what comes next, and Spotify is stopped or being stopped for it. */
  private isForFile = false;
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
   * True while what is due has to wait, and the clock with it: a file for
   * Spotify to fall silent, a loop for word that the music is still ours, a song
   * for word of what is on, or one that was pressed for until it is sent.
   */
  get blocking(): boolean {
    return (
      this.isFileWaiting ||
      (this.due !== null && this.due.offset !== null) ||
      this.isEntering ||
      this.isStartWaiting
    );
  }

  /** True while a loop has to wait for so long that it is better stopped. */
  get isTooSoon(): boolean {
    return this.due?.isTooSoon === true;
  }

  /** The clock is at a song that may not be sent for before Spotify has been asked. */
  private get isEntering(): boolean {
    return this.entrance !== null && this.entrance.offset !== null;
  }

  /**
   * The song that was pressed for is not on, and is not sent for yet: Spotify
   * still has to answer what it was told before, or was told too short a time ago
   * (`isTooFast`). Nothing of the song is left out for that.
   */
  private get isStartWaiting(): boolean {
    const { held, want } = this;
    return this.isPressed && want !== null && !(this.isOn && held?.key === want.key);
  }

  /** A song of ours is on, or on its way. */
  private get isOn(): boolean {
    return this.held?.state === "starting" || this.held?.state === "playing";
  }

  /** A file is due and Spotify may still be making sound that this started. */
  private get isFileWaiting(): boolean {
    return this.fileDue && this.held !== null && this.held.state !== "paused";
  }

  /**
   * Brings Spotify into line with the clock. Same shape as `PlaybackEngine.sync`.
   *
   * `by` says who put the clock there. What is pressed for is sent at once. While
   * Spotify is being asked, nothing else is: an edit only changes what is to be
   * sent when the answer is there. An edit that comes with nothing being asked
   * waits for the ones after it.
   */
  sync(
    plan: PlaybackPlan,
    positionSeconds: number,
    playing: boolean,
    nowSeconds: number,
    by: MovedBy = "clock",
  ): void {
    const elapsedSeconds = nowSeconds - this.now;
    this.now = nowSeconds;
    if (!playing) this.refused = null;
    this.fileDue =
      playing && soundingAt(plan, positionSeconds).some(({ entry }) => entry.medium === "file");
    if (!this.fileDue) this.gaveUp = false;

    let want = playing ? wantedAt(plan, positionSeconds) : null;
    const held = this.held;
    const isEdited = by === "edit" && !this.isAsItWas(want, elapsedSeconds);
    const from = plan.repeatFromSeconds ?? Number.POSITIVE_INFINITY;
    this.isRepeating = playing && positionSeconds > from - SAME_PLACE_SECONDS;
    if (!this.isRepeating) this.loopSince = null;
    else if (this.loopSince === null || by === "press") this.loopSince = nowSeconds;
    this.ahead = () => playsAhead(plan, positionSeconds);
    this.isOverSooner = () => this.hasShortCopy(plan, from);
    // A song that has just run out was looked at then, and is no stretch without one.
    const isMoved =
      (by === "set" || isEdited) &&
      want !== null &&
      want.key !== this.want?.key &&
      !this.isOn &&
      nowSeconds - this.endedAt >= MOVE_ON_SECONDS;
    let isShort = false;

    if (want !== null) {
      if (held !== null && held.key === want.key) held.untilSeconds = want.untilSeconds;

      const length = this.copies.get(want.trackId)?.lengthSeconds ?? null;
      // Spotify's copy is shorter than the plan's length for the track.
      if (length !== null && length < want.stopOffset - SHORT_BY_SECONDS) {
        if (want.offset >= length - (want.continues ? SHORT_COPY_SECONDS : 0)) {
          this.end(want);
          // The next song replaces whatever is on, so there is nothing to
          // stop first, and there is nothing of this one to start. What is
          // wanted is as it was until the transport has moved.
          if (want.continues) return;
        }
        want = { ...want, stopOffset: length };
        isShort = true;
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

    const next = nextHeard(plan, positionSeconds);
    const isLast = playing && next === undefined && !this.fileDue;
    this.isLast = isLast;
    // The time for a jump is seen coming, and it can be a little early. A song
    // that has only played on is not at one. Waiting there, with a command still
    // on its way, would leave the clock short of the jump for good. So it would
    // when the clock has waited, and has not moved yet since the last jump.
    const isGoingOn =
      want !== null &&
      want.key === this.want?.key &&
      (want.offset === this.want.offset ||
        (want.offset > this.want.offset && nowSeconds < this.dueAt + SAME_PLACE_SECONDS));
    // An edit can also put the loop round a song that the set waits at.
    // The stop at the end of the set may go when Spotify has said so ahead of it.
    const isAsked = this.isRepeating || (isLast && this.askedAhead !== "ours");
    const isReached = isAsked && nowSeconds >= this.dueAt - DUE_TOLERANCE_SECONDS;
    const isComeTo =
      (isReached && !isGoingOn) ||
      (by === "set" && this.isChange(want)) ||
      (want === null && by === "edit" && this.isChange(want)) ||
      (this.isRepeating && (isMoved || this.isEntering));
    if (by === "press") this.pressed(want);
    // The song that the clock comes to is not the one that was pressed for.
    else if (by !== "edit" && want?.key !== this.want?.key) this.isPressed = false;
    // Paused, or the DJ has pressed for this. That is sent at once. With the
    // clock at rest nothing would ask either.
    if (!playing || by === "press") this.due = null;
    else if (isComeTo) {
      // When the last one still has no answer, this one goes on that instead: a
      // stop that the loop has come round from is not needed any more.
      this.due = { ...(this.due ?? newDue(nowSeconds)), offset: want?.offset ?? null };
    } else if (this.due !== null) this.due.offset = want?.offset ?? null;
    // Out of the loop its turn is not waited for. A stop needs none, and what the
    // loop would have started over with is as after an edit.
    const isLetOut = this.due?.freeAt != null && (want === null || !this.isRepeating);
    if (isLetOut) this.due = want === null ? newDue(nowSeconds) : null;
    // An edit can leave the song right at the tolerance, for the clock to find.
    const isFound =
      by === "clock" && this.edit === null && want !== null && this.held?.key === want.key;
    if (isEdited || isFound || isLetOut) this.edited(want);
    else if (by === "press" || this.due !== null || want?.key !== this.edit?.key) this.edit = null;
    this.want = want;
    this.isForFile = this.fileDue || (playing && want === null && next === "file");
    const until = untilCommand(plan, positionSeconds, want, isShort, this.latency);
    this.nextAt = nowSeconds + until;
    const isEndNext = isLast && want !== null;
    this.dueAt = nowSeconds + (isEndNext ? until : untilLoop(plan, positionSeconds, want, until));
    this.expectEntrance(plan, positionSeconds, playing, by, isMoved);
    this.reconcile();
    this.askAboutEdit();
    this.waitForTurn();
    this.waitForAnswer();
    this.waitForQuiet();
    this.look();
  }

  /**
   * The transport stopped: stop Spotify too, and show nothing. Unless that was
   * pressed for, Spotify is asked first whether our song is still what is on.
   */
  reset(by: MovedBy): void {
    // The clock had come to the stop before the end, and not an edit to an end.
    const wasStopDue = this.want === null;
    this.want = null;
    this.refused = null;
    this.endedAt = Number.NEGATIVE_INFINITY;
    this.fileDue = false;
    this.isForFile = false;
    this.gaveUp = false;
    this.blockedSince = null;
    if (by !== "press" && this.held !== null && this.isOn) {
      // The listener can have done something since the last question was asked.
      if (!wasStopDue) this.asking = null;
      this.askAtEnd(this.held);
    }
    this.isRepeating = false;
    this.due = null;
    this.dueAt = Number.POSITIVE_INFINITY;
    this.isLast = false;
    this.askedAhead = "no";
    this.entrance = null;
    this.entranceAt = Number.POSITIVE_INFINITY;
    this.edit = null;
    this.plays = [];
    this.pressedAt = Number.NEGATIVE_INFINITY;
    this.loopSince = null;
    this.publish(null);
    this.reconcile();
  }

  /** The set is over with this on, or on its way. Then it is asked about once that is answered. */
  private askAtEnd(held: Held): void {
    if (held.state === "playing") held.state = "unsure";
    held.isAtEnd = true;
  }

  /**
   * Whether an edit has left the set where it was in the song that is wanted
   * here: one that is somewhere else in the set, or that moved the clock along
   * with the song. The next song can be waiting for its turn when one of those is
   * made. The song has gone on since the last tick, by no more than the time that
   * has passed.
   */
  private isAsItWas(want: Want | null, elapsedSeconds: number): boolean {
    if (want === null || want.key !== this.want?.key) return false;
    const moved = want.offset - this.want.offset;
    return moved >= -SAME_PLACE_SECONDS && moved <= elapsedSeconds + SAME_PLACE_SECONDS;
  }

  /** Whether Spotify's copy of a song heard in the loop is shorter than what is played of it. */
  private hasShortCopy(plan: PlaybackPlan, fromSeconds: number): boolean {
    return plan.entries.some((entry) => {
      if (entry.medium !== "spotify" || entry.soundUntilSeconds <= fromSeconds) return false;
      const length = this.copies.get(entry.trackId)?.lengthSeconds ?? Number.POSITIVE_INFINITY;
      return length < songSecondsAt(entry, entry.soundUntilSeconds) - SHORT_BY_SECONDS;
    });
  }

  /**
   * The DJ has pressed for this. Only for the place that the song is at, on the
   * device it is on, there is nothing to send.
   */
  private pressed(want: Want | null): void {
    this.isPressed = true;
    this.pressWaitsSince = this.now;
    const { held } = this;
    if (held === null || want === null || !this.isOn) return;
    // One before this that has not been sent yet is taken back by it.
    if (held.state === "playing") held.isLeft = false;
    if (!this.isAt(want, PRESS_TOLERANCE_SECONDS) || this.options.isToMove?.() === true) {
      held.isLeft = true;
    }
  }

  /**
   * Keeps an edit that has our song at another place, or another song where it
   * is on. While Spotify is being asked already that goes for the edit too, and
   * what was pressed for before it is still to be sent as that.
   */
  private edited(want: Want | null): void {
    const isMoved =
      want !== null && this.due === null && !this.isPressed && !this.isAt(want);
    this.edit = isMoved
      ? { key: want.key, at: this.now, said: this.edit?.said ?? null }
      : null;
  }

  /**
   * Asks about the edits once they have paused, when there is room for one more
   * play. Also while there are more of them when our song is about to be over
   * where it was, because after that nothing is heard.
   */
  private askAboutEdit(): void {
    const { edit, held, now, want } = this;
    if (edit === null || want === null || held?.state !== "playing") return;
    const isEnding = this.untilOver(held) <= this.stopInTime;
    if (now < edit.at + EDITS_PAUSE_SECONDS && !isEnding) return;
    if (this.isTooLate(want)) return;
    const wait = this.untilRoom();
    if (wait === 0) {
      this.edit = null;
      this.due = { ...newDue(now), offset: want.offset };
    } else this.waitForRoom(edit, want, wait, this.nextAt - now);
  }

  /**
   * A loop has come to its next command, and the six of the minute are used up,
   * by edits mostly. It waits there for its turn, as an edit does.
   */
  private waitForTurn(): void {
    const { due, now, want } = this;
    if (due === null || due.freeAt === null || due.isTooSoon || want === null) return;
    // From then on it waits for an answer, and not for this.
    if (due.freeAt > now) this.waitForRoom(due, want, due.freeAt - now);
  }

  /** How long before our song is over Spotify is asked, for a pause to be there in time. */
  private get stopInTime(): number {
    // Or it goes on to a song of its own.
    return this.askedInTime + this.latency + STOP_MARGIN_SECONDS;
  }

  /**
   * Spotify may be told to play again in `wait` seconds, and the clock comes to
   * the set's next command in `next`. Our song plays on where it is. When it is
   * over before either, by more than a short silence, the set is held.
   */
  private waitForRoom(
    waiting: Edit | Due,
    want: Want,
    wait: number,
    next = Number.POSITIVE_INFINITY,
  ): void {
    const { held } = this;
    const left = held?.state === "playing" ? this.untilOver(held) : 0;
    if (Math.min(wait, next) <= left + LONGEST_WITHOUT_WORD_SECONDS) {
      if (wait <= next) this.sayWhenHeard(waiting, "room", wait);
      else this.sayWhenHeard(waiting, "next", next);
    } else if (left <= this.stopInTime) this.holdForRoom(want, waiting === this.edit);
    else this.sayWhenHeard(waiting, "over", left - this.stopInTime);
  }

  /**
   * The set's next command is so close that one more play of the song before it
   * would not be heard, and would only make that one late.
   */
  private isTooLate(want: Want): boolean {
    const { held } = this;
    if (this.isPressed || this.isRepeating || held?.key !== want.key) return false;
    const next = this.nextAt - this.now;
    const answer = Math.max(this.latency, ...this.answerSeconds);
    const isHeard = this.isOn && this.untilOver(held) >= next;
    return next <= (isHeard ? answer : Math.min(answer, LONGEST_WITHOUT_WORD_SECONDS));
  }

  /** How long our song is still heard where it is now. Infinity when its length is not known. */
  private untilOver(held: Held): number {
    const length = this.copies.get(held.trackId)?.lengthSeconds ?? held.wholeSeconds;
    return length === null ? Number.POSITIVE_INFINITY : Math.max(0, length - this.expected(held));
  }

  /**
   * Tells the DJ, once, what becomes of an edit or a loop that Spotify may not be
   * told of yet. That is what comes first, and in how many seconds. What comes
   * within moments needs no word.
   */
  private sayWhenHeard(waiting: Edit | Due, what: Said, seconds: number): void {
    if (seconds <= LONGEST_WITHOUT_WORD_SECONDS || waiting.said === what) return;
    waiting.said = what;
    const isEdit = waiting === this.edit;
    const inSeconds = `in about ${Math.ceil(seconds)} seconds`;
    const NOW = "or at once when you pause and press Play.";
    const says = {
      room: `${isEdit ? "This edit is heard" : "The loop goes on"} ${inSeconds}, ${NOW}`,
      next: this.isRepeating
        ? `This edit is heard the next time round, ${NOW}`
        : `This edit is not heard before the ${this.isLast ? "set ends" : "next song starts"}. ` +
          "Pause and press Play to hear it now.",
      over:
        `The ${this.isRepeating ? "loop" : "set"} is paused ${inSeconds}, before the song is ` +
        `over in Spotify. Pause and press Play to ${isEdit ? "hear this edit" : "go on"} now.`,
    };
    this.defer(() => this.options.onBehind?.(`Spotify is told to play ${AT_MOST}. ${says[what]}`));
  }

  /**
   * Spotify may not be told to play what an edit has made of the set, or what a
   * loop has come to, and what it played before is over or about to be. The set
   * waits there for a press of Play, which is not counted.
   */
  private holdForRoom({ key }: Want, isEdit: boolean): void {
    const { held } = this;
    const left = held === null ? 0 : Math.round(this.untilOver(held));
    const was =
      held?.state === "playing" && left > 0
        ? `had about ${left === 1 ? "1 second" : `${left} seconds`} left`
        : "is over";
    const isOfSong = held?.key === key && (held.state === "playing" || left <= END_WINDOW_SECONDS);
    this.edit = null;
    this.due = null;
    this.refused = key;
    if (held?.state === "playing") held.state = "unsure";
    this.defer(() =>
      this.options.onFailure(
        `The ${this.isRepeating ? "loop" : "set"} is paused, because ` +
          (isEdit && isOfSong ? `the song ${was} where it was before your edit, and ` : "") +
          `Spotify is told to play ${AT_MOST}. Press Play to go on from here.`,
        "failed",
      ),
    );
  }

  private expected(held: Held): number {
    const until = held.state === "paused" ? held.pausedAt : this.now;
    return held.offsetAtStart + (until - held.startedAt);
  }

  /** Our song is on with this, or on its way, and where it should be in it. */
  private isAt(want: Want, tolerance = RESTART_TOLERANCE_SECONDS): boolean {
    const { held } = this;
    return (
      held !== null &&
      this.isOn &&
      held.key === want.key &&
      !held.isLeft &&
      Math.abs(this.expected(held) - want.offset) <= tolerance
    );
  }

  /**
   * Whether this has Spotify do something else than it does with our song. It
   * may have been moved, paused or replaced there since the last look, and an
   * edit is no word on that. Just after a song has ended it is the next one's
   * turn.
   */
  private isChange(want: Want | null): boolean {
    return (
      this.isOn &&
      this.now - this.endedAt >= MOVE_ON_SECONDS &&
      (want === null || !this.isAt(want))
    );
  }

  private reconcile(): void {
    const { want, held } = this;
    if (this.busy) {
      if (want === null && held?.state === "starting") held.isLeft = true;
      return;
    }

    if (want === null) {
      this.isPressed = false;
      if (held === null || held.state === "paused") this.due = null;
      else if (held.state === "unsure") this.askBeforeStopping(held);
      else if (held.state !== "unstopped") {
        if (this.mayGo()) this.sendPause(held);
      } else if (this.fileDue && !this.gaveUp) this.askBeforeStopping(held);
      return;
    }

    if (this.isAt(want) || want.key === this.refused) {
      this.due = null;
      this.edit = null;
      this.isPressed = false;
      return;
    }
    if (this.edit !== null && !this.isOn && !this.mayGoOn(want)) return;
    if (this.isTooFast() || this.isTooLate(want)) return;
    if (this.mayGo()) this.sendPlay(want, this.isPressed);
  }

  /**
   * An edit has made a song of ours come where none was on, or our song was over
   * before Spotify was told of an edit. There is nothing on to ask about, so that
   * is told at once, or after a silence of two seconds at the most. When it would
   * be longer the set is held.
   */
  private mayGoOn(want: Want): boolean {
    const wait = this.untilRoom();
    if (wait === 0) this.edit = null;
    else if (Math.min(wait, this.nextAt - this.now) > LONGEST_WITHOUT_WORD_SECONDS) {
      this.holdForRoom(want, true);
    }
    return wait === 0;
  }

  /**
   * The DJ presses faster than Spotify is told. The place that is wanted when it
   * may be told again is sent then, which is the last one pressed for.
   */
  private isTooFast(): boolean {
    return this.isPressed && this.now - this.pressedAt < PRESSES_APART_SECONDS;
  }

  /**
   * Whether a command may be sent now. One that a loop has come to by itself
   * goes on the answer that the music is still ours, in the same moment
   * (`clear`), so that there is no time in between for the listener to act in.
   * So does one that comes of an edit.
   */
  private mayGo(): boolean {
    if (this.due !== null || this.edit !== null || this.isEntering) return false;
    this.askedAhead = "no";
    return true;
  }

  /**
   * Looks out for a song that the set comes to by itself with nothing of ours
   * on, and keeps the clock at it until Spotify has been asked. One that is
   * pressed for is not asked about: that is the DJ's word that it may have
   * Spotify. In a loop every command is asked about already (`due`).
   */
  private expectEntrance(
    plan: PlaybackPlan,
    positionSeconds: number,
    playing: boolean,
    by: MovedBy,
    isMoved: boolean,
  ): void {
    const { now, want, entranceAt } = this;
    this.entranceAt = Number.POSITIVE_INFINITY;
    if (by === "press" && this.isEntering) this.entrance = null;
    // What the clock comes to next can be the loop's, with the clock still ahead of it.
    const isOfLoop =
      this.isRepeating || this.due !== null || (want === null && Number.isFinite(this.dueAt));
    if (!playing || this.isOn || isOfLoop) {
      this.entrance = null;
      return;
    }
    if (want === null) {
      const until = untilStart(plan, positionSeconds);
      this.entranceAt = now + until;
      // The clock was put back, and what was said is too old by the time it is there.
      const isPutBack = this.entranceAt > entranceAt + DUE_TOLERANCE_SECONDS;
      if (isPutBack || until > STOP_PATIENCE_SECONDS) this.entrance = null;
      if (this.entrance !== null) {
        this.entrance.offset = null;
        this.entrance.since = null;
        this.entrance.isFresh = false;
      } else if (until <= this.entrancePatience) this.entrance = newEntrance();
      return;
    }
    const isReached = now >= entranceAt - DUE_TOLERANCE_SECONDS;
    if (by === "press" || (this.entrance === null && !isReached && !isMoved)) {
      this.entrance = null;
      return;
    }
    const entrance = (this.entrance ??= newEntrance());
    entrance.offset = want.offset;
    entrance.since ??= now;
    if (entrance.word === null && now >= this.waitsUntil(entrance, entrance.since)) {
      entrance.word = entrance.otherwise;
      entrance.isFresh = true;
    }
    this.enter();
  }

  /**
   * How long ahead of such a song Spotify is asked. As long as it has taken, so
   * that the answer is there with the song.
   */
  private get entrancePatience(): number {
    const slowest = Math.max(0, ...this.answerSeconds);
    return clamp(slowest + ANSWER_SLACK_SECONDS, ENTRANCE_SECONDS, STOP_PATIENCE_SECONDS);
  }

  /**
   * Clock time until which the set waits for the answer. That is a silence from
   * when it is at the song, so then it is two seconds at the most, however slow
   * Spotify is known to be.
   */
  private waitsUntil({ askedAt }: Entrance, since: number): number {
    const answered = (askedAt ?? Number.POSITIVE_INFINITY) + this.entrancePatience;
    return Math.min(answered, since + ENTRANCE_SECONDS) - DUE_TOLERANCE_SECONDS;
  }

  /** Goes by what came of the question, once the clock is at the song. */
  private enter(): void {
    const { entrance, want } = this;
    if (entrance === null || !this.isEntering || want === null) return;
    if (entrance.word === "go") {
      this.entrance = null;
      // An answer that is still out is about what was on before the song.
      this.asking = null;
    }
    if (entrance.word !== "taken") return;
    if (!entrance.isFresh) {
      // What was on a moment ago can be over by now, and nobody has pressed
      // anything here. Asked once more (`look`), and held for it if that fails.
      entrance.word = null;
      entrance.otherwise = "taken";
      entrance.askedAt = null;
      return;
    }
    entrance.word = "told";
    const message = this.takenBy(entrance.other, want);
    this.defer(() => {
      this.publish(null);
      this.options.onFailure(message, "theirs");
    });
  }

  /** What the DJ is told when the listener's own music is on where a song would start. */
  private takenBy(other: SpotifyObserved["item"], { trackId, title, artist }: Want): string {
    // Spotify can have another title for it than the library, so by its id first.
    const isTheSong =
      other !== null &&
      (other.spotifyId === this.copies.get(trackId)?.spotifyId ||
        (sameName(other.title, title) && sameName(other.artist, artist)));
    return isTheSong
      ? `${title} is already on in Spotify, and the set did not start it. ` +
          "Press Play to go on with the set there."
      : `Spotify is playing something else. Press Play to play ${title} there.`;
  }

  /** Whether something is on that this did not start. */
  private isTheirs({ isPlaying, item }: SpotifyObserved): boolean {
    const { held } = this;
    if (!isPlaying) return false;
    // A song of ours that was paused and is on again was put on by the listener.
    const mayBeOn =
      held !== null &&
      (held.state !== "paused" || this.now - held.pausedAt < PAUSE_SHOWS_SECONDS);
    return !(mayBeOn && item !== null && isAmong(held.ours, item));
  }

  /** Asks what is on, for a song that the set comes to by itself. */
  private askAtEntrance(entrance: Entrance): void {
    // A look from before that is still out says what was on then.
    const asking = this.ask();
    entrance.askedAt = this.now;
    entrance.isFresh = this.isEntering;
    const answered = (word: "go" | "taken", other: SpotifyObserved["item"] = null) => {
      if (this.asking === asking) this.asking = null;
      if (this.entrance !== entrance || entrance.word !== null) return;
      entrance.word = word;
      entrance.other = other;
      this.enter();
      this.reconcile();
    };
    asking.seen.then(
      (seen) => {
        this.hasSpoken();
        this.hasAnswered(asking.since);
        if (this.isTheirs(seen)) answered("taken", seen.item);
        else answered("go");
      },
      () => answered(entrance.otherwise, entrance.other),
    );
  }

  private ask() {
    const asking = { since: this.now, seen: this.options.commands.observe() };
    this.asking = asking;
    return asking;
  }

  /** Keeps how long an answer took. */
  private hasAnswered(since: number): number {
    const took = this.now - since;
    this.answerSeconds = [...this.answerSeconds, took].slice(-5);
    return took;
  }

  private sendPlay(want: Want, isPressed: boolean): void {
    this.isPressed = false;
    if (isPressed) this.pressedAt = this.now;
    else this.plays = [...this.plays.filter((at) => at > this.now - 60), this.now];
    const previous = this.held?.state === "paused" ? null : this.held;
    const held: Held = {
      key: want.key,
      trackId: want.trackId,
      title: want.title,
      state: "starting",
      startedAt: this.now,
      offsetAtStart: want.offset,
      correctedAt: this.now,
      ours: previous?.ours ?? [],
      before: [],
      answeredAt: Number.POSITIVE_INFINITY,
      isStale: previous?.state === "unsure" || previous?.state === "unstopped",
      wholeSeconds: want.wholeSeconds,
      untilSeconds: want.untilSeconds,
      pausedAt: Number.NEGATIVE_INFINITY,
      measured: false,
      isLeft: false,
      isAtEnd: false,
      isTold: false,
    };
    this.held = held;

    this.run(
      this.options.commands
        .play(want.trackId, Math.max(0, Math.round(want.offset * 1000)))
        .then((started) => {
          // It can have started long before the answer to it.
          held.state = held.isAtEnd && this.want === null ? "unsure" : "playing";
          held.answeredAt = this.now;
          held.before = held.ours;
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
        this.options.onFailure(message, "failed");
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
    const tidying = held.state === "unknown" && !held.isAtEnd;
    held.state = "pausing";

    this.run(
      this.options.commands.pause().then(() => {
        held.state = "paused";
        held.pausedAt = this.now;
      }),
      (message) => {
        // Given up on, not retried: with the network down a retry would loop.
        held.state = "unstopped";
        // The DJ has pressed Play since. The start that follows replaces what
        // did not stop, and holding the transport now would lose it.
        if (this.want !== null) return;
        // It took so long that it was said before it failed (`waitForQuiet`).
        // After a Play since then Spotify is asked, in the `reconcile` that follows.
        if (held.isTold) return;
        const why = `Spotify did not pause. ${message}`;
        // Sent ahead of the file, a pause mostly fails before the file is due.
        if (this.fileDue || (this.isForFile && !tidying)) this.sayNotStopped(why);
        else if (!tidying) this.options.onFailure(why, "sounding");
      },
    );
  }

  /**
   * What has come has waited too long to be left waiting without a word. The
   * next song of a set does not wait that long, and goes on once it can.
   */
  private waitForAnswer(): void {
    const { due } = this;
    if (this.isStartWaiting && this.now - this.pressWaitsSince >= STOP_PATIENCE_SECONDS) {
      this.isPressed = false;
      this.defer(() =>
        this.options.onFailure(
          "The set is paused, because Spotify has not answered. Press Play to go on from here.",
          "failed",
        ),
      );
    }
    if (due === null) return;
    const isOfSet = !this.isRepeating && due.offset !== null;
    if (this.busy && isOfSet) return;
    const patience = isOfSet ? ENTRANCE_SECONDS : STOP_PATIENCE_SECONDS;
    if (this.now - due.silentSince >= patience) this.notAnswered("has not said");
  }

  /**
   * Spotify has answered, or done with what it was told. What has to wait for it
   * waits for the next answer from now, and not since the command before.
   */
  private hasSpoken(): void {
    if (this.due !== null) this.due.silentSince = this.now;
    this.pressWaitsSince = this.now;
    if (this.blockedSince !== null) this.blockedSince = this.now;
  }

  /**
   * Spotify could not say whether the music is still ours. It may be playing
   * the listener's own, so it is not told anything, and the loop is not gone on
   * with. That leaves our song on when it is ours after all, so the DJ is told
   * that too. For a stop there is one more question (`askBeforeStopping`), or a
   * file would come in over a song that is still sounding.
   *
   * When the loop was turned off while it waited it is a set that waits, and a
   * set goes on with its next song. It stops nothing without an answer either.
   */
  private notAnswered(why: "has not said" | "could not be asked"): void {
    const { held } = this;
    const isPlay = this.due?.offset !== null;
    const isOn = held !== null && held.state !== "paused";
    this.due = null;
    this.asking = null;
    if (isPlay && !this.isRepeating) {
      this.reconcile();
      return;
    }
    if (isOn) {
      held.state = "unsure";
      held.isAtEnd = !isPlay && !this.isForFile;
    }
    if (isPlay) {
      const what = isOn
        ? "whether it is still playing the set. It may still be playing there."
        : "what it is playing.";
      this.defer(() =>
        this.options.onFailure(
          `The loop is paused, because Spotify ${why} ${what} Press Play to go on.`,
          "failed",
        ),
      );
    } else this.reconcile();
  }

  /** A file has waited too long to be left waiting without a word. */
  private waitForQuiet(): void {
    if (!this.isFileWaiting) {
      this.blockedSince = null;
      return;
    }
    this.blockedSince ??= this.now;
    if (this.gaveUp || this.now - this.blockedSince < STOP_PATIENCE_SECONDS) return;
    this.gaveUp = true;
    // Asked whether it is still ours, it has not been told to pause at all.
    const why =
      this.held?.state === "pausing"
        ? "Spotify did not pause. It has not answered."
        : "Spotify may still be playing. It has not answered.";
    this.defer(() => this.sayNotStopped(why));
  }

  private sayNotStopped(why: string): void {
    this.gaveUp = true;
    if (this.held !== null) this.held.isTold = true;
    this.options.onFailure(`${why} Pause it there, then press Play.`, "sounding");
  }

  /**
   * What is on may be ours, and may be the listener's. A start failed without a
   * word on whether it arrived, or a pause failed earlier, or a loop came to a
   * stop and Spotify could not say what is on.
   *
   * Spotify is asked before it is told anything: the listener may have paused
   * it, or have something of their own on. That is not ours to stop, and a
   * file is not started over it either. When Spotify cannot even be asked,
   * nothing is sent. A file that is due then waits for the DJ to see to it, who
   * is told (`isTold`). The next press of Play is taken as their word that it
   * is quiet, or a lost connection would take the files with it.
   *
   * At the end of the set there is no more to come, and a song of ours that
   * plays on would do so without a word. So the DJ is told of that as well, and
   * of music that is not ours: Spotify may have gone on to that by itself.
   */
  private askBeforeStopping(held: Held): void {
    held.state = "unstopped";
    const letGo = () => {
      if (this.held === held) this.held = null;
    };
    // At the end of the set the one that is out is the question, and is answered sooner.
    const { asking } = this;
    const isAsked = held.isAtEnd && asking !== null && asking.since >= held.answeredAt;
    const { since, seen: answer } = isAsked ? asking : this.ask();
    this.asking = null;
    const isNew = this.isJustStarted(held, since);
    const ours = isNew ? [...held.ours, ...held.before] : held.ours;
    const length = this.copies.get(held.trackId)?.lengthSeconds ?? held.wholeSeconds;
    const isOver = length !== null && this.expected(held) >= length - END_WINDOW_SECONDS;
    const sayAtEnd = (message: string) => {
      if (held.isAtEnd && this.want === null) this.options.onFailure(message, "sounding");
    };
    const mayBeOn = `Spotify may still be playing ${held.title}`;
    this.run(
      answer.then((seen) => {
        const isOn = seen.deviceName !== null && seen.isPlaying;
        if (isOn && seen.item !== null && isAmong(ours, seen.item)) {
          // Stopped by the `reconcile` that follows. It was not quiet, so what
          // the DJ was told before this is said again when it does not stop.
          held.state = "unknown";
          held.isTold = false;
        } else if (isNew && !this.fileDue) {
          // It may not know of our song yet. One that is over by itself is quiet.
          if (isOn || !isOver) sayAtEnd(`${mayBeOn}. Pause it there.`);
        } else if (!isOn) {
          // Quiet now, which is all a file needs. Without one due it is kept
          // in mind: a start that was lost on the way may be late, not gone.
          if (this.fileDue) letGo();
        } else if (this.fileDue) {
          this.sayNotStopped("Spotify is playing something else.");
        } else if (isOver) {
          // Before our song is over it can only be the listener's own choice.
          sayAtEnd(
            "Spotify is still playing something that FlowGraph did not start, so it is left on. " +
              "You can pause it there.",
          );
        }
      }),
      (message) => {
        // Asked again when a file is due.
        if (!this.fileDue) sayAtEnd(`${mayBeOn}, and could not be asked. Pause it there.`);
        else if (held.isTold) letGo();
        else this.sayNotStopped(`Spotify may still be playing, and could not be asked. ${message}`);
      },
    );
  }

  private run(work: Promise<void>, failed: (message: string, error: unknown) => void): void {
    this.busy = true;
    work
      .catch((error: unknown) => failed(messageOf(error), error))
      .finally(() => {
        this.busy = false;
        this.hasSpoken();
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

  /**
   * How long before something it is time to ask for the answer to be there in
   * time. The slowest of late says that, and before there has been one, a guess.
   */
  private get askedInTime(): number {
    return this.answerSeconds.length === 0
      ? ENTRANCE_SECONDS
      : Math.min(Math.max(...this.answerSeconds) + ANSWER_SLACK_SECONDS, STOP_PATIENCE_SECONDS);
  }

  /**
   * How long before the next command the clock comes to it is time to ask. The
   * answer has to be there before the end of the set, and is good until then.
   */
  private get askAhead(): number {
    return this.isLast ? this.askedInTime : this.answerTime;
  }

  /** The same for a loop, where an answer from before the jump is too old. */
  private get answerTime(): number {
    // The quickest of late: an answer that is there too soon has to be asked
    // for again, and when it is a little late the clock waits for it.
    return this.answerSeconds.length === 0
      ? 0
      : Math.min(...this.answerSeconds) - ANSWER_MARGIN_SECONDS;
  }

  /** Whether it is time to ask Spotify what it is doing. */
  private isLookDue(): boolean {
    if (this.due !== null) return this.now >= this.due.askFrom;
    const until = this.dueAt - this.now;
    if (until <= this.askAhead && this.askedAhead === "no") {
      this.askedAhead = "asked";
      return true;
    }
    // Not one that is still on its way when it is time for that: only one ever
    // is, and the loop would wait for both.
    const longest = Math.max(SLOW_ANSWER_SECONDS, ...this.answerSeconds);
    if (until <= this.askAhead + longest) return false;
    this.askedAhead = "no";
    return this.held?.state === "playing" && this.now >= this.nextLookAt;
  }

  private look(): void {
    const { held, entrance } = this;
    if (this.busy) return;
    if (entrance !== null && entrance.askedAt === null && entrance.word === null) {
      this.askAtEntrance(entrance);
      return;
    }
    if (this.asking !== null || !this.isLookDue()) return;
    const asking = this.ask();
    /** False for an answer that is not waited for any more. */
    const isAwaited = () => {
      if (this.asking !== asking) return false;
      this.asking = null;
      this.nextLookAt = this.now + LOOK_EVERY_SECONDS;
      return this.held === held && !this.busy;
    };
    asking.seen.then(
      (seen) => {
        if (!isAwaited()) return;
        this.hasSpoken();
        const last = this.answerSeconds.at(-1) ?? 0;
        const took = this.hasAnswered(asking.since);
        const counts = this.due?.hasAnswered === true || took <= last + SLOW_ANSWER_SECONDS;
        if (held?.state === "playing") this.observed(held, seen, counts, asking.since);
        else this.observedOther(seen, counts);
      },
      // A look that failed says nothing about the music. The next one may work,
      // and a command that fails will say so itself.
      () => {
        if (!isAwaited() || this.due === null) return;
        if (this.due.hasFailed) this.notAnswered("could not be asked");
        else {
          this.due.hasFailed = true;
          this.due.askFrom = this.now + ASK_AGAIN_SECONDS;
        }
      },
    );
  }

  /** The music is still ours: what a loop has been waiting to send may go, if the answer counts. */
  private clear(counts: boolean): void {
    const { due } = this;
    if (this.isLast && this.askedAhead === "asked") this.askedAhead = "ours";
    if (due === null) return;
    if (!counts && !(this.isLast && due.offset === null)) {
      due.hasAnswered = true;
      due.hasFailed = false;
      return;
    }
    const { freeAt } = this;
    if (due.offset !== null && freeAt > this.now + DUE_TOLERANCE_SECONDS) {
      due.isTooSoon = this.isTooShort();
      due.freeAt = freeAt;
      due.silentSince = freeAt;
      // Our song plays on until then, and is looked at as often as ever.
      due.askFrom = Math.min(freeAt - this.answerTime, this.now + LOOK_EVERY_SECONDS);
      return;
    }
    this.due = null;
    this.reconcile();
  }

  /**
   * When a loop may next tell Spotify to play. It is long enough for that by
   * itself (`shortestLoop`). What edits and corrections have used of the minute
   * counts as well, and so do its passes from before a press in it.
   */
  private get freeAt(): number {
    const sixth = this.isRepeating ? this.plays.at(-MOST_PLAYS_A_MINUTE) : undefined;
    return sixth === undefined ? Number.NEGATIVE_INFINITY : sixth + 60;
  }

  /**
   * Whether the loop's own passes, since it was last pressed for, have it wait
   * for too long. That is only when Spotify's copy of a song in it is over sooner
   * than the library says, and it would be so at every pass.
   */
  private isTooShort(): boolean {
    const since = this.loopSince ?? Number.POSITIVE_INFINITY;
    const sixth = this.plays.filter((at) => at >= since).at(-MOST_PLAYS_A_MINUTE);
    return (
      sixth !== undefined &&
      sixth + 60 > this.now + LONGEST_WITHOUT_WORD_SECONDS &&
      this.isOverSooner()
    );
  }

  /**
   * How long until one more play that nobody pressed for leaves every minute
   * with no more than there may be, with those that the clock will come to.
   */
  private untilRoom(): number {
    const { now, plays } = this;
    const ahead = this.ahead().map((seconds) => now + seconds);
    const hasRoom = (at: number) =>
      at >= now && mostInAMinute([...plays, at, ...ahead]) <= MOST_PLAYS_A_MINUTE;
    return ([now, ...plays.map((at) => at + 60)].find(hasRoom) ?? Number.POSITIVE_INFINITY) - now;
  }

  /** For so long after a start is answered Spotify may still say what was on before it. */
  private isJustStarted({ answeredAt }: Held, askedAt: number): boolean {
    return askedAt - answeredAt < FIRST_LOOK_SECONDS;
  }

  /**
   * What Spotify is doing while nothing of ours should be on there, as in a
   * loop with a file in it. A song of ours is the one that was just stopped, or
   * that would not stop.
   */
  private observedOther(seen: SpotifyObserved, counts: boolean): void {
    const { due, want } = this;
    if (!this.isTheirs(seen)) this.clear(counts);
    // Before the jump it is asked again (`clear`), and the file plays to its end.
    else if (due !== null && due.offset !== null && want !== null) {
      this.due = null;
      this.publish(null);
      this.options.onFailure(this.takenBy(seen.item, want), "theirs");
    }
  }

  private observed(held: Held, seen: SpotifyObserved, counts: boolean, askedAt: number): void {
    const copy = this.copies.get(held.trackId);
    const item = seen.item !== null && seen.item.spotifyId === copy?.spotifyId ? seen.item : null;
    const expected = this.expected(held);
    // The end of the song itself, not of what the plan plays of it. A song
    // that an out point, a cut or an audition stops early cannot have run out
    // there, so what happened is something the listener did.
    const length = item?.durationSeconds ?? copy?.lengthSeconds ?? held.wholeSeconds;
    const isOver = item !== null && !seen.isPlaying && hasRunOut(seen, expected, length);

    // Anything but that our song is on, or over, may be from before it started.
    const isOurs = item !== null && (seen.isPlaying || isOver);
    if (!isOurs && this.isJustStarted(held, askedAt)) {
      const askFrom = held.answeredAt + FIRST_LOOK_SECONDS;
      if (this.due !== null) this.due.askFrom = askFrom;
      else this.nextLookAt = askFrom;
      return;
    }

    if (seen.deviceName === null) {
      this.held = null;
      this.publish(null);
      this.options.onInterrupted("closed");
      return;
    }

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

    // Something else is on. When ours was nearly over that may be what Spotify
    // went on to by itself, but nothing it says tells the two apart, and the
    // listener's own music is not ours to stop.
    if (item === null) {
      this.held = null;
      this.due = null;
      this.publish(null);
      this.options.onInterrupted("replaced");
      return;
    }

    if (!seen.isPlaying) {
      const isWhereItShould = this.want === null || this.isAt(this.want);
      held.state = "paused";
      held.pausedAt = this.now;
      if (isOver) {
        this.ranOut(held, counts, isWhereItShould);
      } else {
        this.due = null;
        this.options.onInterrupted("paused");
      }
      return;
    }

    const drift = seen.progressSeconds === null ? null : seen.progressSeconds - expected;
    // Not while a stop waits for this answer: it is where it is by the latency
    // so far, and moving it back would start the song again after the stop.
    if (drift !== null && !held.measured && this.due === null) {
      held.measured = true;
      // Behind by a little is the command's own delay, and is what the early
      // stop has to allow for next time.
      if (drift < 0 && drift > -DRIFT_TOLERANCE_SECONDS) {
        this.latency = clamp(-drift, 0.2, MAX_LATENCY_SECONDS);
      }
    }

    const want = this.want;
    if (
      this.due === null &&
      this.edit === null &&
      !this.isPressed &&
      drift !== null &&
      want !== null &&
      want.key === held.key &&
      Math.abs(drift) > DRIFT_TOLERANCE_SECONDS &&
      this.now - held.correctedAt >= CORRECTION_INTERVAL_SECONDS &&
      // In a loop the next command puts it right, and is not far off. At the end
      // of the set the pause would have to wait for this.
      !((this.isRepeating || this.isLast) && this.dueAt - this.now < CORRECTION_INTERVAL_SECONDS) &&
      this.untilRoom() === 0
    ) {
      this.sendPlay(want, false);
      return;
    }
    this.clear(counts);
  }

  /**
   * The song is over. A loop that has come to its next command goes on with that.
   * So does what an edit or a press has made of it since, when it was over where
   * it was before: the set is not at the end of the song then.
   */
  private ranOut(held: Held, counts: boolean, isWhereItShould: boolean): void {
    if (this.due !== null) this.clear(counts);
    else if (isWhereItShould) this.end(held);
    else this.reconcile();
  }
}

/**
 * Whether a song of ours that is not playing any more is over. By the clock it
 * can be, and Spotify says that it is not somewhere in the middle of it, where
 * a pause leaves it.
 */
function hasRunOut(
  { progressSeconds }: SpotifyObserved,
  expected: number,
  length: number | null,
): boolean {
  return (
    length !== null &&
    progressSeconds !== null &&
    expected >= length - END_WINDOW_SECONDS &&
    (progressSeconds < AT_START_SECONDS || progressSeconds >= length - AT_END_SECONDS)
  );
}

/**
 * How long until a song on Spotify starts, from a moment with none; infinity
 * when none does. What cannot be heard before it is passed over.
 */
function untilStart(plan: PlaybackPlan, positionSeconds: number): number {
  const next = nextThrough(plan, positionSeconds, "spotify");
  if (next !== null) return heardSeconds(plan, positionSeconds, next.soundFromSeconds);
  if (plan.repeatFromSeconds === undefined) return Number.POSITIVE_INFINITY;
  const from = settle(plan, plan.repeatFromSeconds).positionSeconds;
  return from !== null && wantedAt(plan, from) !== null
    ? heardSeconds(plan, positionSeconds, plan.totalSeconds)
    : Number.POSITIVE_INFINITY;
}

/**
 * How long until a loop comes to its next command, when the next one is that
 * long away. Infinity when it is not the loop's, for a set that is still on its
 * way to the loop, and for one without a loop.
 */
function untilLoop(
  plan: PlaybackPlan,
  positionSeconds: number,
  want: Want | null,
  until: number,
): number {
  const { repeatFromSeconds: from } = plan;
  if (from === undefined) return Number.POSITIVE_INFINITY;
  // The song after one whose copy is short is sent for early, and starts where
  // the plan has it.
  const reach = want?.continues === true ? want.untilSeconds - positionSeconds : until;
  const isOfLoop = reach >= heardSeconds(plan, positionSeconds, from) - SAME_PLACE_SECONDS;
  return isOfLoop ? until : Number.POSITIVE_INFINITY;
}

/** How long until Spotify is told the next thing, from a moment with this song on or none. */
function untilCommand(
  plan: PlaybackPlan,
  positionSeconds: number,
  want: Want | null,
  isShort: boolean,
  latency: number,
): number {
  if (want === null) return untilStart(plan, positionSeconds);
  const left = want.stopOffset - want.offset;
  if (!want.continues) return left - latency - STOP_MARGIN_SECONDS;
  return isShort ? left - SHORT_COPY_SECONDS : left;
}

const newDue = (now: number): Due => ({
  offset: null,
  silentSince: now,
  askFrom: now,
  hasFailed: false,
  hasAnswered: false,
  isTooSoon: false,
  freeAt: null,
  said: null,
});

const newEntrance = (): Entrance => ({
  offset: null,
  since: null,
  askedAt: null,
  isFresh: false,
  word: null,
  otherwise: "go",
  other: null,
});

/** What plays the next song to start, after the one that is on. */
const nextHeard = (plan: PlaybackPlan, positionSeconds: number) =>
  (nextAudible(plan, positionSeconds) ?? firstInLoop(plan))?.medium;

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

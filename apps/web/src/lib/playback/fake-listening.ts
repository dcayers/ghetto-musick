/**
 * Stand-ins that keep time, for tests of what is heard and when.
 *
 * The other fakes are plain records: a test says where a deck is and what
 * Spotify answers. These move by themselves as the clock does (the test's
 * fake one), so a whole stretch of a set can be played and listened to. A file
 * ends when it is over, and a command to Spotify is heard some time after it
 * is sent and answered some time after that.
 */

import { ApiError } from "../api.js";

/** As much of an `<audio>` element as a deck touches, playing in real time. */
export class TimedAudioElement {
  static made: TimedAudioElement[] = [];
  /** How long each file really is, by its address. A minute and forty without one. */
  static lengths = new Map<string, number>();
  /** How long a file takes to load. */
  static loadMs = 0;
  /** Every file that was started, by address, for however short a moment. */
  static started: string[] = [];

  /** The files that can be heard just now, by address. */
  static heard(): string[] {
    return TimedAudioElement.made.filter((audio) => audio.isHeard).map((audio) => audio.src);
  }

  preload = "";
  volume = 1;
  preservesPitch = true;
  seeking = false;
  private url = "";
  private rate = 1;
  private at = 0;
  private isPlaying = false;
  private since = 0;
  private loadedAt = Number.POSITIVE_INFINITY;

  constructor() {
    TimedAudioElement.made.push(this);
  }

  private get isLoaded(): boolean {
    return this.url !== "" && performance.now() >= this.loadedAt;
  }

  /** Brings the place up to now. */
  private pass(): void {
    if (!this.isLoaded) return;
    const now = performance.now();
    if (this.isPlaying) {
      this.at += (Math.max(0, now - Math.max(this.since, this.loadedAt)) / 1000) * this.rate;
    }
    this.since = now;
    if (this.at >= this.duration) {
      this.at = this.duration;
      this.isPlaying = false;
    }
  }

  get playbackRate(): number {
    return this.rate;
  }
  set playbackRate(rate: number) {
    // What has gone by went by at the old one.
    this.pass();
    this.rate = rate;
  }
  get src(): string {
    return this.url;
  }
  set src(url: string) {
    this.url = url;
  }
  load(): void {
    this.playbackRate = 1;
    this.at = 0;
    this.isPlaying = false;
    this.loadedAt = performance.now() + TimedAudioElement.loadMs;
  }
  removeAttribute(name: string): void {
    if (name === "src") this.url = "";
  }
  get duration(): number {
    return this.isLoaded ? (TimedAudioElement.lengths.get(this.url) ?? 100) : Number.NaN;
  }
  get readyState(): number {
    return this.isLoaded ? 4 : 0;
  }
  get currentTime(): number {
    this.pass();
    return this.at;
  }
  set currentTime(seconds: number) {
    this.pass();
    this.at = seconds;
  }
  get ended(): boolean {
    this.pass();
    return this.isLoaded && this.at >= this.duration;
  }
  get paused(): boolean {
    this.pass();
    return !this.isPlaying;
  }
  get isHeard(): boolean {
    return !this.paused && this.isLoaded && this.volume > 0;
  }
  play(): Promise<void> {
    // What an element does with a file that is over: it starts it again.
    if (this.ended) this.at = 0;
    this.since = performance.now();
    this.isPlaying = true;
    TimedAudioElement.started.push(this.url);
    return Promise.resolve();
  }
  pause(): void {
    this.pass();
    this.isPlaying = false;
  }
  addEventListener(): void {}
}

interface SpotifySound {
  readonly spotifyId: string;
  readonly fromSeconds: number;
  readonly since: number;
  /** On because of a command of ours: the song itself, or what followed it. */
  readonly isOurs: boolean;
}

type CommandKind = "play" | "pause" | "look";

/**
 * The listener's Spotify app, behind FlowGraph's API.
 *
 * It does what it is told `landsMs` after the command is sent and the answer
 * comes back at `answersMs`. The listener can use it too.
 */
export class FakeSpotify {
  /** Every command sent, in order. Looks are left out. */
  readonly commands: string[] = [];
  /** When each start was sent, in seconds of the test's clock. */
  readonly playsAt: number[] = [];
  /** How often it has been asked what it is doing. */
  looks = 0;
  /** Music of the listener's own that a command of ours stopped. */
  readonly wronged: string[] = [];
  /**
   * Pauses that were sent while nothing we put on could have been sounding,
   * by what was on instead. A song of ours that ended by itself, or that the
   * listener paused, still could have been: nobody has told us that it is not.
   */
  readonly needless: string[] = [];
  landsMs = 200;
  /**
   * How long after a start the music begins, on a slow speaker or connection.
   * It says that it is playing all the while, and that it has not moved.
   */
  beginsMs = 0;
  answersMs = 300;
  /** How long after a question what it is doing is looked at. As it answers, without one. */
  seesMs: number | null = null;
  /** How long a command takes to fail. As long as an answer, without one. */
  failsMs: number | null = null;
  /**
   * What it says of its place in a song that has run out. Spotify does not
   * document it, so whatever goes by it has to be right for each of these.
   */
  saysOfTheEnd: "back at the start" | "at the end" | "nothing" = "back at the start";
  /** Why the next commands are refused, by kind. Nothing lands when they are. */
  refuses: Partial<Record<CommandKind, string>> = {};
  /**
   * The next commands whose answer never arrives, by kind, as when the
   * network goes. Whether the command itself still got there is the point:
   * from the page the two cannot be told apart.
   */
  loses: Partial<Record<CommandKind, "after it landed" | "before it landed">> = {};
  /** What it goes on to by itself when a song is over; nothing without one. */
  autoplay: string | null = null;
  isOpen = true;
  readonly lengths = new Map<string, number>();
  private sound: SpotifySound | null = null;
  private pausedAt = 0;
  private isPlaying = false;
  private hasRunOut = false;
  private unanswered = 0;
  private landing = 0;
  private answering = 0;

  /** True when nothing has been asked of it that it has yet to answer. */
  get isSettled(): boolean {
    return this.unanswered === 0;
  }

  /** True while a start is on its way that will replace whatever is on when it lands. */
  get isBeingStarted(): boolean {
    return this.landing > 0;
  }

  /**
   * True while what it was doing is on its way back as an answer. What the
   * listener does now is not in that.
   */
  get isAnswering(): boolean {
    return this.answering > 0;
  }

  private lengthOf(spotifyId: string): number {
    return this.lengths.get(spotifyId) ?? 100;
  }

  /** Where it is, having moved on by itself if the song is over. */
  private now(): { spotifyId: string; seconds: number; isPlaying: boolean } | null {
    const { sound } = this;
    if (sound === null) return null;
    if (!this.isPlaying) {
      return { spotifyId: sound.spotifyId, seconds: this.pausedAt, isPlaying: false };
    }
    const seconds = sound.fromSeconds + Math.max(0, performance.now() - sound.since) / 1000;
    if (seconds < this.lengthOf(sound.spotifyId)) {
      return { spotifyId: sound.spotifyId, seconds, isPlaying: true };
    }
    if (this.autoplay === null || this.autoplay === sound.spotifyId) {
      this.isPlaying = false;
      this.hasRunOut = true;
      this.pausedAt = 0;
    } else {
      // Its own choice, but only on because of the song that was asked for.
      this.sound = {
        spotifyId: this.autoplay,
        fromSeconds: 0,
        since: performance.now(),
        isOurs: sound.isOurs,
      };
    }
    return this.now();
  }

  /** The id of what can be heard from it, or null. */
  get heard(): string | null {
    const now = this.now();
    return now?.isPlaying ? now.spotifyId : null;
  }

  /** The same, when it is on because of us. */
  get heardFromUs(): string | null {
    return this.sound?.isOurs === true ? this.heard : null;
  }

  private send<T>(kind: CommandKind, land: () => void, answer: () => T): Promise<T> {
    const refusal = this.refuses[kind];
    const lost = this.loses[kind];
    this.unanswered += 1;
    const isFailing = lost !== undefined || refusal !== undefined;
    return new Promise<T>((resolve, reject) => {
      if (refusal === undefined && lost !== "before it landed") setTimeout(land, this.landsMs);
      setTimeout(() => {
        this.unanswered -= 1;
        // What `fetch` rejects with, and what FlowGraph's API answers.
        if (lost !== undefined) reject(new TypeError("Failed to fetch"));
        else if (refusal !== undefined) reject(new ApiError(refusal, 409));
        else resolve(answer());
      }, isFailing ? (this.failsMs ?? this.answersMs) : this.answersMs);
    });
  }

  readonly play = (trackId: string, positionMs: number) => {
    this.commands.push(`play ${trackId} ${Math.round(positionMs / 1000)}`);
    this.playsAt.push(performance.now() / 1000);
    this.landing += 1;
    setTimeout(() => (this.landing -= 1), this.landsMs);
    const spotifyId = `sp-${trackId}`;
    return this.send(
      "play",
      () => {
        this.sound = {
          spotifyId,
          fromSeconds: positionMs / 1000,
          since: performance.now() + this.beginsMs,
          isOurs: true,
        };
        this.isPlaying = true;
        this.hasRunOut = false;
      },
      () => ({
        spotifyId,
        url: `https://open.spotify.com/track/${spotifyId}`,
        device: { name: "Dee's MacBook" },
      }),
    );
  };

  readonly pause = () => {
    this.commands.push("pause");
    if (this.sound?.isOurs !== true) this.needless.push(this.sound?.spotifyId ?? "nothing");
    return this.send(
      "pause",
      () => {
        const now = this.now();
        if (now === null) return;
        if (now.isPlaying) {
          if (this.sound?.isOurs === false) this.wronged.push(now.spotifyId);
          this.listenerPauses();
        }
        // Stopped, and we know it: from here on nothing of ours is on.
        if (this.sound !== null) this.sound = { ...this.sound, isOurs: false };
      },
      () => undefined,
    );
  };

  /** What it answers when it is asked what it is doing. */
  readonly look = () => {
    this.looks += 1;
    let seen: ReturnType<FakeSpotify["seen"]> | null = null;
    if (this.seesMs !== null) {
      setTimeout(() => {
        seen = this.seen();
        this.answering += 1;
      }, this.seesMs);
      setTimeout(() => (this.answering -= 1), this.answersMs);
    }
    return this.send(
      "look",
      () => undefined,
      () => seen ?? this.seen(),
    );
  };

  private seen() {
    const now = this.isOpen ? this.now() : null;
    const end = this.hasRunOut ? this.saysOfTheEnd : null;
    return {
      device: this.isOpen ? { name: "Dee's MacBook" } : null,
      isPlaying: now?.isPlaying ?? false,
      progressMs:
        now === null || end === "nothing"
          ? null
          : (end === "at the end" ? this.lengthOf(now.spotifyId) : now.seconds) * 1000,
      item:
        now === null
          ? null
          : {
              spotifyId: now.spotifyId,
              // As the library has it, for a song that was asked for.
              title: now.spotifyId.replace(/^sp-/, "Title "),
              artist: now.spotifyId.startsWith("sp-") ? "The Artist" : "Somebody Else",
              album: null,
              durationMs: this.lengthOf(now.spotifyId) * 1000,
              artworkUrl: null,
              url: `https://open.spotify.com/track/${now.spotifyId}`,
            },
    };
  }

  /** The listener presses pause in the Spotify app. */
  listenerPauses(): void {
    const now = this.now();
    if (now === null) return;
    if (now.isPlaying) this.pausedAt = now.seconds;
    this.isPlaying = false;
  }

  /** The listener presses play there, and what was paused goes on. It is their doing now. */
  listenerResumes(): void {
    const now = this.now();
    if (now === null || now.isPlaying) return;
    const { spotifyId, seconds: fromSeconds } = now;
    this.sound = { spotifyId, fromSeconds, since: performance.now(), isOurs: false };
    this.isPlaying = true;
    this.hasRunOut = false;
  }

  /** The listener puts on something of their own. Name it `own-…`. */
  listenerPlays(spotifyId: `own-${string}`): void {
    this.sound = { spotifyId, fromSeconds: 0, since: performance.now(), isOurs: false };
    this.isPlaying = true;
    this.hasRunOut = false;
  }
}

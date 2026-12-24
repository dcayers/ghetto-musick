/**
 * Stand-ins that keep time, for tests of what is heard and when.
 *
 * The other fakes are plain records: a test says where a deck is and what
 * Spotify answers. These move by themselves as the clock does (the test's
 * fake one), so a whole stretch of a set can be played and listened to. A file
 * ends when it is over, and a command to Spotify is heard some time after it
 * is sent and answered some time after that.
 */

/** As much of an `<audio>` element as a deck touches, playing in real time. */
export class TimedAudioElement {
  static made: TimedAudioElement[] = [];
  /** How long each file really is, by its address. A minute and forty without one. */
  static lengths = new Map<string, number>();
  /** How long a file takes to load. */
  static loadMs = 0;

  /** The files that can be heard just now, by address. */
  static heard(): string[] {
    return TimedAudioElement.made.filter((audio) => audio.isHeard).map((audio) => audio.src);
  }

  preload = "";
  volume = 1;
  playbackRate = 1;
  preservesPitch = true;
  seeking = false;
  private url = "";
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
      this.at += (Math.max(0, now - Math.max(this.since, this.loadedAt)) / 1000) * this.playbackRate;
    }
    this.since = now;
    if (this.at >= this.duration) {
      this.at = this.duration;
      this.isPlaying = false;
    }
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
}

/**
 * The listener's Spotify app, behind FlowGraph's API.
 *
 * It does what it is told `landsMs` after the command is sent and the answer
 * comes back at `answersMs`. The listener can use it too.
 */
export class FakeSpotify {
  /** Every command sent, in order. Looks are left out. */
  readonly commands: string[] = [];
  /** Music of the listener's own that a command of ours stopped. */
  readonly wronged: string[] = [];
  landsMs = 200;
  answersMs = 300;
  /** Why the next commands fail, by kind. Nothing lands when they do. */
  refuses: { play?: string; pause?: string; look?: string } = {};
  /** What it goes on to by itself when a song is over; nothing without one. */
  autoplay: string | null = null;
  isOpen = true;
  readonly lengths = new Map<string, number>();
  private sound: SpotifySound | null = null;
  private pausedAt = 0;
  private isPlaying = false;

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
    const seconds = sound.fromSeconds + (performance.now() - sound.since) / 1000;
    if (seconds < this.lengthOf(sound.spotifyId)) {
      return { spotifyId: sound.spotifyId, seconds, isPlaying: true };
    }
    if (this.autoplay === null || this.autoplay === sound.spotifyId) {
      this.isPlaying = false;
      this.pausedAt = 0;
    } else {
      // Its own choice, but only on because of the song that was asked for.
      this.sound = { spotifyId: this.autoplay, fromSeconds: 0, since: performance.now() };
    }
    return this.now();
  }

  /** The id of what can be heard from it, or null. */
  get heard(): string | null {
    const now = this.now();
    return now?.isPlaying ? now.spotifyId : null;
  }

  private send<T>(kind: "play" | "pause" | "look", land: () => void, answer: () => T): Promise<T> {
    const refusal = this.refuses[kind];
    return new Promise<T>((resolve, reject) => {
      if (refusal === undefined) setTimeout(land, this.landsMs);
      setTimeout(() => {
        if (refusal === undefined) resolve(answer());
        else reject(new Error(refusal));
      }, this.answersMs);
    });
  }

  readonly play = (trackId: string, positionMs: number) => {
    this.commands.push(`play ${trackId} ${Math.round(positionMs / 1000)}`);
    const spotifyId = `sp-${trackId}`;
    return this.send(
      "play",
      () => {
        this.sound = { spotifyId, fromSeconds: positionMs / 1000, since: performance.now() };
        this.isPlaying = true;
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
    return this.send(
      "pause",
      () => {
        const now = this.now();
        if (!now?.isPlaying) return;
        if (now.spotifyId.startsWith("own-")) this.wronged.push(now.spotifyId);
        this.listenerPauses();
      },
      () => undefined,
    );
  };

  /** What it answers when it is asked what it is doing. */
  readonly look = () =>
    this.send(
      "look",
      () => undefined,
      () => {
        const now = this.isOpen ? this.now() : null;
        return {
          device: this.isOpen ? { name: "Dee's MacBook" } : null,
          isPlaying: now?.isPlaying ?? false,
          progressMs: now === null ? null : now.seconds * 1000,
          item:
            now === null
              ? null
              : {
                  spotifyId: now.spotifyId,
                  title: "Spotify's Title",
                  artist: "Spotify's Artist",
                  album: null,
                  durationMs: this.lengthOf(now.spotifyId) * 1000,
                  artworkUrl: null,
                  url: `https://open.spotify.com/track/${now.spotifyId}`,
                },
        };
      },
    );

  /** The listener presses pause in the Spotify app. */
  listenerPauses(): void {
    const now = this.now();
    if (now === null) return;
    this.pausedAt = now.seconds;
    this.isPlaying = false;
  }

  /** The listener puts on something of their own. Name it `own-…`. */
  listenerPlays(spotifyId: `own-${string}`): void {
    this.sound = { spotifyId, fromSeconds: 0, since: performance.now() };
    this.isPlaying = true;
  }
}

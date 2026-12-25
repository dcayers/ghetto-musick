/**
 * Spotify's own player in this browser tab — ADR-0014, amendment on the tab.
 *
 * Spotify's Web Playback SDK makes the page one more device of the account, like
 * the app on a phone. Playing in it is then what playing anywhere is: the server
 * is told which song and where, and which device. So nothing here plays, pauses
 * or skips. It opens the device, hands Spotify the key it asks for, and says when
 * the device is there and why it is not.
 *
 * The SDK plays the sound in a frame of its own, protected, and gives the page no
 * way to it. Effects are heard on it only when the DJ shares the tab for that
 * (`effects-window.ts`). FlowGraph never mixes it with anything.
 */

/** As much of the SDK as is used. The names are Spotify's. */
export interface SpotifySdkPlayer {
  /** False when it could not. */
  connect(): Promise<boolean>;
  disconnect(): void;
  /** Lets sound start that no press starts. Only counts during a press. */
  activateElement(): Promise<void>;
  /** Null when the account plays somewhere else, or nothing. */
  getCurrentState(): Promise<{ readonly paused: boolean; readonly position: number } | null>;
  addListener(
    event: "ready" | "not_ready",
    listener: (at: { readonly device_id: string }) => void,
  ): boolean;
  addListener(event: SdkFailure | "autoplay_failed", listener: () => void): boolean;
}

type SdkFailure =
  | "initialization_error"
  | "authentication_error"
  | "account_error"
  | "playback_error";

/** Where the player is in the song that it has on. */
export interface TabPlace {
  readonly positionMs: number;
  readonly isPaused: boolean;
}

export interface SpotifySdk {
  readonly Player: new (options: {
    readonly name: string;
    readonly getOAuthToken: (give: (token: string) => void) => void;
  }) => SpotifySdkPlayer;
}

declare global {
  interface Window {
    Spotify?: SpotifySdk;
    onSpotifyWebPlaybackSDKReady?: () => void;
  }
}

/** Spotify serves it from here and from nowhere else, and asks that it is not copied. */
const SDK_URL = "https://sdk.scdn.co/spotify-player.js";

/** Those that decode protected sound: in Chrome and Firefox, in Safari, in Edge. */
const KEY_SYSTEMS = ["com.widevine.alpha", "com.apple.fps", "com.microsoft.playready"];
const PROTECTED_SOUND: MediaKeySystemConfiguration[] = [
  {
    initDataTypes: ["cenc", "sinf"],
    audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }],
  },
];

/**
 * Whether this browser can play what Spotify sends, which is protected. Asked of
 * the browser and of nobody else: one that cannot has no use for Spotify's script,
 * a key, or a device on the account.
 */
export async function canPlaySpotify(): Promise<boolean> {
  if (typeof navigator.requestMediaKeySystemAccess !== "function") return false;
  for (const system of KEY_SYSTEMS) {
    try {
      await navigator.requestMediaKeySystemAccess(system, PROTECTED_SOUND);
      return true;
    } catch {
      // Not this one.
    }
  }
  return false;
}

let loading: Promise<SpotifySdk> | null = null;

/** Spotify's script, asked for once. After a failure the next call asks again. */
export function loadSpotifySdk(): Promise<SpotifySdk> {
  loading ??= new Promise<SpotifySdk>((resolve, reject) => {
    const script = document.createElement("script");
    window.onSpotifyWebPlaybackSDKReady = () => {
      if (window.Spotify === undefined) reject(new Error("The script came without a player"));
      else resolve(window.Spotify);
    };
    script.onerror = () => reject(new Error("The script could not be loaded"));
    script.async = true;
    script.src = SDK_URL;
    document.head.append(script);
  }).catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

/** Why the tab is no player, for the DJ. The songs then play in Spotify's apps, as without it. */
export const TAB_TROUBLE = {
  script:
    "Spotify's player could not be loaded into this tab. An ad blocker or the network may be " +
    "in the way. Reload the page to try again.",
  browser: "This browser cannot play Spotify in a tab. Chrome can.",
  key:
    "Spotify did not accept this tab as a player. Reload the page to try again. If that does " +
    "not help, connect Spotify again.",
  account: "Spotify plays in a browser tab only for Premium accounts.",
  closed: "Spotify's player did not open in this tab. Reload the page to try again.",
  refused: "Spotify would not play in this tab. Reload the page to try again.",
} as const;

/** The songs of the set that fail go on failing in the tab, and it is still there. */
const SONG_FAILED = "Spotify could not play that song in this tab.";
const SOUND_BLOCKED = "The browser did not let Spotify start the sound in this tab. Press Play.";

export interface SpotifyTabPlayerDeps {
  /** What the device is called, here and in Spotify's apps. */
  readonly name: string;
  readonly load: () => Promise<SpotifySdk>;
  /** A key for Spotify. Asked for when it opens, and again each time one has run out. */
  readonly token: () => Promise<string>;
  /** Takes Spotify's id for the tab, and answers with what a Play calls it. */
  readonly register: (deviceId: string) => Promise<string>;
  /** Why asking for either of them again comes to nothing, for the DJ. Null when it may not. */
  readonly whyNoUse: (error: unknown) => string | null;
  /** For how long it asked to be left alone. Null when it did not. */
  readonly retryAfterMs: (error: unknown) => number | null;
  /** The tab is a device now, and this is what a Play calls it. */
  readonly onReady: (ref: string) => void;
  /** It is not one any more, and may be again in a moment. */
  readonly onLost: () => void;
  /** It is closed: Spotify did not take its key. That can be one that has run out. */
  readonly onKeyRefused: () => void;
  /**
   * It is not going to be one. In a sentence for the DJ. `isOfTab` when that is
   * about this tab (`TAB_TROUBLE`), and not about the connection as a whole.
   */
  readonly onTrouble: (why: string, isOfTab: boolean) => void;
  /** A song that did not sound, in a sentence for the DJ. The tab goes on. */
  readonly onSay: (what: string) => void;
}

/**
 * When to ask FlowGraph's server again, in ms, after it did not answer. The last
 * one from then on: a song that plays goes on without it for a while.
 */
const ASK_AGAIN_MS = [1_000, 4_000, 15_000, 60_000] as const;

export class SpotifyTabPlayer {
  private player: SpotifySdkPlayer | null = null;
  /** What Spotify calls the tab, for as long as it is a device. */
  private deviceId: string | null = null;
  /** The key that is on its way from the server, for however often it is asked for. */
  private key: Promise<string | null> | null = null;
  private isPressed = false;
  private isActivated = false;
  private isClosed = false;

  constructor(private readonly deps: SpotifyTabPlayerDeps) {}

  async open(): Promise<void> {
    let sdk: SpotifySdk;
    try {
      sdk = await this.deps.load();
    } catch {
      this.fail(TAB_TROUBLE.script);
      return;
    }
    if (this.isClosed) return;

    const player = new sdk.Player({
      name: this.deps.name,
      // Kept nowhere. Until it has one the player waits, however long.
      getOAuthToken: (give) => void this.nextKey().then((key) => key !== null && give(key)),
    });
    this.player = player;
    // For a press from before there was a player. The browser may not count that
    // one any more, so the next is passed on as well.
    if (this.isPressed) player.activateElement().catch(() => undefined);
    const heard = (action: () => void) => () => {
      if (!this.isClosed) action();
    };
    player.addListener("ready", ({ device_id }) => {
      if (!this.isClosed) void this.register(device_id);
    });
    player.addListener("not_ready", heard(() => {
      this.deviceId = null;
      this.deps.onLost();
    }));
    player.addListener("initialization_error", heard(() => this.fail(TAB_TROUBLE.browser)));
    player.addListener("authentication_error", heard(() => {
      this.close();
      this.deps.onKeyRefused();
    }));
    player.addListener("account_error", heard(() => this.fail(TAB_TROUBLE.account)));
    player.addListener("playback_error", heard(() => this.deps.onSay(SONG_FAILED)));
    player.addListener("autoplay_failed", heard(() => {
      this.isActivated = false;
      this.deps.onSay(SOUND_BLOCKED);
    }));
    const isOpen = await player.connect().catch(() => false);
    if (!isOpen) this.fail(TAB_TROUBLE.closed);
  }

  /**
   * To be called while a press is being handled. A browser lets sound start only
   * where somebody has pressed something, and the song itself starts a moment
   * later, by way of the server. A press counts for a player that is still being
   * loaded as well.
   */
  activate(): void {
    this.isPressed = true;
    if (this.player === null || this.isActivated) return;
    this.isActivated = true;
    this.player.activateElement().catch(() => {
      this.isActivated = false;
    });
  }

  /** Where it is in its song. Asked of the page, and not of Spotify. Null when it plays none. */
  async place(): Promise<TabPlace | null> {
    const state = (await this.player?.getCurrentState()) ?? null;
    return state && { positionMs: state.position, isPaused: state.paused };
  }

  close(): void {
    this.isClosed = true;
    this.player?.disconnect();
    this.player = null;
  }

  private fail(why: string, isOfTab = true): void {
    if (this.isClosed) return;
    this.close();
    this.deps.onTrouble(why, isOfTab);
  }

  private nextKey(): Promise<string | null> {
    this.key ??= this.ask(this.deps.token).finally(() => {
      this.key = null;
    });
    return this.key;
  }

  private async register(deviceId: string): Promise<void> {
    this.deviceId = deviceId;
    const ref = await this.ask(() => this.deps.register(deviceId));
    if (ref !== null && this.deviceId === deviceId) this.deps.onReady(ref);
  }

  /** Asks FlowGraph's server, which may be away for a moment. Null when nothing comes of it. */
  private async ask<T>(question: () => Promise<T>): Promise<T | null> {
    for (let tries = 0; !this.isClosed; tries += 1) {
      try {
        const answer = await question();
        return this.isClosed ? null : answer;
      } catch (error) {
        const why = this.deps.whyNoUse(error);
        if (why !== null) {
          this.fail(why, false);
          return null;
        }
        const gap = ASK_AGAIN_MS[Math.min(tries, ASK_AGAIN_MS.length - 1)]!;
        const wait = Math.max(gap, this.deps.retryAfterMs(error) ?? 0);
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
    return null;
  }
}

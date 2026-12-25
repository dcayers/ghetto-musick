import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./api.js";
import { FakeSpotifySdk } from "./fake-spotify-sdk.js";
import { SpotifyLimitError, spotifyRetryAfterMs, whySpotifyIsNoUse } from "./spotify-api.js";
import {
  canPlaySpotify,
  loadSpotifySdk,
  SpotifyTabPlayer,
  TAB_TROUBLE,
} from "./spotify-tab-player.js";

/**
 * Opening Spotify's player in the tab, against a stand-in for its script. What
 * is held here: that the key goes to Spotify's player and nowhere else, that the
 * tab is a device only while Spotify says so, and that a tab which cannot play
 * says why, once, and is then out of the way.
 */

function setup() {
  const sdk = new FakeSpotifySdk();
  const said: string[] = [];
  const server = {
    keys: ["key-1", "key-2"],
    /** What the next questions are answered with, before it answers as it should. */
    failures: [] as Error[],
    asked: 0,
  };
  const answer = async <T>(value: () => T): Promise<T> => {
    server.asked += 1;
    const failure = server.failures.shift();
    if (failure !== undefined) throw failure;
    return value();
  };
  const player = new SpotifyTabPlayer({
    name: "FlowGraph tab",
    load: async () => sdk,
    token: () => answer(() => server.keys.shift() ?? "no more"),
    register: async (deviceId) => `ref-of-${deviceId}`,
    whyNoUse: whySpotifyIsNoUse,
    retryAfterMs: spotifyRetryAfterMs,
    onReady: (ref) => said.push(`ready ${ref}`),
    onLost: () => said.push("lost"),
    onKeyRefused: () => said.push("key refused"),
    onTrouble: (why, isOfTab) => said.push(`${isOfTab ? "tab" : "connection"}: ${why}`),
    onSay: (what) => said.push(what),
  });
  const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
  const open = async () => {
    void player.open();
    await pass(0);
  };
  return { sdk, player, said, server, pass, open };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Spotify's player in the tab", () => {
  it("is a device once Spotify says so, and until it says otherwise", async () => {
    const { sdk, said, open, pass } = setup();
    await open();
    expect(sdk.newest.options.name).toBe("FlowGraph tab");
    expect(said).toEqual([]);

    sdk.newest.says("ready", { device_id: "a" });
    await pass(0);
    sdk.newest.says("not_ready", { device_id: "a" });
    sdk.newest.says("ready", { device_id: "b" });
    await pass(0);

    expect(said).toEqual(["ready ref-of-a", "lost", "ready ref-of-b"]);
  });

  it("says where it is in its song, and nothing while it has none or is closed", async () => {
    const { sdk, player, open } = setup();
    expect(await player.place()).toBeNull();
    await open();
    expect(await player.place()).toBeNull();
    sdk.newest.state = { paused: false, position: 61_500 };
    expect(await player.place()).toEqual({ positionMs: 61_500, isPaused: false });
    player.close();
    expect(await player.place()).toBeNull();
  });

  it("is not one when the connection was gone before the server had its name", async () => {
    const { sdk, said, open, pass } = setup();
    await open();

    sdk.newest.says("ready", { device_id: "a" });
    sdk.newest.says("not_ready", { device_id: "a" });
    await pass(0);

    expect(said).toEqual(["lost"]);
  });

  it("gets a new key each time it asks for one", async () => {
    const { sdk, open, pass } = setup();
    await open();
    expect(sdk.newest.keys).toEqual(["key-1"]);

    sdk.newest.askForKey();
    await pass(0);
    expect(sdk.newest.keys).toEqual(["key-1", "key-2"]);
  });

  it("asks the server again when it was away for a moment", async () => {
    const { sdk, said, server, open, pass } = setup();
    server.failures = [new TypeError("Failed to fetch"), new ApiError("Try again shortly.", 502)];
    await open();
    expect(sdk.newest.keys).toEqual([]);

    await pass(5);
    expect(sdk.newest.keys).toEqual(["key-1"]);
    expect(said).toEqual([]);
  });

  it("stays open while the server is away for long, and has its key once that is back", async () => {
    const { sdk, said, server, open, pass } = setup();
    await open();
    sdk.newest.says("ready", { device_id: "a" });
    await pass(0);

    // An hour later, with a song on.
    server.asked = 0;
    server.failures = Array.from({ length: 6 }, () => new TypeError("Failed to fetch"));
    sdk.newest.askForKey();
    await pass(10 * 60);
    expect(server.asked).toBe(7);
    expect(sdk.newest.keys).toEqual(["key-1", "key-2"]);
    expect(sdk.newest.isConnected).toBe(true);
    expect(said).toEqual(["ready ref-of-a"]);
  });

  it("asks the server once, however often it is asked itself, and gives each its answer", async () => {
    const { sdk, server, open, pass } = setup();
    await open();
    server.asked = 0;
    server.failures = [new TypeError("Failed to fetch"), new TypeError("Failed to fetch")];
    for (let times = 0; times < 10; times += 1) sdk.newest.askForKey();
    await pass(30);
    expect(server.asked).toBe(3);
    expect(sdk.newest.keys).toEqual(["key-1", ...Array.from({ length: 10 }, () => "key-2")]);

    // That one is not for the next time.
    server.keys = ["key-3"];
    sdk.newest.askForKey();
    await pass(0);
    expect(sdk.newest.keys.at(-1)).toBe("key-3");
  });

  it("leaves the server alone for as long as it says", async () => {
    const { sdk, server, open, pass } = setup();
    server.failures = [new SpotifyLimitError("Spotify is limiting requests.", 503, 90)];
    await open();
    await pass(89);
    expect(server.asked).toBe(1);
    await pass(2);
    expect(sdk.newest.keys).toEqual(["key-1"]);
  });

  it("does not ask again for a key that it may not have, and says why", async () => {
    const { sdk, said, server, open, pass } = setup();
    server.failures = [new ApiError("Only the person who connected Spotify can.", 409)];
    await open();
    await pass(60);

    expect(server.asked).toBe(1);
    expect(sdk.newest.keys).toEqual([]);
    expect(said).toEqual(["connection: Only the person who connected Spotify can."]);
  });

  it.each([
    ["initialization_error", TAB_TROUBLE.browser],
    ["account_error", TAB_TROUBLE.account],
  ])("says what %s means, once, and closes", async (event, why) => {
    const { sdk, said, open, pass } = setup();
    await open();

    sdk.newest.says(event);
    sdk.newest.says("not_ready", { device_id: "a" });
    sdk.newest.says("ready", { device_id: "a" });
    sdk.newest.says(event);
    await pass(0);

    expect(said).toEqual([`tab: ${why}`]);
    expect(sdk.newest.isConnected).toBe(false);
  });

  it("closes when its key is not taken, and leaves what to do about that", async () => {
    const { sdk, said, open, pass } = setup();
    await open();
    sdk.newest.says("authentication_error");
    sdk.newest.says("authentication_error");
    sdk.newest.says("not_ready", { device_id: "a" });
    await pass(0);
    expect(said).toEqual(["key refused"]);
    expect(sdk.newest.isConnected).toBe(false);
  });

  it("passes on a press from before it was there, and the next one too", async () => {
    const { sdk, player, open } = setup();
    player.activate();
    await open();
    expect(sdk.newest.activations).toBe(1);
    player.activate();
    player.activate();
    expect(sdk.newest.activations).toBe(2);
  });

  it("says so when it does not open and does not say why", async () => {
    const { sdk, said, open } = setup();
    sdk.opens = false;
    await open();
    expect(said).toEqual([`tab: ${TAB_TROUBLE.closed}`]);
  });

  it("stays a device when one song fails, or the browser wants a press", async () => {
    const { sdk, player, said, open } = setup();
    await open();
    sdk.newest.says("playback_error");
    expect(said).toEqual(["Spotify could not play that song in this tab."]);

    player.activate();
    player.activate();
    expect(sdk.newest.activations).toBe(1);
    sdk.newest.says("autoplay_failed");
    expect(said).toHaveLength(2);
    // The next press counts again.
    player.activate();
    expect(sdk.newest.activations).toBe(2);
    expect(sdk.newest.isConnected).toBe(true);
  });

  it("says nothing any more once it is closed, nor hands out a key", async () => {
    const { sdk, player, said, open, pass } = setup();
    await open();
    player.close();

    sdk.newest.askForKey();
    sdk.newest.says("ready", { device_id: "a" });
    await pass(0);
    expect(sdk.newest.keys).toEqual(["key-1"]);
    expect(said).toEqual([]);
  });
});

describe("whether the browser can play it", () => {
  const withKeySystems = (...known: string[]) => {
    const asked: string[] = [];
    vi.stubGlobal("navigator", {
      requestMediaKeySystemAccess: async (system: string) => {
        asked.push(system);
        if (!known.includes(system)) throw new DOMException("Unsupported", "NotSupportedError");
        return {};
      },
    });
    return asked;
  };

  it("is so in one that decodes protected sound, by whichever system it has", async () => {
    withKeySystems("com.widevine.alpha");
    expect(await canPlaySpotify()).toBe(true);
    withKeySystems("com.apple.fps");
    expect(await canPlaySpotify()).toBe(true);
  });

  it("is not in one without, or in a page that may not ask", async () => {
    // Every browser has this one, and Spotify does not use it.
    expect(withKeySystems("org.w3.clearkey")).toEqual([]);
    expect(await canPlaySpotify()).toBe(false);
    vi.stubGlobal("navigator", {});
    expect(await canPlaySpotify()).toBe(false);
  });
});

describe("Spotify's script", () => {
  it("is asked for once, and again only after it could not be had", async () => {
    const scripts: { src?: string; onerror?: () => void }[] = [];
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", {
      createElement: () => ({}),
      head: { append: (script: object) => scripts.push(script) },
    });

    const failed = loadSpotifySdk();
    scripts[0]!.onerror!();
    await expect(failed).rejects.toThrow();

    const [first, second] = [loadSpotifySdk(), loadSpotifySdk()];
    expect(scripts.map(({ src }) => src)).toEqual([
      "https://sdk.scdn.co/spotify-player.js",
      "https://sdk.scdn.co/spotify-player.js",
    ]);
    const sdk = new FakeSpotifySdk();
    window.Spotify = sdk;
    window.onSpotifyWebPlaybackSDKReady!();
    expect(await first).toBe(sdk);
    expect(await second).toBe(sdk);
  });
});

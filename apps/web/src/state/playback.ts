/**
 * Play, wired to the workspace.
 *
 * `lib/playback` holds the rules; this is the plumbing that gives them the
 * open set, real audio elements, a timer and the announcer, and publishes the
 * transport to React. It follows the workspace store rather than being part of
 * it: the transport ticks twenty times a second while playing, and nothing
 * that draws the graph should re-render for that.
 *
 * Two things carry out the plan, side by side: `PlaybackEngine` for tracks
 * played from a file here, and `SpotifyRemote` for tracks the listener's own
 * Spotify app plays (ADR-0014). The transport drives both as one engine.
 */

import { create } from "zustand";
import { PlaybackEngine, createAudioDeck, type DeckFailure } from "../lib/playback/engine.js";
import {
  TransportController,
  type TransportSnapshot,
} from "../lib/playback/controller.js";
import { buildPlan, type SpotifyAccess } from "../lib/playback/plan.js";
import {
  SpotifyRemote,
  type SpotifyInterruption,
  type SpotifyNowPlaying,
} from "../lib/playback/spotify-remote.js";
import {
  getSpotifyPlayer,
  pauseSpotify,
  playOnSpotify,
  spotifyFailureMessage,
} from "../lib/spotify-api.js";
import { useWorkspace } from "./workspace.js";

/** How often the transport's clock is read while playing. */
const TICK_MS = 50;

/** Where a track's audio is served. Same origin as every other API call. */
export function trackAudioUrl(trackId: string): string {
  const base = (import.meta.env?.VITE_API_URL as string | undefined) ?? "";
  return `${base}/v1/tracks/${encodeURIComponent(trackId)}/audio`;
}

export interface PlaybackState extends TransportSnapshot {
  /**
   * What Spotify is playing for the set, or null when it is playing nothing
   * of ours. Carries the link and artwork the transport has to show while
   * Spotify's audio is on.
   */
  spotify: SpotifyNowPlaying | null;
  toggle: () => void;
  play: () => void;
  pause: () => void;
  stop: () => void;
  seek: (positionSeconds: number) => void;
  /** The previous (-1) or next (1) track that has audio. */
  step: (direction: -1 | 1) => void;
}

/**
 * Tracks that were tried and could not be played, with why.
 *
 * Kept for one run of Play: pressing Play from a stop forgets it, because the
 * usual cause is a drive that was not plugged in, and plugging it in should
 * not need a reload.
 */
const unplayable = new Map<string, string>();

function trackTitle(trackId: string): string {
  return (
    useWorkspace.getState().tracks.find((track) => track.id === trackId)?.title ?? "that track"
  );
}

/**
 * Asks the server why a file would not play.
 *
 * The media element only says "error". The route says which: no file here
 * now, not an audio file — or a healthy 206, which leaves the browser's own
 * decoder as the thing that refused.
 */
async function failureReason(trackId: string, failure: DeckFailure): Promise<string> {
  try {
    const response = await fetch(trackAudioUrl(trackId), {
      credentials: "include",
      headers: { Range: "bytes=0-0" },
    });
    if (response.ok) {
      return failure === "stalled"
        ? "its file did not start playing"
        : "this browser cannot play its file format";
    }
    if (response.status === 401) return "you are signed out";
    if (response.status === 404) {
      const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
      const message = typeof body?.message === "string" ? body.message : "";
      if (message.includes("not on this computer")) {
        return "its file is not on this computer right now";
      }
      if (message.includes("not an audio file")) return "its file is not an audio file";
      return "it has no audio file";
    }
    return "the server could not send its file";
  } catch {
    return "the server could not be reached";
  }
}

const files = new PlaybackEngine({
  createDeck: createAudioDeck,
  urlFor: trackAudioUrl,
  onFailure: (trackId, failure) => {
    if (failure === "blocked") {
      controller.blocked();
      return;
    }
    if (unplayable.has(trackId)) return;
    // Marked at once so the transport moves on, and reworded when the server
    // has said what was wrong.
    unplayable.set(trackId, "its file could not be played");
    refreshPlan();
    const title = trackTitle(trackId);
    void failureReason(trackId, failure).then((reason) => {
      if (!unplayable.has(trackId)) return;
      unplayable.set(trackId, reason);
      refreshPlan();
      useWorkspace.getState().announceFailure(`Cannot play ${title}: ${reason}.`);
    });
  },
});

/** A rejection the remote can show: its message is the sentence for the DJ. */
async function forSpotify<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw new Error(spotifyFailureMessage(error));
  }
}

const INTERRUPTED: Readonly<Record<Exclude<SpotifyInterruption, "closed">, string>> = {
  paused: "Paused in Spotify.",
  replaced: "Spotify is playing something else, so the set is paused here.",
};

const spotify = new SpotifyRemote({
  commands: {
    play: async (trackId, positionMs) => {
      const started = await forSpotify(playOnSpotify(trackId, positionMs));
      return {
        spotifyId: started.spotifyId,
        url: started.url,
        deviceName: started.device.name,
      };
    },
    pause: () => forSpotify(pauseSpotify()),
    observe: async () => {
      const seen = await getSpotifyPlayer();
      return {
        deviceName: seen.device?.name ?? null,
        isPlaying: seen.isPlaying,
        progressSeconds: seen.progressMs === null ? null : seen.progressMs / 1000,
        item:
          seen.item === null
            ? null
            : {
                spotifyId: seen.item.spotifyId,
                title: seen.item.title,
                artist: seen.item.artist,
                album: seen.item.album,
                durationSeconds:
                  seen.item.durationMs === null ? null : seen.item.durationMs / 1000,
                artworkUrl: seen.item.artworkUrl,
                url: seen.item.url,
              },
      };
    },
  },
  onFailure: (message) => controller.hold(message),
  onInterrupted: (why) => {
    if (why === "closed") {
      controller.hold("Spotify is no longer open on any device. Open it, then press Play.");
    } else {
      controller.interrupted(INTERRUPTED[why]);
    }
  },
  onEnded: (untilSeconds) => controller.seek(untilSeconds),
  onNowPlaying: (now) => usePlayback.setState({ spotify: now }),
});

const controller: TransportController = new TransportController({
  engine: {
    sync: (plan, positionSeconds, playing, nowSeconds, jumped) => {
      files.sync(plan, positionSeconds, playing, nowSeconds, jumped);
      spotify.sync(plan, positionSeconds, playing, nowSeconds);
    },
    reset: () => {
      files.reset();
      spotify.reset();
    },
  },
  now: () => performance.now(),
  startTicking: (tick) => {
    const id = setInterval(tick, TICK_MS);
    return () => clearInterval(id);
  },
  announce: (message) => useWorkspace.getState().announce(message),
  announceFailure: (message) => useWorkspace.getState().announceFailure(message),
  onChange: (snapshot) => usePlayback.setState(snapshot),
});

/**
 * Whether Play may use Spotify. Not known here: the connection's status is a
 * query, and queries belong to React (`useSpotifyAccess`), which reports it.
 */
let spotifyAccess: SpotifyAccess = "unconfigured";

export function setSpotifyAccess(access: SpotifyAccess): void {
  if (access === spotifyAccess) return;
  spotifyAccess = access;
  refreshPlan();
}

function refreshPlan(): void {
  const { set, tracks, transitions } = useWorkspace.getState();
  controller.setPlan(buildPlan(set, tracks, transitions, unplayable, spotifyAccess), set.name);
}

export const usePlayback = create<PlaybackState>(() => ({
  ...controller.snapshot(),
  spotify: null,
  toggle: () => {
    if (controller.snapshot().status === "stopped") usePlayback.getState().play();
    else controller.toggle();
  },
  play: () => {
    if (controller.snapshot().status === "stopped" && unplayable.size > 0) {
      unplayable.clear();
      refreshPlan();
    }
    controller.play();
  },
  pause: () => controller.pause(),
  stop: () => controller.stop(),
  seek: (positionSeconds) => controller.seek(positionSeconds),
  step: (direction) => controller.step(direction),
}));

refreshPlan();

useWorkspace.subscribe((state, previous) => {
  if (state.setId !== previous.setId || state.source !== previous.source) {
    // Another set is a different thing to play, not this one edited.
    controller.abandon();
    unplayable.clear();
  }
  if (
    state.set !== previous.set ||
    state.tracks !== previous.tracks ||
    state.transitions !== previous.transitions ||
    state.setId !== previous.setId
  ) {
    refreshPlan();
  }
});

/*
 * Closing the tab stops a file by taking its audio element away. Spotify is
 * another program and would play on, so it is told. `keepalive` is what lets
 * the request outlive the page; the generated client has no way to ask for it.
 */
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    if (!spotify.commanding) return;
    const base = (import.meta.env?.VITE_API_URL as string | undefined) ?? "";
    void fetch(`${base}/v1/integrations/spotify/player/pause`, {
      method: "PUT",
      credentials: "include",
      keepalive: true,
    }).catch(() => undefined);
  });
}

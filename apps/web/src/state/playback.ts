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
 * Spotify plays, in its app or in this tab (ADR-0014). The transport drives both
 * as one engine.
 *
 * Effects reach Play through `setSetEffects`, and what is sounding is
 * published as `soundingNow` (ADR-0016). On the songs that Spotify plays in this
 * tab they are heard once the DJ has turned that on (`spotify-effects.ts`).
 *
 * A control that lets one mix be heard on its own needs three things from
 * here: `toggleAudition` to press, `useIsAuditioning` for whether it is this
 * mix that is on, and `useAuditionOf` for whether it can be heard and what to
 * say about it.
 *
 * The cursor is the transport's place in the set, so it is there while
 * nothing plays: `positionSeconds` with `status` "stopped" is where Play will
 * start. Each set keeps its own for as long as the page is open, and its loop,
 * which is a stretch that Play goes round and round in.
 */

import { useMemo } from "react";
import { create } from "zustand";
import { auditionOf, type Audition } from "../lib/playback/audition.js";
import { AudioOutput, RELEASE_MS } from "../lib/playback/audio-graph.js";
import type { PlaybackEffect } from "../lib/playback/effects.js";
import { PlaybackEngine, type DeckFailure } from "../lib/playback/engine.js";
import {
  BLOCKED,
  TransportController,
  type LoopNow,
  type TransportSnapshot,
} from "../lib/playback/controller.js";
import { FilesPlayer } from "../lib/playback/files-player.js";
import { LoopAudio, decodeFrom } from "../lib/playback/loop-audio.js";
import { HeldMessages } from "../lib/playback/held-messages.js";
import type { LoopRegion } from "../lib/playback/loop.js";
import {
  NOTHING_SOUNDING,
  buildPlan,
  goOf,
  needsProcessing,
  soundingAt,
  soundingNow,
  type PlaybackPlan,
  type SoundingNow,
  type SpotifyAccess,
} from "../lib/playback/plan.js";
import {
  SpotifyRefusal,
  SpotifyRemote,
  type SpotifyInterruption,
  type SpotifyNowPlaying,
} from "../lib/playback/spotify-remote.js";
import { Ticker } from "../lib/playback/ticker.js";
import { ApiError } from "../lib/api.js";
import { elapsedMs } from "../lib/elapsed.js";
import { SongClocks } from "../lib/song-clocks.js";
import { SpotifyRecovery, type HeldAt } from "../lib/spotify-recovery.js";
import {
  SpotifyDeviceError,
  type SpotifyDeviceProblem,
  getSpotifyPlayer,
  pauseSpotify,
  playOnSpotify,
  spotifyFailureMessage,
  type SpotifyPlayerDevice,
  type SpotifyPlayerState,
  type SpotifyStartReason,
} from "../lib/spotify-api.js";
import { askForTurn, songRefused, songSent, takeTurn } from "../lib/spotify-turn.js";
import { NO_LOOP, loopTimes } from "../lib/timeline-loop.js";
import type { WorkspaceTransition } from "../lib/workspace-data.js";
import { learnLength } from "./learned-lengths.js";
import {
  chooseOfferedDevice,
  forgetPlayedOn,
  goesTo,
  goWithDevice,
  goWithShownDevice,
  heardItHasGone,
  heardOfActive,
  heardOnDevice,
  isAnotherTab,
  isListed,
  isGivenUp,
  isThisTab,
  learnSpotifyDevices,
  notOtherTabs,
  onSpotifyDevices,
  openDevices,
  readSpotifyDevices,
  refToPlayOn,
  refreshSpotifyDevices,
  usableDevices,
  useSpotifyDevices,
  type ChosenDevice,
  type SpotifyDevicesState,
} from "./spotify-devices.js";
import { areSpotifyEffectsHeard, spotifyEffects, useSpotifyEffects } from "./spotify-effects.js";
import { activateTabPlayer, heardFrom, isTabWell } from "./spotify-tab.js";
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
  /**
   * The effect clips under the playhead and the technique being played, as
   * ids to light up and names to show. The same object until one of them
   * changes, so a selector on it does not re-render at every tick.
   */
  soundingNow: SoundingNow;
  toggle: () => void;
  play: () => void;
  pause: () => void;
  /** Back to where Play started from; once stopped, to the start of the set. */
  stop: () => void;
  /** Moves the playhead, or, while stopped, the cursor. */
  seek: (positionSeconds: number) => void;
  /** Plays the set from here, whatever it was doing. Stop comes back here. */
  playFrom: (positionSeconds: number) => void;
  /** The previous (-1) or next (1) track that has audio. */
  step: (direction: -1 | 1) => void;
  /**
   * Plays one mix on its own, with a few bars either side, and then puts the
   * set back where it was. The mix need not be in the set.
   */
  hearMix: (transitionId: string) => void;
  /** Whether a mix heard on its own starts over at its end. */
  setLooping: (looping: boolean) => void;
  /**
   * Puts the loop round a stretch of the set. Answers with why not when it
   * cannot be looped, and then the loop is as it was. A first loop is on, and
   * one that is moved stays on or off, unless `isOn` says.
   */
  setLoop: (region: LoopRegion, isOn?: boolean) => string | null;
  turnLoop: (isOn: boolean) => void;
  clearLoop: () => void;
  /** To a place in the mix being heard, on its own clock. `seek` is the set's. */
  seekInMix: (positionSeconds: number) => void;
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

/**
 * Whether the audio comes from the page's own origin, as it does behind the
 * dev proxy. A browser gives Web Audio silence for a file from anywhere else,
 * so a page pointed at an API elsewhere has to play files without it.
 */
function audioIsSameOrigin(): boolean {
  return new URL(trackAudioUrl(""), location.href).origin === location.origin;
}

const output = new AudioOutput({
  createContext: () =>
    typeof AudioContext !== "undefined" && audioIsSameOrigin() ? new AudioContext() : null,
  onLost: () => files.replaceDecks(),
});

/** What is asked how far into a song it is (`songNow`). */
const songClocks = new SongClocks(() => performance.now());

const decks: PlaybackEngine = new PlaybackEngine({
  createDeck: songClocks.watching(output.createDeck),
  urlFor: trackAudioUrl,
  onFailure: (trackId, failure) => {
    if (failure === "blocked") {
      controller.blocked();
      heldFor.add(BLOCKED);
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
  onMeasured: learnLength,
  onEnded: (positionSeconds) => controller.songEnded(positionSeconds),
});

const files: FilesPlayer = new FilesPlayer(
  decks,
  new LoopAudio(decodeFrom(trackAudioUrl)),
  () => output.stage,
);

/**
 * True when FlowGraph's API answered that nothing came of a command: it or
 * Spotify turned it down (4xx), or there is a limit on requests (503). In any
 * other failure somebody did not answer, and the command may have arrived all
 * the same.
 */
function isRefusal(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return (error.status >= 400 && error.status < 500) || error.status === 503;
}

/** A rejection the remote can show: its message is the sentence for the DJ. */
async function forSpotify<T>(work: Promise<T>, isPlay = false): Promise<T> {
  try {
    return await work;
  } catch (error) {
    const message = spotifyFailureMessage(error, isPlay);
    const cause = { cause: error };
    throw isRefusal(error) ? new SpotifyRefusal(message, cause) : new Error(message, cause);
  }
}

const INTERRUPTED: Readonly<Record<Exclude<SpotifyInterruption, "closed">, string>> = {
  paused: "Paused in Spotify.",
  replaced: "Spotify is playing something else, so the set is paused here.",
};
const IN_ANOTHER_TAB = "Spotify is playing in another FlowGraph tab, so the set is paused here.";
const CLOSED = "Spotify is no longer active on any device. Open it, then press Play.";
const CLOSED_HERE = "Spotify is not playing in this tab any more. Press Play to go on.";
const GIVEN_UP =
  "Spotify does not play in this tab any more. Choose another device, or reload the page to try " +
  "this tab again.";
/** By the last look, a song is in another tab that FlowGraph is open in. */
let isInAnotherTab = false;

const spotify = new SpotifyRemote({
  commands: {
    play: async (trackId, positionMs) => {
      failedStart = null;
      const startedBy = whatStarts(trackId);
      const go = dueOnSpotify()?.go ?? null;
      const isOn = startedBy === "set" ? whereItIs(go) : null;
      const deviceRef = isOn?.ref ?? refFor(startedBy);
      const { chosen, playedOn, activeRef } = useSpotifyDevices.getState();
      const isForDjToSay = chosen !== null || playedOn?.isMovedTo === true;
      const mayGoElsewhere = startedBy === "set" && deviceRef !== null && !isForDjToSay;
      const asked = {
        fromSeconds: controller.snapshot().positionSeconds,
        atMs: performance.now(),
        startedBy,
        deviceRef,
      };
      // The app's own start has the turn already.
      if (startedBy === "wait") songSent();
      else takeTurn();
      hasGoneBack = false;
      const start: SentStart = {
        go,
        positionMs,
        sentAt: elapsedMs(),
        before: [activeRef, isLateFor(lastStart, elapsedMs()) ? lastStart.ref : null],
        isOver: false,
        spotifyId: null,
        sentTo: deviceRef,
        ref: isOn?.ref ?? null,
        seenAt: isOn?.seenAt ?? elapsedMs(),
        takenAt: null,
        isHeard: isOn?.isHeard ?? false,
      };
      lastStart = start;
      const started = await songClocks
        .playing(
          trackId,
          forSpotify(
            isGivenUp({ ref: deviceRef })
              ? Promise.reject(notHereAnyMore())
              : playOnSpotify(trackId, positionMs, deviceRef, startedBy, mayGoElsewhere),
            true,
          ),
        )
        .catch((error: unknown) => {
          failedStart = { ...asked, error };
          if (error instanceof SpotifyRefusal) songRefused();
          throw error;
        });
      start.spotifyId = started.spotifyId;
      // The server has gone elsewhere with it, and not the DJ.
      if (started.device.ref != null && started.device.ref !== start.ref) start.ref = null;
      soundsOn(start, started.device, elapsedMs());
      if (start.ref !== null) start.takenAt = elapsedMs();
      return {
        spotifyId: started.spotifyId,
        url: started.url,
        deviceName: started.device.name,
      };
    },
    pause: () => {
      songClocks.stopping();
      if (lastStart !== null) lastStart.isOver = true;
      return forSpotify(pauseSpotify());
    },
    observe: async () => {
      const start = lastStart;
      const askedAt = elapsedMs();
      const seen = await songClocks.looking(() => forSpotify(lookAtPlayer()));
      // An answer from before the last start says nothing about where that went.
      const isOurs =
        start !== null &&
        start === lastStart &&
        start.spotifyId !== null &&
        start.spotifyId === seen.item?.spotifyId;
      if (start !== null && start === lastStart && isTooEarly(start, seen, askedAt)) {
        // Which is a look that says nothing. The next one may.
        throw new Error("Spotify has not said yet what is on in the tab");
      }
      const isThere = seen.device !== null && isAnotherTab(seen.device);
      // Right after a start Spotify may still name the device from before it.
      isInAnotherTab = isThere && !isLateFor(start, askedAt);
      if (isOurs && seen.device !== null && !isThere) {
        soundsOn(start, seen.device, askedAt);
        if (seen.isPlaying) {
          start.isHeard = true;
          heardFrom(seen.device.ref);
        }
      }
      return {
        deviceName: seen.device?.name ?? null,
        isPlaying: seen.isPlaying,
        progressSeconds: seen.progressMs === null ? null : seen.progressMs / 1000,
        item:
          seen.item === null
            ? null
            : {
                // The same song, played from there by a press there, is not this set's.
                spotifyId: isInAnotherTab ? `another-tab:${seen.item.spotifyId}` : seen.item.spotifyId,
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
  onFailure: (message, why) => {
    const start = failedStart;
    failedStart = null;
    // The remote says the words of the start that failed, and its own about
    // anything else, which is a pause.
    if (start?.error instanceof Error && start.error.message === message) {
      notStarted(message, start);
    } else {
      // Play names the device that is known, and their music can be on another.
      if (why === "theirs") refreshSpotifyDevices(true);
      hold(howToStop(message), why === "sounding");
    }
  },
  onInterrupted: (why) => {
    if (why === "closed") {
      const { playedOn } = useSpotifyDevices.getState();
      heardItHasGone(playedOn?.ref ?? null);
      learnSpotifyDevices({ devices: [], defaultRef: null }, false);
      // None that plays. There may be others.
      refreshSpotifyDevices(true);
      hold(isThisTab(playedOn) ? CLOSED_HERE : CLOSED);
    } else {
      controller.interrupted(
        why === "replaced" && isInAnotherTab ? IN_ANOTHER_TAB : INTERRUPTED[why],
      );
    }
  },
  onEnded: (untilSeconds) => controller.songEnded(untilSeconds),
  onBehind: (message) => useWorkspace.getState().announce(message),
  // Chosen since the last start was sent. A press goes there, wherever the song is.
  isToMove: () => {
    const { chosen } = useSpotifyDevices.getState();
    if (chosen === null || lastStart === null) return false;
    return chosen.ref !== (lastStart.ref ?? lastStart.sentTo);
  },
  onNowPlaying: (now) => {
    usePlayback.setState({ spotify: now });
    if (now !== null) recovery.started(now.deviceName);
  },
});

/**
 * The remote says to pause it in Spotify when music plays on that it could not stop,
 * or may not. In this tab there is nothing of Spotify to press. Loading the page again
 * takes its player away, and works without FlowGraph's server too.
 *
 * That is so where Spotify plays, which the last look has said. Before a song of ours
 * was heard for the first time it is where that was sent.
 */
function howToStop(message: string): string {
  if (lastStart === null) return message;
  const { isHeard, ref, sentTo } = lastStart;
  const playsOn = isHeard ? useSpotifyDevices.getState().activeRef : (ref ?? sentTo);
  if (!isThisTab({ ref: playsOn })) return message;
  return message.replace(/You can pause it there|Pause it there/, "Reload the page to stop it");
}

/** What the set is held for. */
const heldFor = new HeldMessages({
  transport: () => controller.snapshot(),
  setId: () => useWorkspace.getState().setId,
  takeDown: (message) => takeDown((held) => held.message === message),
});

function hold(message: string, isSounding = false): void {
  controller.hold(message);
  heldFor.add(message, isSounding);
}

/* ------------------------------------------------ who asked for it -- */

/** While something the DJ did is being done: whether a start that comes of it was pressed for. */
let isPressing: (() => boolean) | null = null;
/** For how long after a press a start is what was pressed. Spotify may be busy with another. */
const PRESS_MS = 10_000;
/** The song on Spotify that the last press plays, when that was still to be sent. */
let pressedFor: { readonly trackId: string | null; readonly atMs: number } | null = null;

/** The DJ has pressed since the last start was sent, and that is sent next. */
const isPressWaiting = () => pressedFor !== null && performance.now() - pressedFor.atMs < PRESS_MS;

/**
 * Does what the DJ pressed. When that has a song on Spotify start, now or once
 * Spotify has done what it was told before, the song is one that was asked for.
 *
 * Unless it turns out to have started nothing (`isPress`). Then it is as if
 * nothing had been pressed.
 */
function press<T>(action: () => T, isPress: () => boolean = () => true): T {
  activateTabPlayer();
  const outer = isPressing;
  const before = { start: lastStart, pressedFor };
  const isNew = controller.snapshot().status === "stopped";
  isPressing = isPress;
  let answer: T;
  try {
    answer = action();
  } finally {
    isPressing = outer;
  }
  if (!isPress()) return answer;
  pressedFor = null;
  const at = heldAt();
  if (at.status !== "playing") return answer;
  if (lastStart === before.start) pressedFor = { trackId: at.trackId, atMs: performance.now() };
  goWithShownDevice(isNew);
  return answer;
}

/**
 * A change to the loop. The DJ has pressed for the song at its start when the
 * playhead went back there because of it. Later it goes there by itself.
 */
function changeLoop<T>(change: () => T): T {
  const from = controller.snapshot().positionSeconds;
  return press(change, () => controller.snapshot().positionSeconds < from);
}

/** What this start comes from. Asked once for each. */
function whatStarts(trackId: string): SpotifyStartReason {
  if (recovery.deviceRef !== null) return "wait";
  const isPressed =
    isPressing?.() === true ||
    (pressedFor?.trackId === trackId && performance.now() - pressedFor.atMs < PRESS_MS);
  pressedFor = null;
  return isPressed ? "press" : "set";
}

/**
 * The device to name for it. For a press that is the one on screen. A set that
 * goes on by itself goes on where it was, or where the last press was shown to
 * send it, also when a list has left that out since. Null leaves it to the
 * server, which is careful with the second kind.
 */
function refFor(startedBy: SpotifyStartReason): string | null {
  if (startedBy === "wait") return recovery.deviceRef;
  const state = useSpotifyDevices.getState();
  return startedBy === "press" ? refToPlayOn(state) : (goingTo(state)?.ref ?? null);
}

/** The device the DJ chose, or else the one the set was on or was shown to go to, open or not. */
function goingTo({ chosen, playedOn }: SpotifyDevicesState): ChosenDevice | null {
  return chosen ?? playedOn;
}

/** A song that Spotify was told to play. */
interface SentStart {
  /** Which song it is, and which time it is that the set plays it (`goOf`). */
  readonly go: string | null;
  /** From where in the song. */
  readonly positionMs: number;
  /** When that was, on the clock of `elapsedMs`. */
  readonly sentAt: number;
  /** Where Spotify was last seen, and where a song was sent that it may not have named yet. */
  readonly before: readonly (string | null)[];
  /** Spotify was told to pause since, or another set is open. */
  isOver: boolean;
  /** Spotify's id for it. Null until there is an answer. */
  spotifyId: string | null;
  /** The device it was sent to. Null when that was left to the server. */
  readonly sentTo: string | null;
  /** The device it is on, by the last answer that said. */
  ref: string | null;
  /** When the last look was that found it there, or when it was sent there. */
  seenAt: number;
  /** When Spotify took it for a device that is known. Null when it did not say for which. */
  takenAt: number | null;
  /** Spotify has said since that it is playing. */
  isHeard: boolean;
}

/**
 * For how long after that the player may still name the device from before. The
 * looks are two and then five seconds apart, so the next one tells.
 */
const LATE_MS = 5_000;

let lastStart: SentStart | null = null;

/** An answer from then need not know of that start yet. */
function isLateFor(start: SentStart | null, askedAt: number): start is SentStart {
  return start !== null && start.takenAt !== null && askedAt - start.takenAt < LATE_MS;
}

/**
 * For how long after Spotify took a song for this tab the player may still say that
 * nothing is on. Spotify's app is open already when it is told to play. The player
 * in the tab may have to begin with this song. A guess: nothing is published, and
 * the looks at two and at seven seconds are within it.
 */
const TAB_STARTS_MS = 10_000;
/** Closer than this to where it was to start, a song has not begun. */
const NOT_BEGUN_MS = 1_000;

/**
 * This answer is from before the song has begun in the tab, and says nothing about
 * whether it will. That is so while the player in the tab says that all is well, and
 * the answer is that nothing is on, or what was on elsewhere before.
 */
function isTooEarly(start: SentStart, seen: SpotifyPlayerState, askedAt: number): boolean {
  const { ref, before, sentAt, takenAt, isHeard, isOver } = start;
  if (takenAt === null || isHeard || isOver || askedAt - takenAt >= TAB_STARTS_MS) return false;
  if (!isTabWell(ref, sentAt)) return false;
  const { device, item, isPlaying, progressMs } = seen;
  if (device === null) return true;
  if (device.ref !== ref) {
    return device.ref != null && before.includes(device.ref) && !isAnotherTab(device);
  }
  if (isPlaying) return false;
  const isOurs = item?.spotifyId === start.spotifyId;
  return !isOurs || Math.abs((progressMs ?? start.positionMs) - start.positionMs) < NOT_BEGUN_MS;
}

/** What the server says of a device that has gone, for this tab when it is given up. */
function notHereAnyMore(): SpotifyDeviceError {
  const { list } = useSpotifyDevices.getState();
  return new SpotifyDeviceError(GIVEN_UP, 409, "device-gone", list?.devices ?? null);
}

/** What Spotify is playing. Every look at that also says which device is the active one. */
async function lookAtPlayer(): Promise<SpotifyPlayerState> {
  const seen = await getSpotifyPlayer();
  if (seen.device?.ref != null) heardOfActive(seen.device.ref);
  return seen;
}

/** The clock has gone back since then: a loop has come round, or a mix has begun again. */
let hasGoneBack = false;
/** Where the clock was when the engines were last told. */
let clockAt = 0;
/** The set that it was in. */
let clockIn: PlaybackPlan["entries"] | null = null;
/** Less than this is a nudge by the DJ, and not the end of a loop. */
const GONE_BACK_SECONDS = 2;

function clockIsAt(plan: PlaybackPlan, positionSeconds: number): void {
  // An edit moves the clock with the music, and that is not going back in it.
  if (plan.entries === clockIn && positionSeconds < clockAt - GONE_BACK_SECONDS) hasGoneBack = true;
  clockAt = positionSeconds;
  clockIn = plan.entries;
}

/**
 * The start that has this very song on already, with its device, when no loop
 * has come round since: Spotify is only being put back in its place. The song
 * then stays where it is. A device chosen meanwhile is for what comes next.
 */
function whereItIs(go: string | null): SentStart | null {
  const isOn =
    go !== null &&
    lastStart?.go === go &&
    lastStart.spotifyId !== null &&
    lastStart.ref !== null &&
    !lastStart.isOver &&
    !hasGoneBack;
  return isOn ? lastStart : null;
}

/**
 * Spotify has said which device our song is on. When that is not the one it was
 * on, the DJ has moved it in Spotify, or Spotify has put it elsewhere than it
 * was told to. Either way the next song follows it, and does so at once: this
 * is in hand before the engine has the answer that it came with.
 *
 * Said when it is not the device on screen, and once: the screen names it then.
 * Not when the DJ has chosen another since: that is where they want it next.
 *
 * `askedAt` is when Spotify was asked. When it still names a device from before,
 * a moment after the song was sent to another, it is late, and nobody has moved
 * anything.
 */
function soundsOn(
  start: SentStart,
  { ref, name }: SpotifyPlayerDevice,
  askedAt: number,
): void {
  // Null when Spotify would not say. Then this is not known to be another one.
  if (ref == null) return;
  if (ref === start.ref) {
    start.seenAt = askedAt;
    heardOnDevice({ ref, name });
    return;
  }
  if (isLateFor(start, askedAt) && start.before.includes(ref)) return;
  const movedSince = start.ref === null ? null : start.seenAt;
  start.ref = ref;
  start.seenAt = askedAt;
  const shown = refToPlayOn(useSpotifyDevices.getState());
  heardOnDevice({ ref, name }, movedSince);
  const { chosen } = useSpotifyDevices.getState();
  // Newer than where it was heard, or pressed for already and sent there next.
  const isChoiceNewer =
    chosen !== null && chosen.ref !== ref && (movedSince !== null || isPressWaiting());
  if (ref === shown || isChoiceNewer) return;
  if (controller.snapshot().status === "playing") {
    useWorkspace.getState().announce(`Playing on ${name}.`);
  }
  refreshSpotifyDevices();
}

/* ------------------------------------- a Play that found no device -- */

/** A start that came to nothing. */
interface FailedStart {
  readonly error: unknown;
  /** Where in the set the transport was when it was asked for, and when that was. */
  readonly fromSeconds: number;
  readonly atMs: number;
  readonly startedBy: SpotifyStartReason;
  /** The device it named. */
  readonly deviceRef: string | null;
}

/** Kept from the moment a start fails until the remote has said so. */
let failedStart: FailedStart | null = null;

/** Where in the set Play last began, which is where Stop goes back to. */
let beganAt: number | null = null;

/** True while the app presses Play itself. What comes of it is said instead. */
let isQuiet = false;

/**
 * Holds the transport after a start that failed, and puts it back to where the
 * song was to start: nothing was heard of the time it took to find out.
 *
 * Only when that is where Play began. Moving a transport that is paused also
 * moves the place Stop goes back to, and a set that got as far as this song
 * has to keep its own. Not when the DJ has moved it meanwhile either, or when
 * the start may have arrived and some of the song been heard.
 *
 * Without a message the DJ is told by other means.
 */
function holdAtStart(message: string | null, { error, fromSeconds, atMs }: FailedStart): void {
  if (message === null) quietly(() => controller.pause());
  else controller.hold(message);
  const { status, audition, positionSeconds } = controller.snapshot();
  const isWhereItRanTo =
    Math.abs(positionSeconds - fromSeconds - (performance.now() - atMs) / 1000) < 0.5;
  if (
    error instanceof SpotifyRefusal &&
    status === "paused" &&
    audition === null &&
    fromSeconds === beganAt &&
    isWhereItRanTo
  ) {
    controller.seek(fromSeconds);
  }
}

function quietly(action: () => void): void {
  isQuiet = true;
  try {
    action();
  } finally {
    isQuiet = false;
  }
}

/** The song that Spotify has to play where the transport is. Null when it has none to. */
function dueOnSpotify(): { readonly go: string; readonly trackId: string } | null {
  const { plan, positionSeconds, audition } = controller.snapshot();
  const heard = audition ?? { plan, positionSeconds };
  const due = soundingAt(heard.plan, heard.positionSeconds).find(
    ({ entry }) => entry.medium === "spotify",
  );
  if (due === undefined) return null;
  return { go: goOf(heard.plan, due.entry), trackId: due.entry.trackId };
}

/** As much of the transport as says what it is at. */
function heldAt(): HeldAt {
  const { status, positionSeconds, audition } = controller.snapshot();
  return {
    status,
    setId: useWorkspace.getState().setId,
    transitionId: audition?.transitionId ?? null,
    positionSeconds: audition?.positionSeconds ?? positionSeconds,
    trackId: dueOnSpotify()?.trackId ?? null,
  };
}

/** Takes a message off the screen, whichever copy of it is up. */
function takeDown(isIt: (message: { id: number; message: string }) => boolean): void {
  const { messages, dismissMessage } = useWorkspace.getState();
  for (const held of messages) if (isIt(held)) dismissMessage(held.id);
}

/** What happens next, when there was nowhere for Spotify to play. */
const recovery: SpotifyRecovery = new SpotifyRecovery({
  now: elapsedMs,
  after: (ms, callback) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
  look: readSpotifyDevices,
  chosen: () => useSpotifyDevices.getState().chosen,
  goesTo,
  isGivenUp,
  player: lookAtPlayer,
  askForTurn,
  transport: heldAt,
  playAgain: (on) => {
    // The app's own start is not a press, and says nothing about what is on screen.
    const isPressed = recovery.deviceRef === null;
    if (isPressed && on !== null) goWithDevice(on);
    const play = () => (isPressed ? press(() => controller.play()) : controller.play());
    if (controller.snapshot().status === "paused") quietly(play);
    else play();
  },
  pause: () => controller.pause(),
  announce: (message) => useWorkspace.getState().announce(message),
  isUp: (message) => useWorkspace.getState().messages.some((held) => held.message === message),
  takeDown: (message) => takeDown((held) => held.message === message),
  onChange: (trouble) => useSpotifyDevices.setState({ trouble }),
});

/** The set's device, once a list has had it. One that no list ever had has not left it either. */
let listedRef: string | null = null;

/**
 * Gives up a device that nobody chose and that has left the list, once the set is
 * not playing. The next Play then goes where the list says, and the screen says
 * so first.
 */
function giveUpWhatHasLeft(): void {
  const { chosen, playedOn, list } = useSpotifyDevices.getState();
  // This tab says for itself whether it is there.
  if (playedOn === null || list === null || isThisTab(playedOn)) return;
  const { ref } = playedOn;
  if (isListed(list, ref)) listedRef = ref;
  else if (chosen === null && listedRef === ref && controller.snapshot().status !== "playing") {
    heardItHasGone(ref);
  }
}

/** Where a set was that began before this tab could play is no reason to go there again. */
function goBackToTab(): void {
  const { playedOn, tab } = useSpotifyDevices.getState();
  if (tab === null || playedOn === null || playedOn.ref === tab.ref) return;
  if (playedOn.isMovedTo !== true && controller.snapshot().status === "stopped") forgetPlayedOn();
}

onSpotifyDevices((list) => {
  const { playedOn } = useSpotifyDevices.getState();
  const active = usableDevices(list).find((device) => device.isActive);
  const { status } = controller.snapshot();
  const isElsewhere = active !== undefined && active.ref !== playedOn?.ref;
  // While the set plays it stays where it is, whatever else is used meanwhile.
  if (isElsewhere && status !== "playing") forgetPlayedOn();
  goBackToTab();
  giveUpWhatHasLeft();
  recovery.sawDevices({ ...list, devices: [...openDevices(useSpotifyDevices.getState())] });
});

/** The transport's last word, which a failure can make untrue. */
let lastSaid: number | null = null;

/** Spotify would not start a song, or could not be asked to. */
function notStarted(message: string, start: FailedStart): void {
  // "Playing Friday from the start." It is not.
  takeDown((held) => held.id === lastSaid);

  const cause = start.error instanceof Error ? start.error.cause : null;
  if (!(cause instanceof SpotifyDeviceError)) {
    recovery.failed(message, () => {
      holdAtStart(message, start);
      heldFor.add(message);
    });
    return;
  }
  const { devices, problem } = cause;
  if (problem === "in-use") {
    // Play was pressed while the app's own start was on its way, and a press may
    // replace what is on. The answer to that one is not the answer to this.
    const isPressedSince = pressedFor !== null && pressedFor.atMs > start.atMs;
    const isPlaying = controller.snapshot().status === "playing";
    const hold = () => holdAtStart(null, start);
    if (isPressedSince && isPlaying) {
      recovery.isPressedInstead(() => {
        hold();
        quietly(() => press(() => controller.play()));
      });
    } else {
      recovery.isInUse(hold, devices?.[0] ?? null);
    }
    return;
  }
  const state = useSpotifyDevices.getState();
  const said = whyNowhere(message, problem, start.startedBy, state.accountName);
  // First, for the message to say what is waited for once that is known.
  if (
    problem === "device-gone" ||
    problem === "no-device" ||
    // Listed and asleep, which an app wakes up from and a tab does not.
    (problem === "no-active-device" && isThisTab({ ref: start.deviceRef }))
  ) {
    heardItHasGone(start.deviceRef);
  }
  recovery.failed(
    said,
    () => holdAtStart(said, start),
    { devices: devices && notOtherTabs(devices), problem, triedRef: start.deviceRef },
    goingTo(state),
  );

  // Nothing to play on is all there is to know. With something there, only
  // the server can say which of it Play would use.
  const nowhere = devices !== null && usableDevices({ devices }).length === 0;
  if (nowhere) learnSpotifyDevices({ devices: [...devices], defaultRef: null }, false);
  else refreshSpotifyDevices();
}

/** The server's sentence, with what only the browser knows. */
function whyNowhere(
  message: string,
  problem: SpotifyDeviceProblem,
  startedBy: SpotifyStartReason,
  accountName: string | null,
): string {
  if (problem === "device-not-chosen") {
    // Nobody pressed anything, so that the set has stopped is news as well.
    return startedBy === "set" ? `The set is paused here. ${message}` : message;
  }
  return accountName === null ? message : `${message} FlowGraph is connected as ${accountName}.`;
}

/** "Try again", under the message of a Play that found no device. */
export function trySpotifyAgain(): void {
  recovery.tryAgain();
}

export function stopWaitingForSpotify(): void {
  recovery.cancel();
}

/** Yes to the device that is offered: it is the choice from now on, and the song starts there. */
export function playOnOfferedDevice(): void {
  const offer = useSpotifyDevices.getState().trouble?.offer;
  if (offer == null) return;
  chooseOfferedDevice(offer);
  recovery.tryAgain();
}

/** True when Spotify has to play some of this. */
export function hasSpotifySongs(plan: PlaybackPlan): boolean {
  return plan.entries.some((entry) => entry.medium === "spotify");
}

const ticker = new Ticker();

const controller: TransportController = new TransportController({
  engine: {
    sync: (plan, positionSeconds, playing, nowSeconds, jumped, by) => {
      // First: a deck is made on the context, and the context can only be
      // made while the press of Play is still being handled. A set that only
      // Spotify plays makes no sound here, and has no use for one.
      if (playing && plan.entries.some((entry) => entry.medium === "file")) output.run();
      else output.rest();
      clockIsAt(plan, positionSeconds);
      // Spotify before the files: a file that is due while Spotify may still
      // be sounding is loaded and held, and the clock waits with it.
      spotify.sync(plan, positionSeconds, playing, nowSeconds, by);
      files.sync(plan, positionSeconds, playing && !spotify.blocking, nowSeconds, jumped);
      spotifyEffects.sync(plan, positionSeconds, playing);
    },
    get waiting() {
      return spotify.blocking;
    },
    get isTooSoon() {
      return spotify.isTooSoon;
    },
    get heardAt() {
      return files.heardAt;
    },
    reset: (by) => {
      files.reset();
      spotify.reset(by);
      spotifyEffects.reset();
      output.rest(RELEASE_MS * 2);
    },
  },
  now: () => performance.now(),
  startTicking: (tick) => ticker.start(tick, TICK_MS),
  announce: (message) => {
    if (isQuiet) return;
    useWorkspace.getState().announce(message);
    lastSaid = useWorkspace.getState().messages.at(-1)?.id ?? null;
  },
  announceFailure: (message) => useWorkspace.getState().announceFailure(message),
  onChange: (snapshot) => {
    if (snapshot.status === "playing" && usePlayback.getState().status === "stopped") {
      beganAt = snapshot.positionSeconds;
    }
    usePlayback.setState((state) => ({
      ...snapshot,
      soundingNow: unlessSame(state.soundingNow, whatSounds(snapshot)),
    }));
    if (snapshot.loop?.isOn !== true) files.forgetLoop();
    heldFor.transportChanged();
    if (snapshot.status === "playing") sayWhatCannotBeHeard(snapshot);
    goBackToTab();
    giveUpWhatHasLeft();
    recovery.transportChanged();
  },
});

function whatSounds(snapshot: TransportSnapshot): SoundingNow {
  if (snapshot.status === "stopped") return NOTHING_SOUNDING;
  const { plan, positionSeconds } = snapshot.audition ?? snapshot;
  return soundingNow(plan, positionSeconds, output.processes);
}

function unlessSame(before: SoundingNow, after: SoundingNow): SoundingNow {
  const same = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((value, index) => value === b[index]);
  return before.transitionId === after.transitionId &&
    same(before.effectIds, after.effectIds) &&
    same(before.names, after.names)
    ? before
    : after;
}

/** Said once, and only over a set that has something to miss. */
let saidEffectsUnheard = false;

function sayWhatCannotBeHeard(snapshot: TransportSnapshot): void {
  const { plan } = snapshot.audition ?? snapshot;
  if (saidEffectsUnheard || output.processes || !needsProcessing(plan)) return;
  saidEffectsUnheard = true;
  useWorkspace
    .getState()
    .announce(
      "This browser cannot play filters, echoes, reverbs or EQ, so the set plays without them.",
    );
}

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

/** The effect clips of the open set. Not in the workspace store: they are reported here. */
let setEffects: readonly PlaybackEffect[] = [];

/**
 * Gives Play the effects laid over the open set, all of them each time.
 *
 * Can be called while playing, at every step of a drag: the change is heard
 * straight away and the place is kept. An effect whose `setItemId` is not in
 * the set is ignored, and so is one on a song that Spotify plays while effects are
 * not heard on those.
 */
export function setSetEffects(effects: readonly PlaybackEffect[]): void {
  if (effects === setEffects) return;
  setEffects = effects;
  refreshPlan();
}

/** `isEdit` is false when only what is known about the songs has changed. */
function refreshPlan(isEdit = true): void {
  const { set, tracks, transitions } = useWorkspace.getState();
  const plan = buildPlan(
    set,
    tracks,
    transitions,
    unplayable,
    spotifyAccess,
    setEffects,
    areSpotifyEffectsHeard(),
  );
  const audition = controller.snapshot().audition === null ? null : auditionAgain(plan);
  if (isEdit) controller.setPlan(plan, set.name, audition);
  else controller.correctPlan(plan, set.name, audition);
}

/** Turned on or off, or Spotify plays somewhere else from now on. */
function hearSpotifyEffects(): void {
  const isInPlan = controller.snapshot().plan.hasSpotifyEffects === true;
  if (isInPlan !== areSpotifyEffectsHeard()) refreshPlan(false);
}
useSpotifyEffects.subscribe(hearSpotifyEffects);
useSpotifyDevices.subscribe(hearSpotifyEffects);

/* ----------------------------------------------- one mix on its own -- */

/** How a transition would be heard, beside this plan of the open set. */
function planAudition(transition: WorkspaceTransition, plan: PlaybackPlan): Audition | null {
  const { set, tracks, transitions } = useWorkspace.getState();
  return auditionOf(transition, {
    set,
    tracks,
    transitions,
    unplayable,
    spotify: spotifyAccess,
    plan,
  });
}

/** The transition being heard, as it was last seen. */
let hearing: WorkspaceTransition | null = null;

/**
 * The mix being heard, worked out again after an edit.
 *
 * By id first. A transition drawn a moment ago changes id when the server
 * answers, and one put back by undo comes back under a new one.
 */
function auditionAgain(plan: PlaybackPlan): Audition | null {
  const was = hearing;
  if (was === null) return null;
  const { transitions } = useWorkspace.getState();
  const found =
    transitions.find((tx) => tx.id === was.id) ??
    transitions.find(
      (tx) =>
        tx.sourceTrackId === was.sourceTrackId &&
        tx.targetTrackId === was.targetTrackId &&
        tx.technique === was.technique,
    );
  if (found === undefined) return null;
  hearing = found;
  return planAudition(found, plan);
}

export const usePlayback = create<PlaybackState>(() => ({
  ...controller.snapshot(),
  spotify: null,
  soundingNow: NOTHING_SOUNDING,
  toggle: () => {
    if (controller.snapshot().status === "stopped") usePlayback.getState().play();
    else press(() => controller.toggle());
  },
  play: () => {
    tryFilesAgain();
    press(() => controller.play());
  },
  pause: () => controller.pause(),
  stop: () => controller.stop(),
  seek: (positionSeconds) => press(() => controller.seek(positionSeconds)),
  playFrom: (positionSeconds) => {
    tryFilesAgain();
    press(() => controller.playFrom(positionSeconds));
    // Also when it was playing or paused already.
    beganAt = controller.snapshot().positionSeconds;
  },
  step: (direction) => press(() => controller.step(direction)),
  hearMix: (transitionId) => {
    tryFilesAgain();
    const { transitions } = useWorkspace.getState();
    const transition = transitions.find((tx) => tx.id === transitionId);
    if (transition === undefined) return;
    const audition = planAudition(transition, controller.snapshot().plan);
    if (audition === null) return;
    // One that cannot be heard is refused, and another may still be playing.
    if (audition.blocker === null) hearing = transition;
    press(() => controller.hear(audition));
  },
  setLooping: (looping) => controller.setLooping(looping),
  seekInMix: (positionSeconds) => press(() => controller.seekInMix(positionSeconds)),
  setLoop: (region, isOn) => changeLoop(() => controller.setLoop(region, isOn)),
  turnLoop: (isOn) => changeLoop(() => controller.turnLoop(isOn)),
  clearLoop: () => controller.clearLoop(),
}));

/** From a stop, a file that would not play before may have come back since. */
function tryFilesAgain(): void {
  if (controller.snapshot().status !== "stopped" || unplayable.size === 0) return;
  unplayable.clear();
  refreshPlan();
}

/** Turns the loop on or off, and says so. There may be none, or one that cannot be looped now. */
export function toggleLoop(): void {
  const { announce, announceFailure } = useWorkspace.getState();
  const { loop, turnLoop } = usePlayback.getState();
  if (loop === null) {
    announce(NO_LOOP);
    return;
  }
  turnLoop(!loop.isOn);
  if (loop.isOn) announce("Loop off.");
  else if (loop.refusal !== null) announceFailure(loop.refusal);
  else announce(`Loop on, ${loopTimes(loop)}.`);
}

/**
 * How far into a song this very moment is, by whatever is playing it and not by
 * the transport's clock. Null while it is not being heard, and for a song on
 * Spotify also while the last answer about it is too old to go by.
 */
export function songNow(trackId: string): number | null {
  const { status, plan } = usePlayback.getState();
  if (status !== "playing") return null;
  const { heardAt } = files;
  if (heardAt !== null) {
    // A loop is played from memory, and the decks are not what is heard.
    const heard = soundingAt(plan, heardAt).find(
      ({ entry }) => entry.trackId === trackId && entry.medium === "file",
    );
    if (heard !== undefined) return heard.offsetSeconds;
  }
  return songClocks.inFile(trackAudioUrl(trackId)) ?? songClocks.onSpotifyNow(trackId);
}

/** Hears a mix on its own, or stops it when it is the one being heard. */
export function toggleAudition(transitionId: string): void {
  const { audition, hearMix, stop } = usePlayback.getState();
  if (audition?.transitionId === transitionId) stop();
  else hearMix(transitionId);
}

/**
 * Plays the set on through a mix, from a few bars before it: where "Hear this
 * mix" starts. One the set does not play is heard on its own.
 */
export function playFromMix(transitionId: string): void {
  const { hearMix, playFrom, plan } = usePlayback.getState();
  const transition = useWorkspace.getState().transitions.find((tx) => tx.id === transitionId);
  const audition = transition === undefined ? null : planAudition(transition, plan);
  if (audition?.inSet === true) playFrom(audition.startSeconds);
  else hearMix(transitionId);
}

/** True while this is the mix being heard on its own, playing or paused. */
export function useIsAuditioning(transitionId: string | null): boolean {
  return usePlayback(
    (state) => transitionId !== null && state.audition?.transitionId === transitionId,
  );
}

/**
 * How a transition would be heard on its own: `blocker` is why it cannot be,
 * and `note` is what to say before it is pressed. Null when there is no such
 * transition, or one of its songs has left the library.
 */
export function useAuditionOf(transitionId: string | null): Audition | null {
  const transition = useWorkspace((state) =>
    transitionId === null
      ? null
      : (state.transitions.find((tx) => tx.id === transitionId) ?? null),
  );
  // Rebuilt whenever anything a mix is planned from changes: the tracks, what
  // can be played, the Spotify connection. So this is as fresh as Play is.
  const plan = usePlayback((state) => state.plan);
  return useMemo(
    () => (transition === null ? null : planAudition(transition, plan)),
    [transition, plan],
  );
}

refreshPlan();

/** Where the cursor was left in each set opened since the page was loaded, by set. */
const cursors = new Map<string, number>();
/** The same for its loop. */
const loops = new Map<string, LoopNow | null>();

/** The workspace as the transport last had it. */
let followed = useWorkspace.getState();

/*
 * What changed is read from the store and not from what the subscriber is
 * given. Another subscriber may change the store while it is being told of a
 * change, as `learned-lengths.ts` does, and that second change arrives here
 * first. Taken by itself, it would be the songs of a set that is only then
 * being opened, put to a transport that is still playing the one before.
 */
useWorkspace.subscribe(() => {
  const state = useWorkspace.getState();
  const previous = followed;
  followed = state;
  if (state.setId !== previous.setId || state.source !== previous.source) {
    // Another set is a different thing to play, not this one edited.
    controller.abandon();
    // The same song in that one goes where that one goes.
    if (lastStart !== null) lastStart.isOver = true;
    if (previous.setId !== null) {
      const { cursorSeconds, loop } = controller.snapshot();
      cursors.set(previous.setId, cursorSeconds);
      loops.set(previous.setId, loop);
    }
    if (state.setId === null) controller.open(0);
    else controller.open(cursors.get(state.setId) ?? 0, loops.get(state.setId) ?? null);
    unplayable.clear();
  }
  const isEdited =
    state.set !== previous.set ||
    state.transitions !== previous.transitions ||
    state.setId !== previous.setId;
  if (isEdited || state.tracks !== previous.tracks) refreshPlan(isEdited);
  if (state.messages !== previous.messages) recovery.messagesChanged();
});

/*
 * Closing the tab stops a file by taking its audio element away, and Spotify when
 * it plays in the tab. Spotify's app is another program and would play on, so it
 * is told. `keepalive` is what lets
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

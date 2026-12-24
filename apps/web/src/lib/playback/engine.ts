/**
 * The audio side of Play: two decks, kept in step with the plan.
 *
 * The transport's clock is the wall clock (`controller.ts`). This module is
 * told where that clock is and makes the decks agree with it: which file each
 * holds, where in it, how loud, playing or not. It never decides *what*
 * should be sounding — `plan.ts` does — so it can be tested with decks that
 * are plain objects.
 *
 * Two decks, as on the desk: a mix is the only time two tracks sound at once,
 * and the layout clamps every overlap to half the shorter track, so a third
 * can never be needed. When only one is sounding the other cues up the next
 * track a few seconds early, which is what makes a handover start on time
 * instead of after a fetch.
 *
 * Only tracks played from a file are this module's. One that Spotify plays is
 * `spotify-remote.ts`'s, and is passed over here as if it were not in the set.
 *
 * Effects are carried out the same way: `soundAt` says where every control
 * stands, and a deck that has controls is told. One that has none (a browser
 * without Web Audio) plays the song without them.
 */

import type { EffectSettings } from "./effects.js";
import {
  MOVE_ON_SECONDS,
  goOf,
  heardSeconds,
  isAudible,
  nextThrough,
  runOf,
  soundAt,
  soundingAt,
  type PlaybackEntry,
  type PlaybackPlan,
  type TrackSound,
} from "./plan.js";

/** One audio file at a time. `createAudioDeck` is the real one. */
export interface Deck {
  /** Point the deck at a file. A no-op when it already holds that file. */
  load(url: string): void;
  /** Stop and let go of the file. */
  clear(): void;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  /**
   * The fader. `atOnce` when the deck has just been moved to a new place:
   * otherwise a deck may ease into the new level, so that a step every tick
   * is heard as a slope.
   */
  setVolume(volume: number, atOnce?: boolean): void;
  /** Playback speed. Left out by a deck that cannot change it. */
  setRate?(rate: number): void;
  /** Sets the effects. Left out by a deck that has none. */
  setEffects?(settings: EffectSettings, atOnce: boolean): void;
  /** Seconds into the file. */
  readonly position: number;
  readonly paused: boolean;
  /** True once there is audio buffered at the position and no seek in flight. */
  readonly ready: boolean;
  /** True when the file has played to its end. */
  readonly ended: boolean;
  /** The file's own length, once its header has been read. */
  readonly lengthSeconds?: number | null;
}

/**
 * Why a deck could not play its file.
 *
 *  - `source`  — the file did not load or decode: gone, or not a format this
 *                browser plays.
 *  - `stalled` — nothing arrived in `STALL_SECONDS`.
 *  - `blocked` — the browser refused to start audio (its autoplay rule).
 */
export type DeckFailure = "source" | "stalled" | "blocked";

export type DeckFactory = (onFailure: (failure: "source" | "blocked") => void) => Deck;

/** How far a deck may wander from the clock before it is pulled back. */
export const DRIFT_TOLERANCE_SECONDS = 0.35;
/** The least time between two corrections of one deck, so a slow seek cannot loop. */
export const CORRECTION_INTERVAL_SECONDS = 1;
/** How early the idle deck loads the next track. */
export const CUE_AHEAD_SECONDS = 8;
/** How long a sounding deck may have no audio before the track is given up on. */
export const STALL_SECONDS = 8;

/** How near the clock a deck has to be to take over from something else that is on it. */
export const IN_STEP_SECONDS = 0.012;
/** How much faster a rehearsing deck plays for each second that it is behind. */
const CATCH_UP_RATE = 4;

interface Slot {
  readonly deck: Deck;
  /** What the deck holds: one go of a song (`goOf`), or null when free. */
  key: string | null;
  trackId: string | null;
  /** Clock time, in seconds, of the last drift correction. */
  correctedAt: number;
  /** Clock time the deck was first asked to sound without being ready. */
  waitingSince: number | null;
  /** The deck has been started on this song, not only loaded for later. */
  started: boolean;
  /** The file's length as it was last reported. */
  lengthSeconds: number | null;
  /** Clock time it was last said that the file ran out before the plan's end for it. */
  ranOutAt: number;
}

export interface EngineOptions {
  readonly createDeck: DeckFactory;
  readonly urlFor: (trackId: string) => string;
  /** A track could not be played. Called once per failure, never during `sync`. */
  readonly onFailure: (trackId: string, failure: DeckFailure) => void;
  /**
   * How long a file really is, as soon as it has been opened, and again if
   * the browser finds out better. Never called during `sync`.
   */
  readonly onMeasured: (trackId: string, seconds: number) => void;
  /**
   * A file ran out before the plan's end for it and left nothing sounding:
   * move the transport to here. Never called during `sync`.
   */
  readonly onEnded: (positionSeconds: number) => void;
  /** Runs a callback after the current `sync` has finished. */
  readonly defer?: (callback: () => void) => void;
}

export class PlaybackEngine {
  private slots: Slot[] | null = null;
  private readonly defer: (callback: () => void) => void;

  constructor(private readonly options: EngineOptions) {
    this.defer = options.defer ?? ((callback) => queueMicrotask(callback));
  }

  /**
   * Decks are made on first use, not at construction: an audio element should
   * not exist for a workspace whose Play button is never pressed.
   */
  private decks(): Slot[] {
    if (this.slots === null) {
      this.slots = [0, 1].map(() => {
        // The deck reports failures to the slot that holds it, and the slot
        // holds the deck: the callback only runs later, once both exist.
        const deck = this.options.createDeck((failure) => {
          const trackId = slot.trackId;
          if (trackId !== null) this.fail(slot, trackId, failure);
        });
        const slot: Slot = {
          deck,
          key: null,
          trackId: null,
          correctedAt: Number.NEGATIVE_INFINITY,
          waitingSince: null,
          started: false,
          lengthSeconds: null,
          ranOutAt: Number.NEGATIVE_INFINITY,
        };
        return slot;
      });
    }
    return this.slots;
  }

  private release(slot: Slot): void {
    slot.deck.clear();
    slot.key = null;
    slot.trackId = null;
    slot.waitingSince = null;
    slot.correctedAt = Number.NEGATIVE_INFINITY;
    slot.started = false;
    slot.lengthSeconds = null;
    slot.ranOutAt = Number.NEGATIVE_INFINITY;
  }

  /** Passes on the file's length when it is news. */
  private measure(slot: Slot, trackId: string): boolean {
    const seconds = slot.deck.lengthSeconds ?? null;
    if (seconds === null || seconds === slot.lengthSeconds) return false;
    slot.lengthSeconds = seconds;
    this.defer(() => this.options.onMeasured(trackId, seconds));
    return true;
  }

  /**
   * The file is over and the plan is not done with it. In a mix the other song
   * carries on and there is nothing to do. Otherwise only silence is left of
   * this one, so the next is brought in from where it starts, which is the
   * start of the mix and not the end of it.
   */
  private runOut(
    slot: Slot,
    entry: PlaybackEntry,
    plan: PlaybackPlan,
    positionSeconds: number,
    nowSeconds: number,
  ): void {
    if (nowSeconds - slot.ranOutAt < MOVE_ON_SECONDS) return;
    if (soundingAt(plan, positionSeconds).some((other) => other.entry !== entry)) return;
    // The rest of it, where it was split, has run out as well.
    const last = runOf(plan, entry).at(-1)!;
    const next = plan.entries.find((other) => other.index > last.index);
    const until =
      next !== undefined && isAudible(next)
        ? Math.min(last.soundUntilSeconds, next.soundFromSeconds)
        : last.soundUntilSeconds;
    // A deck may be this far ahead of the clock, which is about to get there.
    if (until - positionSeconds <= DRIFT_TOLERANCE_SECONDS) return;
    slot.ranOutAt = nowSeconds;
    this.defer(() => this.options.onEnded(until));
  }

  private fail(slot: Slot, trackId: string, failure: DeckFailure): void {
    // A blocked start is the browser's answer to the gesture, not a fault in
    // the file: the deck keeps it so the next press can try again.
    if (failure !== "blocked") this.release(slot);
    this.defer(() => this.options.onFailure(trackId, failure));
  }

  /**
   * Brings the decks into line with the clock.
   *
   * `nowSeconds` is the same clock the transport runs on; it only times drift
   * corrections and stalls. `jumped` says the position was moved on purpose
   * (a seek, a skip), so a deck that is out of place is put right at once
   * rather than at the next correction.
   *
   * `rehearsing` is for decks that cannot be heard yet and are about to be, in
   * place of something else that is: they are brought into step with the clock
   * by playing a little faster or slower, which would be heard otherwise.
   */
  sync(
    plan: PlaybackPlan,
    positionSeconds: number,
    playing: boolean,
    nowSeconds: number,
    jumped = false,
    rehearsing = false,
  ): void {
    const slots = this.decks();
    const sounding = soundingAt(plan, positionSeconds)
      .filter(({ entry }) => entry.medium === "file")
      .slice(-slots.length);

    const wanted = new Map<string, { entry: PlaybackEntry; sound: TrackSound; cue: boolean }>();
    for (const { entry } of sounding) {
      wanted.set(goOf(plan, entry), { entry, sound: soundAt(entry, positionSeconds), cue: false });
    }
    if (playing && wanted.size < slots.length) {
      const upcoming = nextUp(plan, positionSeconds);
      const key = upcoming && goOf(plan, upcoming.entry);
      if (key !== null && !wanted.has(key)) {
        // Cued where it will come in, which after a cut is not its first second.
        const { entry, fromSeconds } = upcoming!;
        wanted.set(key, { entry, sound: { ...soundAt(entry, fromSeconds), level: 0 }, cue: true });
      }
    }

    for (const slot of slots) {
      const { key } = slot;
      if (key === null) continue;
      const over = slot.started && wanted.get(key)?.cue === true;
      if (wanted.has(key) && !over) continue;
      this.release(slot);
      // A song that is over and comes in again, as in a mix played round and
      // round. Loaded for that at the next step, not now: a deck let go of
      // fades out, and one loaded at once would stop dead.
      if (over) wanted.delete(key);
    }

    for (const [key, want] of wanted) {
      let slot = slots.find((candidate) => candidate.key === key);
      const fresh = slot === undefined;
      if (!slot) {
        slot = slots.find((candidate) => candidate.key === null);
        if (!slot) continue;
        slot.key = key;
        slot.trackId = want.entry.trackId;
        slot.deck.load(this.options.urlFor(want.entry.trackId));
        slot.deck.seek(want.sound.offsetSeconds);
      }
      const { deck } = slot;
      const offset = want.sound.offsetSeconds;
      const isNews = this.measure(slot, want.entry.trackId);
      setSound(deck, want.sound, fresh);
      const move = () => {
        deck.seek(offset);
        // A new place in the song is new settings, not a glide from the old.
        setSound(deck, want.sound, true);
      };

      if (want.cue || !playing) {
        if (!deck.paused) deck.pause();
        // A paused deck follows the transport, so a seek while paused is
        // where Play resumes from. One loaded for the next song only follows
        // a jump, which is what an edit to where that song comes in is.
        if (
          !fresh &&
          (jumped || !want.cue) &&
          Math.abs(deck.position - offset) > DRIFT_TOLERANCE_SECONDS
        ) {
          move();
        }
        slot.waitingSince = null;
        continue;
      }

      const adrift = Math.abs(deck.position - offset) > DRIFT_TOLERANCE_SECONDS;
      if (rehearsing && deck.ready && !deck.paused && !adrift) {
        const catchUp = (offset - deck.position) * CATCH_UP_RATE;
        deck.setRate?.(want.sound.rate * (1 + Math.min(0.5, Math.max(-0.5, catchUp))));
      }
      if (deck.ended && offset >= deck.position - DRIFT_TOLERANCE_SECONDS) {
        // The file ran out before the library's length for it did. There is
        // nothing more to play, and `play()` on an ended element would start
        // it again from the top.
        slot.waitingSince = null;
        // With its length only now known, this plan was made without it, and
        // the one that takes its place may well end the song here.
        if (!isNews) this.runOut(slot, want.entry, plan, positionSeconds, nowSeconds);
        continue;
      }

      if (deck.paused) {
        if (!fresh && adrift) move();
        slot.correctedAt = nowSeconds;
        slot.started = true;
        deck.play();
      } else if (
        adrift &&
        (jumped ||
          (deck.ready && nowSeconds - slot.correctedAt >= CORRECTION_INTERVAL_SECONDS))
      ) {
        move();
        slot.correctedAt = nowSeconds;
      }

      if (deck.ready) {
        slot.waitingSince = null;
      } else if (slot.waitingSince === null) {
        slot.waitingSince = nowSeconds;
      } else if (nowSeconds - slot.waitingSince >= STALL_SECONDS) {
        this.fail(slot, want.entry.trackId, "stalled");
      }
    }
  }

  /**
   * How far ahead of the clock what is heard from a deck is, by the song that
   * came in last. Null while that cannot be told: none is, or its deck is not
   * going yet.
   */
  leadOf(plan: PlaybackPlan, positionSeconds: number): number | null {
    const leads = this.leads(plan, positionSeconds);
    return leads[leads.length - 1] ?? null;
  }

  /** Whether every deck that should be heard is going, and is where the clock is. */
  isInStep(plan: PlaybackPlan, positionSeconds: number): boolean {
    return this.leads(plan, positionSeconds).every(
      (lead) => lead !== null && Math.abs(lead) < IN_STEP_SECONDS,
    );
  }

  private leads(plan: PlaybackPlan, positionSeconds: number): (number | null)[] {
    return soundingAt(plan, positionSeconds)
      .filter(({ entry }) => entry.medium === "file")
      .map(({ entry }) => {
        const key = goOf(plan, entry);
        const deck = this.slots?.find((slot) => slot.key === key && slot.started)?.deck;
        return deck === undefined || !deck.ready || deck.paused
          ? null
          : deck.position - soundAt(entry, positionSeconds).offsetSeconds;
      });
  }

  /** Stops every deck and lets go of its file. */
  reset(): void {
    if (this.slots === null) return;
    for (const slot of this.slots) this.release(slot);
  }

  /**
   * As `reset`, and has new decks made at the next `sync`: for when the kind
   * of deck that can be made has changed.
   */
  replaceDecks(): void {
    this.reset();
    this.slots = null;
  }
}

/**
 * The next song to come in from a file and where in the plan it does, once
 * that is near enough to load it. Near as it will be heard: a song with no
 * audio on the way there is jumped over and takes no time. At the end of
 * something played round and round, that is the song it starts over with.
 */
function nextUp(
  plan: PlaybackPlan,
  positionSeconds: number,
): { entry: PlaybackEntry; fromSeconds: number } | null {
  const next = nextThrough(plan, positionSeconds, "file");
  if (next !== null) {
    return heardSeconds(plan, positionSeconds, next.soundFromSeconds) <= CUE_AHEAD_SECONDS
      ? { entry: next, fromSeconds: next.soundFromSeconds }
      : null;
  }
  const { repeatFromSeconds, totalSeconds } = plan;
  if (
    repeatFromSeconds === undefined ||
    heardSeconds(plan, positionSeconds, totalSeconds) > CUE_AHEAD_SECONDS
  ) {
    return null;
  }
  const first = soundingAt(plan, repeatFromSeconds).find(({ entry }) => entry.medium === "file");
  return first ? { entry: first.entry, fromSeconds: repeatFromSeconds } : null;
}

function setSound(deck: Deck, { level, rate, effects }: TrackSound, atOnce: boolean): void {
  if (deck.setEffects) {
    deck.setVolume(level, atOnce);
    deck.setEffects(effects, atOnce);
  } else {
    // The song's own level is the one control a plain deck has, and it cannot
    // go above the file's. It is also what ends a song at an echo out.
    deck.setVolume(level * Math.min(1, effects.gain), atOnce);
  }
  deck.setRate?.(rate);
}

/** `HTMLMediaElement.HAVE_FUTURE_DATA`: enough is buffered to keep playing. */
const HAVE_FUTURE_DATA = 3;

/** A deck over an `<audio>` element of its own. */
export function createAudioDeck(onFailure: (failure: "source" | "blocked") => void): Deck {
  return deckOver(new Audio(), onFailure);
}

/** A deck over this `<audio>` element. Has no effects: see `audio-graph.ts`. */
export function deckOver(
  audio: HTMLAudioElement,
  onFailure: (failure: "source" | "blocked") => void,
): Deck & Required<Pick<Deck, "setRate">> {
  audio.preload = "auto";
  let url: string | null = null;

  audio.addEventListener("error", () => {
    // Clearing the source raises an error of its own; only a held file counts.
    if (url !== null) onFailure("source");
  });

  return {
    load(next) {
      if (url === next) return;
      url = next;
      audio.src = next;
      audio.load();
    },
    clear() {
      if (url === null) return;
      url = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    },
    play() {
      const held = url;
      audio.play().catch((error: unknown) => {
        if (url !== held) return;
        const name = error instanceof DOMException ? error.name : "";
        // AbortError is a pause or a new file arriving first: not a failure.
        if (name === "NotAllowedError") onFailure("blocked");
        // NotSupportedError also raises `error`, which reports it.
      });
    },
    pause() {
      audio.pause();
    },
    seek(seconds) {
      try {
        audio.currentTime = Math.max(0, seconds);
      } catch {
        // Before any metadata some engines refuse; the next sync corrects it.
      }
    },
    setVolume(volume) {
      audio.volume = Math.min(1, Math.max(0, volume));
    },
    setRate(rate) {
      if (audio.playbackRate === rate) return;
      // Slowing a record lowers its pitch. A browser corrects for that unless
      // it is told not to.
      audio.preservesPitch = false;
      audio.playbackRate = rate;
    },
    get position() {
      return audio.currentTime;
    },
    get paused() {
      return audio.paused;
    },
    get ready() {
      return audio.readyState >= HAVE_FUTURE_DATA && !audio.seeking;
    },
    get ended() {
      return audio.ended;
    },
    get lengthSeconds() {
      // Not a number before the header is in, and endless for a live stream.
      return Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null;
    },
  };
}

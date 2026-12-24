/**
 * A loop of files, played from memory on the audio clock.
 *
 * Every pass is laid out ahead of time as "this song, from here in it, at this
 * moment", and the moments are the audio clock's. A timer only has to have said
 * so before the moment comes. Each pass begins exactly one loop after the one
 * before it, so however long it goes round, it is as far along as the first
 * pass was: nothing adds up.
 *
 * Each song of each pass has nodes of its own (`Voice`), which are what an
 * `<audio>` deck has (`audio-graph.ts`) behind a gate. At the jump one pass's
 * gates close as the next one's open, over three thousandths of a second. The
 * new pass starts with its effects as they stand at the loop's start, and
 * whatever was still ringing goes with the old one.
 */

import { EffectChain } from "./audio-graph.js";
import type { Clip, Stretch } from "./loop-audio.js";
import type { LoopRegion } from "./loop.js";
import {
  goOf,
  runOf,
  songSecondsAt,
  soundAt,
  soundingAt,
  type PlaybackEntry,
  type PlaybackPlan,
} from "./plan.js";

/** How long a gate takes to open or close: long enough not to click. */
export const EDGE_SECONDS = 0.003;
/** How far ahead a song is laid out. Longer than a page is ever too busy to look. */
export const AHEAD_SECONDS = 1.5;
/** What is changed at once is changed this much later, or its first moment is already over. */
const SOON_SECONDS = 0.01;
/** Two moments closer than this are the same one. */
const SAME = 0.001;
/** How long after its gate has closed a voice is taken apart. */
const SPENT_SECONDS = 0.05;

/** One go of a song in the loop, on the plan's clock. */
interface Part {
  readonly key: string;
  readonly trackId: string;
  readonly entries: readonly PlaybackEntry[];
  readonly fromSeconds: number;
  readonly untilSeconds: number;
}

const last = <T>(items: readonly T[]): T => items[items.length - 1]!;

/** What of each song is heard between two places. A song that was split is one go. */
function partsIn(plan: PlaybackPlan, from: number, until: number): Part[] {
  const parts = new Map<string, Part>();
  for (const entry of plan.entries) {
    if (entry.medium !== "file") continue;
    const key = goOf(plan, entry);
    if (parts.has(key)) continue;
    const entries = runOf(plan, entry);
    const fromSeconds = Math.max(from, entries[0]!.soundFromSeconds);
    const untilSeconds = Math.min(until, last(entries).soundUntilSeconds);
    if (untilSeconds - fromSeconds <= SAME) continue;
    parts.set(key, { key, trackId: entry.trackId, entries, fromSeconds, untilSeconds });
  }
  return [...parts.values()];
}

/** The loop a plan has, when it is one to be played here. */
export function regionOf(plan: PlaybackPlan): LoopRegion | null {
  return plan.isRegion === true && plan.repeatFromSeconds !== undefined
    ? { startSeconds: plan.repeatFromSeconds, endSeconds: plan.totalSeconds }
    : null;
}

/**
 * What has to be in memory for a loop, or null when it cannot be played from
 * there: Spotify plays some of it, or there is a silence in it, which the
 * player jumps over and the audio clock does not.
 */
export function stretchesOf(plan: PlaybackPlan, region: LoopRegion): readonly Stretch[] | null {
  let heardTo = region.startSeconds;
  for (const entry of plan.entries) {
    if (entry.medium === null || entry.soundUntilSeconds <= heardTo) continue;
    if (entry.soundFromSeconds >= region.endSeconds) continue;
    if (entry.medium !== "file" || entry.soundFromSeconds > heardTo + SAME) return null;
    heardTo = entry.soundUntilSeconds;
  }
  if (heardTo < region.endSeconds - SAME) return null;

  const stretches = new Map<string, Stretch>();
  for (const part of partsIn(plan, region.startSeconds, region.endSeconds)) {
    const { trackId } = part;
    const held = stretches.get(trackId);
    const first = entryAt(part, part.fromSeconds);
    stretches.set(trackId, {
      trackId,
      fromSeconds: Math.min(
        held?.fromSeconds ?? Number.POSITIVE_INFINITY,
        soundAt(first, part.fromSeconds).offsetSeconds,
      ),
      untilSeconds: Math.max(
        held?.untilSeconds ?? 0,
        songSecondsAt(last(part.entries), part.untilSeconds),
      ),
    });
  }
  return [...stretches.values()];
}

/** Which half of a song that was split is at a place. */
function entryAt(part: Part, seconds: number): PlaybackEntry {
  return (
    part.entries.findLast((entry) => entry.startSeconds <= seconds + SAME) ?? part.entries[0]!
  );
}

/** A song in a pass, and everything it goes through. */
class Voice {
  private readonly source: AudioBufferSourceNode;
  private readonly gate: GainNode;
  private readonly chain: EffectChain;
  private rate: number;
  /** When its gate closes. */
  closedAt = Number.POSITIVE_INFINITY;
  private isShaped = false;

  constructor(
    private readonly context: AudioContext,
    readonly key: string,
    readonly clip: Clip,
    entry: PlaybackEntry,
    /** When the plan's 0:00 is, for the pass it is in. */
    zeroAt: number,
    readonly startsAt: number,
  ) {
    const sound = soundAt(entry, startsAt - zeroAt);
    this.songZeroAt = zeroAt + entry.startSeconds - entry.inSeconds;
    this.rate = sound.rate;
    this.source = context.createBufferSource();
    this.source.buffer = clip.buffer;
    this.source.playbackRate.value = sound.rate;
    this.gate = context.createGain();
    this.gate.gain.value = 0;
    this.gate.connect(context.destination);
    this.chain = new EffectChain(context, this.source, this.gate);
    this.chain.setFader(sound.level, true);
    this.chain.set(sound.effects, true);
    this.source.start(startsAt, Math.max(0, sound.offsetSeconds - clip.fromSeconds));
  }

  /** When the song's own 0:00 is, which says whether it is still where the plan has it. */
  readonly songZeroAt: number;

  /** Closes its gate then, instead of when it was going to. */
  closeAt(time: number, edge = EDGE_SECONDS): void {
    if (this.isShaped && (time === this.closedAt || Math.abs(time - this.closedAt) < SAME)) return;
    this.isShaped = true;
    this.closedAt = time;
    const { gain } = this.gate;
    const now = this.context.currentTime;
    gain.cancelScheduledValues(0);
    if (now < this.startsAt + EDGE_SECONDS) {
      gain.setValueAtTime(0, this.startsAt);
      gain.linearRampToValueAtTime(1, this.startsAt + EDGE_SECONDS);
    } else {
      gain.setValueAtTime(1, now);
    }
    if (!Number.isFinite(time)) return;
    const closing = Math.max(time, now, this.startsAt + EDGE_SECONDS);
    gain.setValueAtTime(1, closing);
    gain.linearRampToValueAtTime(0, closing + edge);
  }

  /** No longer wanted: it closes in a moment, or never opens where it has yet to. */
  drop(): void {
    const now = this.context.currentTime;
    if (this.startsAt > now) {
      this.closedAt = now;
      this.gate.gain.cancelScheduledValues(0);
      this.gate.gain.setValueAtTime(0, now);
    } else if (this.closedAt > now + SOON_SECONDS) {
      this.closeAt(now + SOON_SECONDS);
    }
  }

  /** Puts every control where the plan has it. */
  sound(entry: PlaybackEntry, seconds: number, atOnce: boolean): void {
    const { level, rate, effects } = soundAt(entry, seconds);
    this.chain.setFader(level, atOnce);
    this.chain.set(effects, atOnce);
    if (rate === this.rate) return;
    this.rate = rate;
    this.source.playbackRate.setTargetAtTime(rate, this.context.currentTime, 0.015);
  }

  takeApart(): void {
    this.source.stop();
    this.source.disconnect();
    this.chain.flush();
    this.gate.disconnect();
  }
}

export class LoopPlayer {
  private context: AudioContext | null = null;
  private region: LoopRegion | null = null;
  /** When the plan's 0:00 is, on the audio clock, for the pass that is heard. */
  private zeroAt = 0;
  private current: Voice[] = [];
  private next: Voice[] = [];
  private spent: Voice[] = [];
  /** This pass is heard from the decks, and the first of its own is the one after it. */
  private isFirstElsewhere = false;
  /** Where the transport was last told that it is, and how many passes were over by then. */
  private told = 0;
  private laps = 0;
  private plan: PlaybackPlan | null = null;

  /** True while it keeps the clock, from when its first pass has been laid out. */
  get isOn(): boolean {
    return this.context !== null;
  }

  /** True until the first pass that is heard from here. */
  get isWaiting(): boolean {
    return this.isFirstElsewhere;
  }

  /** Where it last told that it is. */
  get toldAt(): number {
    return this.told;
  }

  /** When this pass is over, on the audio clock. */
  get endsAt(): number {
    return this.region === null
      ? Number.POSITIVE_INFINITY
      : this.zeroAt + this.region.endSeconds;
  }

  /** Where in the plan it is. */
  tell(): number {
    const { context, region } = this;
    if (context === null) return this.told;
    this.told = context.currentTime - this.zeroAt;
    this.laps = 0;
    if (region !== null && this.told >= region.endSeconds) {
      const length = region.endSeconds - region.startSeconds;
      this.laps = Math.floor((this.told - region.startSeconds) / length);
      this.told -= this.laps * length;
    }
    return this.told;
  }

  /**
   * Starts from a place in the loop, now, or, with `isElsewhere`, lets what is
   * sounding there play on to the loop's end and starts with the next pass.
   */
  start(
    context: AudioContext,
    plan: PlaybackPlan,
    clips: ReadonlyMap<string, Clip>,
    positionSeconds: number,
    isElsewhere = false,
  ): void {
    this.stop();
    this.context = context;
    this.zeroAt = context.currentTime - positionSeconds;
    this.isFirstElsewhere = isElsewhere;
    this.told = positionSeconds;
    this.laps = 0;
    this.follow(plan, clips, positionSeconds);
  }

  /**
   * One step of the clock. A place other than the one it last told is a place
   * the transport has gone to. When an edit moved the music by as much, every
   * song is still where the plan has it, and plays on.
   */
  follow(
    plan: PlaybackPlan,
    clips: ReadonlyMap<string, Clip>,
    positionSeconds: number,
  ): void {
    const { context } = this;
    if (context === null) return;
    const now = context.currentTime;
    // By the loop as it was when the transport was told, and not as an edit has
    // since made it.
    this.roll();
    this.region = regionOf(plan);
    this.zeroAt -= positionSeconds - this.told;
    this.told = positionSeconds;
    const isNews = plan !== this.plan;
    this.plan = plan;

    const { region } = this;
    if (!this.isFirstElsewhere) {
      const until = region?.endSeconds ?? Number.POSITIVE_INFINITY;
      this.current = this.lay(this.current, plan, clips, this.zeroAt, [positionSeconds, until], now);
      for (const voice of this.current) {
        const seconds = Math.max(now, voice.startsAt) - this.zeroAt;
        const sounding = soundingAt(plan, seconds).find(
          ({ entry }) => goOf(plan, entry) === voice.key,
        );
        if (sounding === undefined) continue;
        const isComing = voice.startsAt > now;
        if (!isComing || isNews) voice.sound(sounding.entry, seconds, isComing);
      }
    }
    if (region === null) {
      this.drop(this.next);
      this.next = [];
    } else {
      const zeroAt = this.zeroAt + region.endSeconds - region.startSeconds;
      const ends: [number, number] = [region.startSeconds, region.endSeconds];
      this.next = this.lay(this.next, plan, clips, zeroAt, ends, now);
      if (isNews) {
        for (const voice of this.next) {
          const seconds = voice.startsAt - zeroAt;
          const entry = soundingAt(plan, seconds).find(
            (each) => goOf(plan, each.entry) === voice.key,
          )?.entry;
          if (entry !== undefined) voice.sound(entry, seconds, true);
        }
      }
    }
    this.spent = this.spent.filter((voice) => {
      if (now < voice.closedAt + SPENT_SECONDS) return true;
      voice.takeApart();
      return false;
    });
  }

  /** Goes on to the next pass once this one is over, or past as many as were missed. */
  private roll(): void {
    const { region, laps } = this;
    if (region === null || laps === 0) return;
    this.laps = 0;
    this.zeroAt += laps * (region.endSeconds - region.startSeconds);
    this.spent.push(...this.current);
    this.current = this.next;
    this.next = [];
    this.isFirstElsewhere = false;
  }

  /**
   * The voices of one pass, as the plan has them now: those that are still
   * right are kept, those that are not are closed, and what is due soon is
   * made.
   */
  private lay(
    voices: readonly Voice[],
    plan: PlaybackPlan,
    clips: ReadonlyMap<string, Clip>,
    zeroAt: number,
    [from, until]: readonly [number, number],
    now: number,
  ): Voice[] {
    const parts = partsIn(plan, Math.min(from, this.region?.startSeconds ?? from), until);
    const kept = voices.filter((voice) => {
      const part = parts.find(({ key }) => key === voice.key);
      if (part === undefined) return false;
      const entry = part.entries[0]!;
      const startsAt = zeroAt + part.fromSeconds;
      const isMoved =
        Math.abs(zeroAt + entry.startSeconds - entry.inSeconds - voice.songZeroAt) > SAME ||
        (Math.max(startsAt, voice.startsAt) > now + SOON_SECONDS &&
          Math.abs(startsAt - voice.startsAt) > SAME);
      if (isMoved) return false;
      // It plays on from what it has, unless that runs out and there is more.
      const clip = clips.get(part.trackId);
      const endsAt = songSecondsAt(last(part.entries), part.untilSeconds);
      return (
        clip === undefined ||
        voice.clip.untilSeconds >= Math.min(endsAt, clip.untilSeconds)
      );
    });
    this.drop(voices.filter((voice) => !kept.includes(voice)));
    const { context } = this;
    for (const part of parts) {
      const endsAt = zeroAt + part.untilSeconds;
      let voice = kept.find(({ key }) => key === part.key);
      const clip = clips.get(part.trackId);
      if (voice === undefined && clip !== undefined && context !== null) {
        const startsAt = Math.max(zeroAt + part.fromSeconds, now + SOON_SECONDS);
        if (startsAt > now + AHEAD_SECONDS || startsAt >= endsAt) continue;
        const entry = entryAt(part, startsAt - zeroAt);
        voice = new Voice(context, part.key, clip, entry, zeroAt, startsAt);
        kept.push(voice);
      }
      voice?.closeAt(endsAt);
    }
    return kept;
  }

  private drop(voices: readonly Voice[]): void {
    for (const voice of voices) {
      voice.drop();
      this.spent.push(voice);
    }
  }

  /** Falls silent, at once or over `edgeSeconds`, and gives up the clock. */
  stop(edgeSeconds = EDGE_SECONDS): void {
    const { context } = this;
    if (context === null) return;
    const now = context.currentTime;
    const voices = [...this.current, ...this.next];
    // Closed on a clock that stands still, a gate would close when that runs again.
    const isRunning = context.state === "running";
    for (const voice of isRunning ? voices : []) {
      if (voice.startsAt > now) voice.drop();
      else if (voice.closedAt > now) voice.closeAt(now, edgeSeconds);
    }
    const spent = [...this.spent, ...voices];
    const takeApart = () => {
      for (const voice of spent) voice.takeApart();
    };
    if (isRunning) setTimeout(takeApart, (edgeSeconds + SPENT_SECONDS) * 1000);
    else takeApart();
    this.current = [];
    this.next = [];
    this.spent = [];
    this.context = null;
    this.region = null;
    this.plan = null;
    this.isFirstElsewhere = false;
  }
}

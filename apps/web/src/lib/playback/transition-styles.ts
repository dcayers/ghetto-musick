/**
 * What each transition technique sounds like, between two songs played from
 * files.
 *
 * A table from the technique's name (`TECHNIQUES` in `workspace-data.ts`) to
 * what the two decks do across the overlap. Pure, like the plan it feeds.
 * None of it moves the set clock: a technique changes how the overlap sounds,
 * never where it is or how long it lasts.
 *
 * Most techniques hand over in one of two ways. A **fade** is the equal-power
 * crossfade across the whole overlap. A **cut** happens at the middle of it,
 * where a crossfade would have the two songs level, so it is the same mix
 * with no width.
 *
 * A technique that is not in the table plays as a crossfade: the ones whose
 * character is the choice of song rather than a move on the desk
 * (`genre-flip`, `custom`), and the ones that need something Play does not
 * have yet (a loop for `loop-build`, a vocal stem for `acapella-over`).
 */

import { NO_EFFECTS, combineSettings, filterHz, type EffectSettings } from "./effects.js";

/** Where in a mix a moment is. */
export interface MixMoment {
  /** Seconds since the incoming song's place on the set clock. */
  readonly secondsIn: number;
  /** How long the two songs overlap. */
  readonly mixSeconds: number;
  /** A beat of the outgoing song. */
  readonly beatSeconds: number;
}

/** What a technique does to the outgoing song at a moment, beyond a fade. */
export interface OutgoingShape {
  readonly effects: EffectSettings;
  /** Playback speed: 1 is the song's own. */
  readonly rate: number;
  /** How far behind the clock the song has fallen by slowing down. */
  readonly lagSeconds: number;
}

export interface TransitionStyle {
  /**
   * What the outgoing song does at the handover:
   *
   *  - `fade` — fades out across the whole overlap.
   *  - `stop` — plays at full level to the middle, and stops.
   *  - `ring` — the same, but the effect it was sent into rings on, so its
   *             deck is kept until the overlap ends.
   */
  readonly outgoing: "fade" | "stop" | "ring";
  /** The incoming song fades in across the overlap, or starts at its middle. */
  readonly incoming: "fade" | "start";
  /** What the technique does to the outgoing song. Null when nothing. */
  readonly shape: ((moment: MixMoment) => OutgoingShape) | null;
  /** What the transport strip calls it, while `sounds` says it can be heard. */
  readonly name: string;
  readonly sounds: (moment: MixMoment) => boolean;
  /** True when it takes Web Audio to hear. Without it, only the handover is. */
  readonly needsGraph: boolean;
}

const UNSHAPED: OutgoingShape = { effects: NO_EFFECTS, rate: 1, lagSeconds: 0 };

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

const duringMix = ({ secondsIn, mixSeconds }: MixMoment): boolean =>
  secondsIn >= 0 && secondsIn < mixSeconds;

/** 0 where the overlap begins, 1 at its middle and for the rest of it. */
const toMiddle = ({ secondsIn, mixSeconds }: MixMoment): number =>
  mixSeconds > 0 ? clamp01(secondsIn / (mixSeconds / 2)) : 1;

/** How far a filter sweep closes: about 5 kHz, only the hats and air left. */
export const SWEEP_AMOUNT = 0.8;

/** Three quarters of a beat: the repeats fall between the kicks. */
export const ECHO_OUT_BEATS = 0.75;
export const ECHO_OUT_FEEDBACK = 0.65;
export const ECHO_OUT_WET = 0.8;

export const REVERB_TAIL_WET = 0.9;
const REVERB_TAIL_SHORTEST = 1;
const REVERB_TAIL_LONGEST = 6;

/** How long the platter takes to stop, in beats of the outgoing song. */
export const BACKSPIN_BEATS = 2;
/**
 * How slow it gets before the cut. Browsers refuse to play below a sixteenth
 * of normal speed, and a tenth is already a groan.
 */
export const BACKSPIN_SLOWEST = 0.1;

function backspinSeconds({ mixSeconds, beatSeconds }: MixMoment): number {
  return Math.min(BACKSPIN_BEATS * beatSeconds, mixSeconds / 2);
}

/** Seconds into the slow-down; negative before it starts. */
function intoBackspin(moment: MixMoment): number {
  return moment.secondsIn - (moment.mixSeconds / 2 - backspinSeconds(moment));
}

export const TRANSITION_STYLES: Readonly<Record<string, TransitionStyle>> = {
  cut: {
    outgoing: "stop",
    incoming: "start",
    shape: null,
    name: "Cut",
    // A cut is an instant. There is no stretch of the mix to name it over.
    sounds: () => false,
    needsGraph: false,
  },

  "filter-sweep": {
    outgoing: "fade",
    incoming: "fade",
    name: "Filter sweep",
    sounds: duringMix,
    needsGraph: true,
    shape: (moment) => {
      const progress = moment.mixSeconds > 0 ? clamp01(moment.secondsIn / moment.mixSeconds) : 1;
      const highpassHz = filterHz("highpass", SWEEP_AMOUNT * progress);
      return { ...UNSHAPED, effects: combineSettings([{ highpassHz }]) };
    },
  },

  "echo-out": {
    outgoing: "ring",
    incoming: "start",
    name: "Echo out",
    sounds: duringMix,
    needsGraph: true,
    shape: (moment) => {
      const wet = toMiddle(moment);
      const open = wet < 1 ? 1 : 0;
      return {
        ...UNSHAPED,
        effects: combineSettings([
          {
            // The level is ahead of the echo, so closing it at the middle
            // stops the song and starves the echo in one move.
            gain: open,
            echoes: [
              {
                id: "mix:echo",
                send: open,
                delaySeconds: ECHO_OUT_BEATS * moment.beatSeconds,
                feedback: ECHO_OUT_FEEDBACK,
                wet: ECHO_OUT_WET * wet,
              },
            ],
          },
        ]),
      };
    },
  },

  "reverb-tail": {
    outgoing: "ring",
    incoming: "start",
    name: "Reverb tail",
    sounds: duringMix,
    needsGraph: true,
    shape: (moment) => {
      const wet = toMiddle(moment);
      const open = wet < 1 ? 1 : 0;
      return {
        ...UNSHAPED,
        effects: combineSettings([
          {
            gain: open,
            reverbs: [
              {
                id: "mix:reverb",
                send: open,
                // As long as there is mix left for it to ring in.
                decaySeconds: Math.min(
                  REVERB_TAIL_LONGEST,
                  Math.max(REVERB_TAIL_SHORTEST, moment.mixSeconds / 2),
                ),
                wet: REVERB_TAIL_WET * wet,
              },
            ],
          },
        ]),
      };
    },
  },

  /*
   * A real backspin throws the record backwards. An audio element cannot play
   * in reverse (browsers reject a negative `playbackRate`), so this is its
   * other half: the platter being stopped, the pitch falling with it, and
   * then the cut. Reversing would need the whole song decoded into memory.
   */
  backspin: {
    outgoing: "stop",
    incoming: "start",
    name: "Backspin",
    sounds: (moment) => {
      const into = intoBackspin(moment);
      return into >= 0 && into < backspinSeconds(moment);
    },
    needsGraph: false,
    shape: (moment) => {
      const length = backspinSeconds(moment);
      const into = Math.min(Math.max(0, intoBackspin(moment)), length);
      if (into === 0) return UNSHAPED;
      const lost = (1 - BACKSPIN_SLOWEST) * (into / length);
      return {
        effects: NO_EFFECTS,
        rate: 1 - lost,
        // The speed falls in a straight line, so what has been missed is the
        // area of the triangle above it.
        lagSeconds: (lost * into) / 2,
      };
    },
  },
};

/** The style for a technique, or null when it plays as a plain crossfade. */
export function transitionStyle(technique: string | null | undefined): TransitionStyle | null {
  return technique != null && Object.hasOwn(TRANSITION_STYLES, technique)
    ? TRANSITION_STYLES[technique]!
    : null;
}

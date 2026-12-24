import { z } from "zod";
import { uuidSchema } from "./ids.js";

/**
 * Effect clips on set items — ADR-0015.
 *
 * An effect is a clip: a filter sweep, an echo, an EQ cut, laid over a stretch
 * of one track in one set. It belongs to a set *item*, one occurrence of a
 * track in a running order, so the same track played twice can be treated
 * differently each time.
 *
 * It is positioned in the track's own time, in seconds from the start of the
 * track's audio, and not in the set's. Reordering the set, or lengthening a mix
 * earlier in it, moves the track on the set clock and leaves every effect on
 * the same bar of the music.
 *
 * What is stored is the plan. Making it audible is the player's job, and for a
 * Spotify track it never can be: none of its audio reaches FlowGraph
 * (ADR-0014).
 */

/** Most effects one set may hold. A long set at several clips a track fits. */
export const MAX_EFFECTS_PER_SET = 500;

/** Upper bound on a clip's start and on its length: 24 hours, in seconds. */
export const MAX_EFFECT_SECONDS = 24 * 60 * 60;

/**
 * Shortest clip, in seconds. Times are stored to the millisecond, so anything
 * shorter would be kept as a clip of no length at all.
 */
export const MIN_EFFECT_DURATION_SECONDS = 0.001;

export const setEffectKinds = ["filter", "echo", "reverb", "eq", "gain"] as const;

export const setEffectKindSchema = z.enum(setEffectKinds);

export type SetEffectKind = z.infer<typeof setEffectKindSchema>;

// --- Parameters -------------------------------------------------------------
//
// Strict objects, unlike the rest of the contracts. The kinds overlap: a
// filter's parameters are a gain's plus a `mode`, and an object that quietly
// dropped unknown keys would accept a filter's as a gain's and lose the mode.

/** A setting from 0 to 1. */
const amountSchema = z.number().min(0).max(1);

/**
 * How far the filter is closed: 0 lets everything through, 1 lets nothing
 * through. It moves in a straight line from `from` to `to` across the clip.
 *
 * An amount rather than a cutoff in hertz, because that is what the knob on a
 * mixer is. Which frequency an amount means is the player's to decide.
 */
export const filterEffectParamsSchema = z.strictObject({
  mode: z.enum(["highpass", "lowpass"]),
  from: amountSchema,
  to: amountSchema,
});

/**
 * Repeats the sound `beats` later, each repeat `feedback` times as loud as the
 * one before. `feedback` stops at 0.9: at 1 an echo never dies away.
 */
export const echoEffectParamsSchema = z.strictObject({
  beats: z.literal([0.25, 0.5, 0.75, 1]),
  feedback: z.number().min(0).max(0.9),
  mix: amountSchema,
});

export const reverbEffectParamsSchema = z.strictObject({
  mix: amountSchema,
  /** How long the tail takes to die away. */
  decaySeconds: z.number().min(0.2).max(10),
});

/** One EQ band. -26 dB is a kill: the band is silent, not merely quiet. */
const eqBandSchema = z.number().min(-26).max(6);

/** Three bands held at one level for the whole clip. */
export const eqEffectParamsSchema = z.strictObject({
  lowDb: eqBandSchema,
  midDb: eqBandSchema,
  highDb: eqBandSchema,
});

/** A multiple of the track's level, where 1 leaves it alone. */
const levelSchema = z.number().min(0).max(1.5);

/** The level moves in a straight line from `from` to `to` across the clip. */
export const gainEffectParamsSchema = z.strictObject({
  from: levelSchema,
  to: levelSchema,
});

/** The parameters each kind takes, for code that has a kind in hand. */
export const setEffectParamsSchemas = {
  filter: filterEffectParamsSchema,
  echo: echoEffectParamsSchema,
  reverb: reverbEffectParamsSchema,
  eq: eqEffectParamsSchema,
  gain: gainEffectParamsSchema,
} as const satisfies Record<SetEffectKind, z.ZodType>;

export type SetEffectParamsByKind = {
  [K in SetEffectKind]: z.infer<(typeof setEffectParamsSchemas)[K]>;
};

/** Any kind's parameters. No two kinds accept the same object. */
export const setEffectParamsSchema = z.union([
  filterEffectParamsSchema,
  echoEffectParamsSchema,
  reverbEffectParamsSchema,
  eqEffectParamsSchema,
  gainEffectParamsSchema,
]);

/**
 * What a new clip does before anyone has adjusted it.
 *
 * Each is a move a DJ makes and can hear at once, not a neutral setting. A
 * dropped clip that changed nothing would look broken.
 */
export const defaultSetEffectParams: {
  readonly [K in SetEffectKind]: Readonly<SetEffectParamsByKind[K]>;
} = {
  // The bass drains out. Short of 1, which would end the clip in silence.
  filter: { mode: "highpass", from: 0, to: 0.7 },
  echo: { beats: 0.5, feedback: 0.5, mix: 0.5 },
  reverb: { mix: 0.35, decaySeconds: 2.5 },
  // Bass out: what a blend needs while two kick drums would collide.
  eq: { lowDb: -26, midDb: 0, highDb: 0 },
  gain: { from: 1, to: 0 },
};

// --- Clips ------------------------------------------------------------------

export const setEffectIdParamSchema = z.object({
  setId: uuidSchema,
  effectId: uuidSchema,
});

// Not checked against the track's length. The library's length is a whole
// number of seconds or missing, and refusing a clip that runs a moment past it
// would refuse one that sits exactly on the end of the audio.
const startSecondsSchema = z.number().min(0).max(MAX_EFFECT_SECONDS);
const durationSecondsSchema = z
  .number()
  .min(MIN_EFFECT_DURATION_SECONDS)
  .max(MAX_EFFECT_SECONDS);

const effectFields = z.object({
  id: uuidSchema,
  setId: uuidSchema,
  /** The occurrence of the track it is laid over. */
  setItemId: uuidSchema,
  /** Seconds from the start of the track's audio, not of the set. */
  startSeconds: z.number(),
  durationSeconds: z.number(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

/** One effect clip. `kind` says which `params` it carries. */
export const setEffectSchema = z.discriminatedUnion("kind", [
  effectFields.extend({ kind: z.literal("filter"), params: filterEffectParamsSchema }),
  effectFields.extend({ kind: z.literal("echo"), params: echoEffectParamsSchema }),
  effectFields.extend({ kind: z.literal("reverb"), params: reverbEffectParamsSchema }),
  effectFields.extend({ kind: z.literal("eq"), params: eqEffectParamsSchema }),
  effectFields.extend({ kind: z.literal("gain"), params: gainEffectParamsSchema }),
]);

export const setEffectListSchema = z.object({
  /** In running order, and by start within a track. */
  items: z.array(setEffectSchema),
});

const newEffectFields = z.object({
  setItemId: uuidSchema,
  startSeconds: startSecondsSchema,
  durationSeconds: durationSecondsSchema,
});

/** `params` may be left out, which takes `defaultSetEffectParams` for the kind. */
export const createSetEffectSchema = z.discriminatedUnion("kind", [
  newEffectFields.extend({
    kind: z.literal("filter"),
    params: filterEffectParamsSchema.optional(),
  }),
  newEffectFields.extend({ kind: z.literal("echo"), params: echoEffectParamsSchema.optional() }),
  newEffectFields.extend({
    kind: z.literal("reverb"),
    params: reverbEffectParamsSchema.optional(),
  }),
  newEffectFields.extend({ kind: z.literal("eq"), params: eqEffectParamsSchema.optional() }),
  newEffectFields.extend({ kind: z.literal("gain"), params: gainEffectParamsSchema.optional() }),
]);

/**
 * Changes a clip. A field left out stays as it is.
 *
 * `params` replaces the clip's parameters whole, so it carries every one of
 * them. They must be the parameters of the clip's own kind, which this schema
 * cannot know and the server checks. There is no `kind` here: an echo made
 * from a filter shares nothing with it but a position, so it is a new clip.
 */
export const updateSetEffectSchema = z
  .object({
    /** Another item of the same set, to move the clip onto it. */
    setItemId: uuidSchema.optional(),
    startSeconds: startSecondsSchema.optional(),
    durationSeconds: durationSecondsSchema.optional(),
    params: setEffectParamsSchema.optional(),
  })
  // As `updateSetSchema`: an empty PATCH would bump the set's version for
  // nothing.
  .refine((value) => Object.keys(value).length > 0, {
    message: "Provide at least one field to update",
  });

export type FilterEffectParams = z.infer<typeof filterEffectParamsSchema>;
export type EchoEffectParams = z.infer<typeof echoEffectParamsSchema>;
export type ReverbEffectParams = z.infer<typeof reverbEffectParamsSchema>;
export type EqEffectParams = z.infer<typeof eqEffectParamsSchema>;
export type GainEffectParams = z.infer<typeof gainEffectParamsSchema>;
export type SetEffectParams = z.infer<typeof setEffectParamsSchema>;
export type SetEffectDto = z.infer<typeof setEffectSchema>;
export type SetEffectList = z.infer<typeof setEffectListSchema>;
export type CreateSetEffectInput = z.infer<typeof createSetEffectSchema>;
export type UpdateSetEffectInput = z.infer<typeof updateSetEffectSchema>;

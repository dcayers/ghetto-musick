import { effectCountText } from "./set-effect-text.js";
import { isTrimmed, type TrimPoints } from "./timeline-trim.js";

/**
 * What of a set a Serato crate has no place for.
 *
 * A crate is a list of files. An effect and a trim are said to be left out
 * where the crate is about to be written, because they are there to be heard
 * in FlowGraph and nothing in Serato would show they were missing.
 */
export function leftOutOfCrate({
  subject,
  effects,
  trimmed,
}: {
  /** Whose they are: "this set" or "this version". */
  subject: string;
  /** Null where it is not known, which is not a thing to report. */
  effects: number | null;
  /** How many tracks are trimmed. */
  trimmed: number;
}): string | null {
  const laid = effectCountText(effects);
  const trims =
    trimmed === 0
      ? null
      : trimmed === 1
        ? "the trim on 1 track"
        : `the trims on ${trimmed} tracks`;
  const missing =
    laid !== null && trims !== null
      ? `${subject}’s ${laid} and ${trims} will not be in it`
      : laid !== null
        ? `${subject}’s ${laid} will not be in it`
        : trims !== null
          ? `${trims} in ${subject} will not be in it`
          : null;
  if (missing === null) return null;
  const whole =
    trims === null ? "" : ` ${trimmed === 1 ? "That track plays" : "Those tracks play"} whole in Serato.`;
  return `A crate only lists tracks, so ${missing}.${whole}`;
}

/** How many of these play less than all of their song. */
export function trimmedCount(items: readonly Partial<TrimPoints>[]): number {
  return items.filter(isTrimmed).length;
}

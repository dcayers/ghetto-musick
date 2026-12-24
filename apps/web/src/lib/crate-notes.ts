import type { CrateEntry } from "./export-api.js";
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
  /**
   * How many of its tracks are trimmed. Null where it is not known: there is a
   * trim to lose or there is not, and the DJ is told that it would be lost.
   */
  trimmed: number | null;
}): string | null {
  const laid = effectCountText(effects);
  if (trimmed === null) {
    const any = laid === null ? `any trims in ${subject}` : `${subject}’s ${laid} and any trims`;
    return `A crate only lists tracks, so ${any} will not be in it. A trimmed track plays whole in Serato.`;
  }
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

/**
 * How many of a crate's tracks play less than all of their song in the set.
 *
 * Of the tracks that are written, each once: a streamed one is not in the
 * crate to play whole, and one the set plays twice is listed once.
 */
export function trimmedCount(
  items: readonly (Partial<TrimPoints> & { readonly trackId: string })[],
  entries: readonly Pick<CrateEntry, "trackId" | "status">[],
): number {
  const written = new Set(
    entries
      .filter(({ status }) => status === "included" || status === "missing")
      .map(({ trackId }) => trackId),
  );
  return new Set(
    items
      .filter((item) => isTrimmed(item) && written.has(item.trackId))
      .map(({ trackId }) => trackId),
  ).size;
}

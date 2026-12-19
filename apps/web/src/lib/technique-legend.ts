import {
  TECHNIQUES,
  TECHNIQUE_COLOR,
  TECHNIQUE_FAMILY_LABEL,
  techniqueSpec,
  type TechniqueFamily,
  type TechniqueSpec,
} from "./workspace-data.js";

/**
 * The key to the canvas's transition code.
 *
 * Every edge says what it is three ways — the family's hue, the dash pattern,
 * and the written technique — and until this existed nothing on screen said
 * which hue and which dash meant what. The DJ had to learn the code from the
 * labels, one edge at a time.
 *
 * The legend is *derived*, never written out. It is built from `TECHNIQUES`,
 * `TECHNIQUE_COLOR` and `techniqueSpec`'s fallback — the exact three things
 * `TransitionEdge` draws from — so adding a technique, moving a family to a new
 * hue or changing a dash updates the key in the same edit. A hand-written
 * legend is a second copy of the encoding, and the first time the two disagree
 * the key is worse than no key at all.
 */

/** One distinct way an edge can be drawn: a family's hue with one dash pattern. */
export interface TechniqueLegendEntry {
  /** Stable React key: family and dash together, because that pair is the encoding. */
  readonly key: string;
  readonly family: TechniqueFamily;
  readonly familyLabel: string;
  /** The stroke colour, as the edge paints it (a CSS custom property). */
  readonly color: string;
  /** SVG dash array, or null for a solid stroke. */
  readonly dash: string | null;
  /**
   * The techniques drawn this way, in definition order. Empty only for the
   * unmapped entry, which stands for every technique without a spec.
   */
  readonly techniques: readonly string[];
  /** A spec drawn exactly as these techniques are, for `TechniqueMark`. */
  readonly sample: TechniqueSpec;
}

/**
 * An id no spec will ever use, so the fallback branch of `techniqueSpec` is
 * what answers it. Asking the real function rather than restating its result
 * is the point: if the fallback changes, so does the legend.
 */
const UNMAPPED_PROBE = "\u0000unmapped";

/**
 * Group the technique specs into the entries a legend shows.
 *
 * Grouped by family first, so a hue appears in one run of rows rather than
 * scattered, then by dash within the family — `custom` shares Blend Cyan with
 * the real blends but is drawn with an even dash, and a legend that folded it
 * into "Blend" would describe a stroke the canvas never draws. Families and
 * dashes keep their first-appearance order from `TECHNIQUES`, which is the
 * order the inspector's picker lists them in.
 *
 * The unmapped entry always comes last and is always present, whether or not
 * any edge currently needs it: it is the answer to "what is the grey one?",
 * and that question arrives exactly when an unfamiliar technique does.
 */
export function deriveTechniqueLegend(
  techniques: Readonly<Record<string, TechniqueSpec>> = TECHNIQUES,
): TechniqueLegendEntry[] {
  const byKey = new Map<string, { sample: TechniqueSpec; labels: string[] }>();
  const familyOrder: TechniqueFamily[] = [];

  for (const spec of Object.values(techniques)) {
    if (!familyOrder.includes(spec.family)) familyOrder.push(spec.family);
    const key = entryKey(spec.family, spec.dash);
    const existing = byKey.get(key);
    if (existing) existing.labels.push(spec.label);
    else byKey.set(key, { sample: spec, labels: [spec.label] });
  }

  const entries: TechniqueLegendEntry[] = [];
  for (const family of familyOrder) {
    for (const [key, group] of byKey) {
      if (group.sample.family !== family) continue;
      entries.push(toEntry(key, group.sample, group.labels));
    }
  }

  const fallback = techniqueSpec(UNMAPPED_PROBE);
  const fallbackKey = entryKey(fallback.family, fallback.dash);
  // A curated technique could in principle claim the fallback's own family and
  // dash; it would then already be listed, and a second row would be a
  // duplicate entry rather than a distinct encoding.
  if (!byKey.has(fallbackKey)) entries.push(toEntry(fallbackKey, fallback, []));

  return entries;
}

function entryKey(family: TechniqueFamily, dash: string | null): string {
  return `${family}:${dash ?? "solid"}`;
}

function toEntry(
  key: string,
  sample: TechniqueSpec,
  techniques: readonly string[],
): TechniqueLegendEntry {
  return {
    key,
    family: sample.family,
    familyLabel: TECHNIQUE_FAMILY_LABEL[sample.family],
    color: TECHNIQUE_COLOR[sample.family],
    dash: sample.dash,
    techniques,
    sample,
  };
}

/**
 * What a legend row says in words, for both the visible text and the
 * accessible name.
 *
 * The dash is described rather than left to the swatch, because the swatch is
 * `aria-hidden` and "Effect: dotted" is the half of the code a screen reader
 * user would otherwise never be told exists.
 */
export function describeStroke(dash: string | null): string {
  if (dash === null) return "solid line";
  const [on = 0, off = 0] = dash.split(/[\s,]+/).map(Number);
  // Read against the dash's own gap, not absolute lengths alone: "2 4" and
  // "3 3" are both short marks, and what tells them apart is the spacing.
  if (on <= 1) return "dotted line";
  if (on < off) return "short dashes";
  if (on === off) return "even dashes";
  if (on >= 2 * off + 2) return "long dashes";
  return "dashes";
}

/** What the unmapped row stands for, since it has no technique names to list. */
export const UNMAPPED_DESCRIPTION = "any other technique, labelled by its id";

/** The techniques a row covers, as the row prints them. */
export function legendEntryTechniques(entry: TechniqueLegendEntry): string {
  return entry.techniques.length > 0
    ? entry.techniques.join(", ")
    : UNMAPPED_DESCRIPTION;
}

/**
 * The legend row as one sentence, e.g. "Effect, short dashes: Echo out,
 * Reverb tail" — what a screen reader hears in place of the swatch and the
 * visually separate name and list.
 */
export function legendEntryLabel(entry: TechniqueLegendEntry): string {
  return `${entry.familyLabel}, ${describeStroke(entry.dash)}: ${legendEntryTechniques(entry)}`;
}

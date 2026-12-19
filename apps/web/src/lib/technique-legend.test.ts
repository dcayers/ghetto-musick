import { describe, expect, it } from "vitest";

import {
  deriveTechniqueLegend,
  describeStroke,
  legendEntryLabel,
} from "./technique-legend.js";
import {
  TECHNIQUES,
  TECHNIQUE_COLOR,
  techniqueSpec,
  type TechniqueSpec,
} from "./workspace-data.js";

/**
 * The legend's whole value is that it cannot disagree with the canvas. These
 * tests pin the derivation to the definitions the edge reads, so a technique
 * added, re-hued or re-dashed shows up here as a changed legend rather than as
 * a key that quietly describes a stroke nobody draws.
 */
describe("deriveTechniqueLegend", () => {
  const legend = deriveTechniqueLegend();

  it("lists every defined technique exactly once", () => {
    const listed = legend.flatMap((entry) => entry.techniques);
    const defined = Object.values(TECHNIQUES).map((spec) => spec.label);
    expect([...listed].sort()).toEqual([...defined].sort());
  });

  it("draws each entry the way the edge draws its techniques", () => {
    for (const spec of Object.values(TECHNIQUES)) {
      const entry = legend.find((candidate) =>
        candidate.techniques.includes(spec.label),
      );
      expect(entry, spec.id).toBeDefined();
      expect(entry?.color).toBe(TECHNIQUE_COLOR[spec.family]);
      expect(entry?.dash).toBe(spec.dash);
      expect(entry?.family).toBe(spec.family);
    }
  });

  it("gives every entry a distinct hue-and-dash pair", () => {
    // Two rows with the same stroke would be one encoding listed twice; two
    // encodings folded into one row would be a stroke the key never explains.
    const strokes = legend.map(
      (entry) => `${entry.color}|${entry.dash ?? "solid"}`,
    );
    expect(new Set(strokes).size).toBe(strokes.length);
  });

  it("separates a family's dash variants instead of folding them together", () => {
    // `custom` is Blend Cyan with an even dash; a single "Blend" row would
    // claim it is solid.
    const blends = legend.filter((entry) => entry.family === "blend");
    expect(blends.map((entry) => entry.dash)).toEqual([null, "3 3"]);
    expect(blends[0]?.techniques).toEqual(["Long blend", "Blend"]);
    expect(blends[1]?.techniques).toEqual(["Custom"]);
  });

  it("keeps a family's rows together, in first-appearance order", () => {
    const families = legend.map((entry) => entry.family);
    const runs = families.filter(
      (family, index) => family !== families[index - 1],
    );
    expect(new Set(runs).size).toBe(runs.length);
    expect(runs).toEqual([
      "blend",
      "filter",
      "effect",
      "energy",
      "cut",
      "unmapped",
    ]);
  });

  it("ends with the unmapped fallback, drawn as techniqueSpec draws an unknown id", () => {
    const last = legend.at(-1);
    const fallback = techniqueSpec("not-a-real-technique");
    expect(last?.family).toBe("unmapped");
    expect(last?.techniques).toEqual([]);
    expect(last?.color).toBe(TECHNIQUE_COLOR.unmapped);
    expect(last?.dash).toBe(fallback.dash);
  });

  it("follows the definitions it is given rather than a fixed list", () => {
    const specs: Record<string, TechniqueSpec> = {
      drop: { id: "drop", label: "Drop swap", family: "cut", dash: "1 5" },
      wash: { id: "wash", label: "Wash", family: "filter", dash: "6 3" },
      hard: { id: "hard", label: "Hard cut", family: "cut", dash: "1 5" },
    };
    expect(
      deriveTechniqueLegend(specs).map((entry) => [
        entry.familyLabel,
        entry.techniques,
      ]),
    ).toEqual([
      ["Cut", ["Drop swap", "Hard cut"]],
      ["Filter", ["Wash"]],
      ["Unmapped", []],
    ]);
  });

  it("does not add a second fallback row when a curated technique already draws that way", () => {
    const specs: Record<string, TechniqueSpec> = {
      odd: { id: "odd", label: "Odd", family: "unmapped", dash: null },
    };
    const entries = deriveTechniqueLegend(specs);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.techniques).toEqual(["Odd"]);
  });
});

describe("describeStroke", () => {
  it("names each dash pattern in words", () => {
    expect(describeStroke(null)).toBe("solid line");
    expect(describeStroke("1 5")).toBe("dotted line");
    expect(describeStroke("2 4")).toBe("short dashes");
    expect(describeStroke("3 3")).toBe("even dashes");
    expect(describeStroke("6 3")).toBe("dashes");
    expect(describeStroke("10 4")).toBe("long dashes");
  });

  it("never gives two legend rows the same spoken stroke within one hue", () => {
    // A screen reader cannot see the hue, so within the legend the spoken
    // family + stroke pair has to be as distinct as the drawn one.
    const spoken = deriveTechniqueLegend().map(
      (entry) => `${entry.familyLabel}|${describeStroke(entry.dash)}`,
    );
    expect(new Set(spoken).size).toBe(spoken.length);
  });

  it("gives every distinct dash its own words", () => {
    const dashes = [
      ...new Set(Object.values(TECHNIQUES).map((spec) => spec.dash)),
    ];
    const words = dashes.map(describeStroke);
    expect(new Set(words).size).toBe(words.length);
  });
});

describe("legendEntryLabel", () => {
  it("reads a row as one sentence", () => {
    const effect = deriveTechniqueLegend().find(
      (entry) => entry.family === "effect",
    );
    expect(effect && legendEntryLabel(effect)).toBe(
      "Effect, short dashes: Echo out, Reverb tail, Acapella over",
    );
  });

  it("explains the unmapped row instead of listing nothing", () => {
    const unmapped = deriveTechniqueLegend().at(-1);
    expect(unmapped && legendEntryLabel(unmapped)).toBe(
      "Unmapped, solid line: any other technique, labelled by its id",
    );
  });
});

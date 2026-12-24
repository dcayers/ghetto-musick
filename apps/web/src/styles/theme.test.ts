import { describe, expect, it } from "vitest";
// `?raw` rather than `node:fs`: this package is typed for the browser, and
// Vite (which runs these tests) hands back the stylesheet's text either way.
import css from "./theme.css?raw";

/**
 * Guards on the palette itself, read from the stylesheet the app ships.
 *
 * The desk value of each token is its first declaration; the booth block
 * further down re-declares some of them and is not what these rules are about.
 */
function token(name: string): string {
  const match = new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})\\b`).exec(
    css,
  );
  if (!match?.[1])
    throw new Error(`--color-${name} is not a six-digit hex in theme.css`);
  return match[1].toLowerCase();
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((start) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const [r = 0, g = 0, b = 0] = channels;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

const TECHNIQUE_TOKENS = [
  "tx-blend",
  "tx-effect",
  "tx-filter",
  "tx-energy",
  "tx-cut",
  "tx-default",
] as const;

const EFFECT_TOKENS = ["fx-filter", "fx-echo", "fx-reverb", "fx-eq", "fx-level"] as const;

describe("The Legend Rule", () => {
  it("never gives two legend entries the same value", () => {
    // DESIGN.md: "No two legend entries share a value." Four once did, and a
    // node's amber energy dots sat beside an amber edge meaning something else.
    const legend = [
      "bpm",
      "key",
      "energy-1",
      "energy-2",
      "energy-3",
      "energy-4",
      "energy-5",
      ...TECHNIQUE_TOKENS,
      ...EFFECT_TOKENS,
      "ok",
      "warn",
      "danger",
      "info",
      "lesson-example",
      "lesson-you",
    ];
    const values = legend.map((name) => [name, token(name)] as const);
    const seen = new Map<string, string>();
    for (const [name, value] of values) {
      expect(seen.get(value), `${name} shares ${value}`).toBeUndefined();
      seen.set(value, name);
    }
  });
});

describe("technique hues as text", () => {
  // The legend prints each family name in its hue on Panel Black, and the edge
  // label prints the technique on Chart Black. Both are 11px text: 4.5:1.
  for (const surface of ["canvas", "surface"] as const) {
    it(`clear WCAG AA on ${surface}`, () => {
      for (const name of TECHNIQUE_TOKENS) {
        expect(
          contrast(token(name), token(surface)),
          name,
        ).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});

describe("effect hues", () => {
  // A clip's icon is drawn in its hue on a wash of the same hue, over the lane.
  it("stand out from the lane they are laid on", () => {
    for (const name of EFFECT_TOKENS) {
      expect(contrast(token(name), token("canvas")), name).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token(name), token("surface")), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("carry black text, which is how a clip that is sounding is lit", () => {
    for (const name of EFFECT_TOKENS) {
      expect(contrast("#000000", token(name)), name).toBeGreaterThanOrEqual(7);
    }
  });
});

describe("a text field's focus border", () => {
  // DESIGN.md: a focused field's border is its only focus indicator — the
  // global ring skips text fields — so it alone carries WCAG 1.4.11's 3:1,
  // against the field's own fill and every surface a field sits on.
  for (const surface of [
    "surface-raised",
    "surface",
    "surface-overlay",
    "canvas",
  ] as const) {
    it(`clears 3:1 on ${surface}`, () => {
      expect(contrast(token("accent"), token(surface))).toBeGreaterThanOrEqual(
        3,
      );
    });
  }
});

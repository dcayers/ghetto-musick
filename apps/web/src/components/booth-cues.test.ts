import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { BoothCue } from "../lib/booth.js";
import { BoothCueList } from "./booth-cues.js";

const cue = (id: string, over: Partial<BoothCue> = {}): BoothCue => ({
  id,
  kind: "filter",
  at: "1:00",
  line: "High-pass closing",
  length: "12 bars",
  isSounding: false,
  ...over,
});

const draw = (cues: readonly BoothCue[], isFolded = true) =>
  renderToStaticMarkup(createElement(BoothCueList, { title: "Low Road", cues, isFolded }));
/** Each line as it is read, without its markup. */
const lines = (markup: string) =>
  [...markup.matchAll(/<li\b([^>]*)>(.*?)<\/li>/g)].map(([, attributes, content]) => ({
    attributes: attributes!,
    text: content!
      .replace(/<svg.*?<\/svg>/g, "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  }));

describe("a song's cues in the booth", () => {
  it("are read as when, what and how long", () => {
    const markup = draw([cue("1")]);
    expect(lines(markup).map(({ text }) => text)).toEqual(["1:00 High-pass closing · 12 bars"]);
    expect(markup).toContain('aria-label="Effects on Low Road"');
  });

  it("take up no room when there are none", () => {
    expect(draw([])).toBe("");
  });

  it("mark the one that is sounding", () => {
    const [first, second] = lines(draw([cue("1"), cue("2", { isSounding: true })]));
    expect(first!.attributes).not.toContain("aria-current");
    expect(second!.attributes).toContain('aria-current="true"');
  });

  it("fold a long list behind a count, and only where something is under it", () => {
    const seven = Array.from({ length: 7 }, (_, index) => cue(String(index)));
    expect(lines(draw(seven))).toHaveLength(4);
    expect(draw(seven)).toContain("Show 3 more effects");
    expect(lines(draw(seven, false))).toHaveLength(7);
    expect(draw(seven, false)).not.toContain("<button");
  });
});

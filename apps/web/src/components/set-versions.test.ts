import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { SetVersionDetail, SetVersionEffect } from "../lib/set-version-api.js";
import { VersionDetail } from "./set-versions.js";

/** 128 BPM and 1:49 long, played as far as 0:50. */
const TRIMMED = {
  position: 0,
  title: "Low Road",
  artist: "Tone",
  bpm: 128,
  keySignature: null,
  durationSeconds: 109,
  source: "local",
  inSeconds: null,
  outSeconds: 50,
};

const sweep = (startSeconds: number) =>
  ({
    itemPosition: 0,
    startSeconds,
    durationSeconds: 15,
    kind: "filter",
    params: { mode: "highpass", from: 0, to: 0.7 },
  }) as unknown as SetVersionEffect;

/** The lines under the version's one track, as they are read. */
function lines(effects: readonly SetVersionEffect[], over: object = {}): string[] {
  const detail = {
    version: { number: 3, name: "Friday", publishedAt: "2026-12-24T20:00:00.000Z", itemCount: 1 },
    items: [{ ...TRIMMED, ...over }],
    transitions: [],
    effects,
    validation: { issues: [], algorithmVersion: 1 },
  } as unknown as SetVersionDetail;
  const markup = renderToStaticMarkup(
    createElement(VersionDetail, { detail, onExport: () => undefined }),
  );
  const list = /<ul aria-label="Effects on Low Road".*?<\/ul>/.exec(markup)![0];
  return [...list.matchAll(/<li\b[^>]*>(.*?)<\/li>/g)].map(([, content]) =>
    content!.replace(/<svg.*?<\/svg>/g, " | ").replace(/<[^>]*>/g, ""),
  );
}

describe("the effects of a published version", () => {
  it("say which are not played, and why", () => {
    expect(lines([sweep(10), sweep(60)])).toEqual([
      "High-pass, closing · 0:10 for 0:15 · 8 bars · 0% to 70%",
      "High-pass, closing · 1:00 for 0:15 · 8 bars · 0% to 70% | Not played: Low Road goes out at 0:50, before this starts",
    ]);
  });

  it("say which are played in part", () => {
    expect(lines([sweep(40)])).toEqual([
      "High-pass, closing · 0:40 for 0:15 · 8 bars · 0% to 70% | Low Road goes out at 0:50, part of the way through this",
    ]);
  });

  it("say nothing more on a track that was played whole", () => {
    expect(lines([sweep(60)], { outSeconds: null })).toEqual([
      "High-pass, closing · 1:00 for 0:15 · 8 bars · 0% to 70%",
    ]);
  });
});

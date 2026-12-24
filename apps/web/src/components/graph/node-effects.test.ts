import { ReactFlowProvider } from "@xyflow/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { SetEffect } from "../../lib/set-effects-api.js";
import type { SongEffect } from "../../lib/song-effects.js";
import { NodeEffects } from "./node-effects.js";

const EFFECTS = [
  {
    id: "fx-1",
    kind: "filter",
    startSeconds: 60,
    durationSeconds: 16,
    params: { mode: "highpass", from: 0, to: 0.7 },
  },
  {
    id: "fx-2",
    kind: "echo",
    startSeconds: 90,
    durationSeconds: 8,
    params: { beats: 0.5, feedback: 0.5, mix: 0.5 },
  },
  {
    id: "fx-3",
    kind: "echo",
    startSeconds: 120,
    durationSeconds: 8,
    params: { beats: 1, feedback: 0.5, mix: 0.5 },
  },
] as unknown as SetEffect[];

/** The effects as the set plays them: all but the ones named. */
const laid = (...cut: string[]): SongEffect[] =>
  EFFECTS.map((effect) => ({
    effect,
    isPlayed: !cut.includes(effect.id),
    heard: effect,
    notes: [],
  }));

const draw = (effects: readonly SongEffect[]) =>
  renderToStaticMarkup(
    createElement(ReactFlowProvider, null, createElement(NodeEffects, { effects })),
  );

describe("the effects on a node", () => {
  it("are a mark for each kind and a count of them all", () => {
    const markup = draw(laid());
    expect(markup.match(/<svg/g)).toHaveLength(2);
    expect(markup.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]*>/g, "")).toBe("3");
  });

  it("are named in full, for a hover and for a screen reader", () => {
    expect(draw(laid())).toContain(
      'aria-label="3 effects: High-pass closing at 1:00, Echo ½ beat at 1:30, Echo 1 beat at 2:00. Open in the timeline"',
    );
  });

  it("strike through a kind that a trim has cut out, and say which is not played", () => {
    const struck = (markup: string) => markup.match(/data-unplayed/g)?.length ?? 0;
    expect(struck(draw(laid()))).toBe(0);
    expect(struck(draw(laid("fx-1")))).toBe(1);
    // One of the two echoes is still heard.
    expect(struck(draw(laid("fx-3")))).toBe(0);
    expect(draw(laid("fx-3"))).toContain(
      'aria-label="3 effects, 1 not played: High-pass closing at 1:00, Echo ½ beat at 1:30, Echo 1 beat at 2:00 (not played). Open in the timeline"',
    );
  });

  it("are nothing at all on a song without any", () => {
    expect(draw([])).toBe("");
  });
});

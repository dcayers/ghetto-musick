import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Artwork } from "./primitives.js";

/**
 * The artwork's box.
 *
 * `Artwork` is a span sized only by an inline `width` and `height`, and its SVG
 * fills that span. An inline box ignores both properties, so wherever the
 * parent was not a flex row the SVG fell back to its 300px default and the
 * thumbnail covered the Set Timeline's cards. The stylesheet is not loaded
 * here, so this pins the two halves the layout depends on rather than a
 * measured size: the root carries the requested size, and it carries a display
 * utility that makes a span honour it.
 */

/** Tailwind display utilities under which `width` and `height` apply. */
const SIZED_DISPLAYS = ["block", "inline-block", "flex", "inline-flex", "grid", "inline-grid"];

function rootAttributes(markup: string): { classes: string[]; style: string } {
  const root = /^<span\b([^>]*)>/.exec(markup);
  if (!root?.[1]) throw new Error(`Artwork did not render a span at its root: ${markup}`);
  const attribute = (name: string) =>
    new RegExp(`\\b${name}="([^"]*)"`).exec(root[1] ?? "")?.[1] ?? "";
  return { classes: attribute("class").split(/\s+/), style: attribute("style") };
}

describe("Artwork", () => {
  it("is a box that honours its size whatever its parent's layout", () => {
    const { classes, style } = rootAttributes(
      renderToStaticMarkup(createElement(Artwork, { seed: "track-1", size: "32px" })),
    );

    expect(style).toContain("width:32px");
    expect(style).toContain("height:32px");
    expect(classes.filter((name) => SIZED_DISPLAYS.includes(name))).toHaveLength(1);
  });

  it("falls back to the artwork token when no size is given", () => {
    const { style } = rootAttributes(
      renderToStaticMarkup(createElement(Artwork, { seed: "track-1" })),
    );

    expect(style).toContain("width:var(--spacing-artwork)");
    expect(style).toContain("height:var(--spacing-artwork)");
  });
});

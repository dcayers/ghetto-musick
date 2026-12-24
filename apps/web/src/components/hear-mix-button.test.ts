import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Audition } from "../lib/playback/audition.js";
import { EMPTY_PLAN } from "../lib/playback/plan.js";
import { HearMixIconButton } from "./hear-mix-button.js";

/**
 * The square button's states. It has no line of text beside it as the
 * inspector's has, so what it would have said has to be in its name.
 */

const MIX: Audition = {
  transitionId: "tx",
  from: "Strobe",
  into: "Opus",
  plan: EMPTY_PLAN,
  startSeconds: 0,
  endSeconds: 10,
  outgoingZeroSeconds: 0,
  inSet: true,
  blocker: null,
  note: null,
};

const draw = (over: { audition?: Audition | null; isHearing?: boolean; about?: string }) =>
  renderToStaticMarkup(
    createElement(HearMixIconButton, {
      audition: over.audition === undefined ? MIX : over.audition,
      isHearing: over.isHearing ?? false,
      onToggle: () => undefined,
      about: over.about,
    }),
  );
const nameOf = (markup: string) => /<button[^>]*aria-label="([^"]*)"/.exec(markup)?.[1];
const isDisabled = (markup: string) => /<button[^>]*\bdisabled=""/.test(markup);

describe("Hear this mix, as an icon", () => {
  it("is named in the inspector's words, and says which mix where there are several", () => {
    expect(nameOf(draw({}))).toBe("Hear this mix");
    expect(nameOf(draw({ isHearing: true }))).toBe("Stop");
    expect(nameOf(draw({ about: "Strobe into Opus" }))).toBe("Hear this mix: Strobe into Opus");
  });

  it("says why it is off, in its name and to a pointer", () => {
    const blocker = "Opus: its file is missing.";
    const markup = draw({ audition: { ...MIX, blocker } });
    expect(isDisabled(markup)).toBe(true);
    expect(nameOf(markup)).toBe(`Hear this mix. ${blocker}`);
    expect(markup).toContain(`title="Hear this mix. ${blocker}"`);
  });

  it("can always be stopped", () => {
    const markup = draw({ audition: null, isHearing: true });
    expect(isDisabled(markup)).toBe(false);
    expect(nameOf(markup)).toBe("Stop");
  });
});

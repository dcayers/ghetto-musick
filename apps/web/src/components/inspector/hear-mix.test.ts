import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Audition } from "../../lib/playback/audition.js";
import { EMPTY_PLAN } from "../../lib/playback/plan.js";
import { HearMixControls } from "./hear-mix.js";

/**
 * The button's states, as they reach the page.
 *
 * What it says before it is pressed is the point: a mix that will be a cut,
 * or that has a song missing, has to say so there and not after.
 */

const MIX: Audition = {
  transitionId: "tx",
  from: "Strobe",
  into: "Opus",
  plan: EMPTY_PLAN,
  startSeconds: 0,
  endSeconds: 10,
  outgoingStartSeconds: 0,
  inSet: true,
  blocker: null,
  note: null,
};

interface Drawn {
  readonly label: string;
  readonly attributes: string;
}

function draw(over: {
  audition?: Audition | null;
  isHearing?: boolean;
  looping?: boolean;
}): { hear: Drawn; loop: Drawn; markup: string } {
  const markup = renderToStaticMarkup(
    createElement(HearMixControls, {
      audition: over.audition === undefined ? MIX : over.audition,
      isHearing: over.isHearing ?? false,
      looping: over.looping ?? false,
      onToggle: () => undefined,
      onLoopingChange: () => undefined,
    }),
  );
  const buttons = [...markup.matchAll(/<button\b([^>]*)>(.*?)<\/button>/g)].map(
    ([, attributes, content]) => ({
      attributes: attributes!,
      label: content!.replace(/<[^>]*>/g, ""),
    }),
  );
  return { hear: buttons[0]!, loop: buttons[1]!, markup };
}

/** The text a control is described by, found the way a screen reader finds it. */
function described({ attributes }: Drawn, markup: string): string | null {
  const id = /aria-describedby="([^"]*)"/.exec(attributes)?.[1];
  if (id === undefined) return null;
  const line = [...markup.matchAll(/<p id="([^"]*)"[^>]*>([^<]*)<\/p>/g)].find(
    (match) => match[1] === id,
  );
  return line?.[2] ?? null;
}

const isDisabled = ({ attributes }: Drawn) => /\bdisabled=""/.test(attributes);

describe("Hear this mix", () => {
  it("offers the mix, with nothing more to say when it plays as planned", () => {
    const { hear, loop, markup } = draw({});
    expect(hear.label).toBe("Hear this mix");
    expect(isDisabled(hear)).toBe(false);
    expect(described(hear, markup)).toBeNull();
    expect(loop.label).toBe("Loop");
    expect(loop.attributes).toContain('aria-pressed="false"');
  });

  it("becomes Stop while the mix is on", () => {
    expect(draw({ isHearing: true }).hear.label).toBe("Stop");
  });

  it("shows that it loops by more than a colour", () => {
    const { loop } = draw({ looping: true });
    expect(loop.attributes).toContain('aria-pressed="true"');
    // Violet is selection, and a setting that is on is not a selection.
    expect(loop.attributes).not.toMatch(/accent/);
    expect(loop.attributes).toMatch(/\bborder-ink\b/);
  });

  it("says what to expect before it is pressed", () => {
    const note = "Plays as a cut: Spotify does not allow its audio to be blended.";
    const { hear, markup } = draw({ audition: { ...MIX, note } });
    expect(isDisabled(hear)).toBe(false);
    expect(described(hear, markup)).toBe(note);
  });

  it("is disabled and says why when neither song can be played", () => {
    const blocker = "Neither song can be played: the demo has no audio files.";
    const { hear, loop, markup } = draw({ audition: { ...MIX, blocker } });
    expect(isDisabled(hear)).toBe(true);
    expect(isDisabled(loop)).toBe(true);
    expect(described(hear, markup)).toBe(blocker);
  });

  it("can always be stopped", () => {
    const { hear } = draw({
      isHearing: true,
      audition: { ...MIX, blocker: "Neither song can be played: Spotify is not connected." },
    });
    expect(hear.label).toBe("Stop");
    expect(isDisabled(hear)).toBe(false);
  });
});

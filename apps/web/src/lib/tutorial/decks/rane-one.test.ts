import { describe, expect, it } from "vitest";

import { resolveDeck } from "../deck-profile.js";
import { RANE_ONE } from "./rane-one.js";

/**
 * The Rane One profile against the MIDI probe it came from.
 *
 * The control map is one file, read by both. The picture is not: the probe
 * builds it in JavaScript (`docs/spikes/midi-probe/layout.js`) and the app
 * carries the same drawing as data. This reaches out of the app into the
 * probe on purpose, so that a control moved on one picture and not the other
 * fails here rather than showing up as a fader lit in the wrong place.
 */

interface SpikeLayout {
  VIEW: unknown;
  PARTS: Record<string, unknown>;
  deckSvg(): string;
}

// Worked out at run time, so neither TypeScript nor Vite tries to pull the probe into the app.
const layoutUrl = new URL("../../../../../../docs/spikes/midi-probe/layout.js", import.meta.url).href;
const spike = (await import(/* @vite-ignore */ layoutUrl)) as SpikeLayout;

describe("the Rane One picture", () => {
  it("has the probe's parts, in the same places", () => {
    expect(RANE_ONE.layout.parts).toEqual(spike.PARTS);
    expect(Object.keys(RANE_ONE.layout.parts)).toEqual(Object.keys(spike.PARTS));
  });

  it("has the probe's frame, panels and captions", () => {
    expect(RANE_ONE.layout.view).toEqual(spike.VIEW);
    const drawn = spike.deckSvg();
    for (const panel of RANE_ONE.layout.panels) {
      expect(drawn).toContain(`<rect class="panel" x="${panel.x}" y="${panel.y}" width="${panel.w}" height="${panel.h}" rx="6"/>`);
      if (panel.title) expect(drawn).toContain(`<text class="panelTitle" x="${panel.titleX}" y="${panel.y + 20}">${panel.title}</text>`);
    }
    for (const caption of RANE_ONE.layout.captions) {
      expect(drawn).toContain(`<text class="lbl caption" x="${caption.x}" y="${caption.y}">${caption.text}</text>`);
    }
    expect(drawn.split('class="panel"').length - 1).toBe(RANE_ONE.layout.panels.length);
    expect(drawn.split('class="lbl caption"').length - 1).toBe(RANE_ONE.layout.captions.length);
  });
});

describe("the Rane One's roles", () => {
  it("are the messages the probe measured", () => {
    const one = resolveDeck(RANE_ONE, "1");
    const two = resolveDeck(RANE_ONE, "2");
    // FINDINGS.md: the platter's tick counter is CC 6 on the deck's own channel.
    expect(one.platter).toMatchObject({ channel: 1, number: 6, part: "deck1.platter" });
    expect(two.platter).toMatchObject({ channel: 2, number: 6, part: "deck2.platter" });
    // The crossfader is CC 8 on channel 16, shared by both decks.
    expect(one.crossfader).toMatchObject({ channel: 16, number: 8 });
    expect(two.crossfader).toEqual(one.crossfader);
    // The channel faders are CC 28 on the deck's channel.
    expect(one.channelFader).toMatchObject({ channel: 1, number: 28 });
    expect(two.channelFader).toMatchObject({ channel: 2, number: 28 });
    // 3,600 ticks a turn: a tenth of a degree each.
    expect(one.ticksPerDegree).toBe(10);
  });

  it("put the silent end of the crossfader on opposite sides for the two decks", () => {
    expect(RANE_ONE.decks.map((deck) => deck.silentEnd)).toEqual([1, 0]);
  });
});

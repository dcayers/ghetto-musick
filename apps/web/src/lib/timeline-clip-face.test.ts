import { describe, expect, it } from "vitest";

import {
  ACROSS_CLIP,
  BUTTONS_CLIP,
  GRIP_WIDTH,
  HEADER_CLIP,
  LENGTH_CLIP,
  MENU_CLIP,
  SPINE_CLIP,
  WRAPPED_CLIP,
  bottomRow,
  clipFace,
  clipGrips,
  gripsBeside,
  roomBeside,
  sourceMark,
} from "./timeline-clip-face.js";

const ROOMY = { before: 400, after: 400 };

describe("how a clip marks a song on Spotify", () => {
  it("has the word wherever the title is beside the number", () => {
    expect(sourceMark(HEADER_CLIP, false).form).toBe("word");
    expect(sourceMark(600, false).form).toBe("word");
  });

  it("has the cloud beside the number on every narrower clip, down to a spine", () => {
    for (const width of [HEADER_CLIP - 1, ACROSS_CLIP, WRAPPED_CLIP, SPINE_CLIP]) {
      expect(sourceMark(width, false)).toEqual({ form: "beside", room: 0 });
      expect(sourceMark(width, true)).toEqual({ form: "beside", room: 0 });
    }
  });

  it("keeps the longer word for a clip with room for it, and tags the cloud before that", () => {
    expect(sourceMark(HEADER_CLIP, true).form).toBe("tag");
    expect(sourceMark(191, true).form).toBe("tag");
    expect(sourceMark(192, true).form).toBe("word");
  });

  it("takes more of the row for the word than for the tag, and most where it says skipped", () => {
    const tag = sourceMark(HEADER_CLIP, true).room;
    const word = sourceMark(HEADER_CLIP, false).room;
    const skipped = sourceMark(300, true).room;
    expect(tag).toBeGreaterThan(0);
    expect(word).toBeGreaterThan(tag);
    expect(skipped).toBeGreaterThan(word);
  });
});

describe("a clip's bottom row", () => {
  it("gives way to the mark: what is on it needs the mark's room as well", () => {
    const { room } = sourceMark(300, true);
    const [before, from] = [LENGTH_CLIP + room - 1, LENGTH_CLIP + room];
    expect(bottomRow(before, true)).toMatchObject({ mark: "word", hasLength: false });
    expect(bottomRow(from, true)).toMatchObject({ mark: "word", hasLength: true });
    // Without a mark there is room for it all along.
    expect(bottomRow(before, null)).toMatchObject({ mark: null, hasLength: true });
    expect(bottomRow(LENGTH_CLIP - 1, null).hasLength).toBe(false);
  });

  it("has the energy before the length, and the length before what it is of", () => {
    for (const isSkipped of [null, false, true]) {
      for (let width = 1; width < 500; width += 1) {
        const { hasEnergy, hasLength, hasWholeLength } = bottomRow(width, isSkipped);
        if (hasLength) expect(hasEnergy).toBe(true);
        if (hasWholeLength) expect(hasLength).toBe(true);
      }
    }
  });
});

describe("what a clip shows at its width", () => {
  it("writes the title across, over lines, down the clip, and then not at all", () => {
    expect(clipFace(300).title).toBe("header");
    expect(clipFace(HEADER_CLIP).title).toBe("header");
    expect(clipFace(HEADER_CLIP - 1).title).toBe("line");
    expect(clipFace(ACROSS_CLIP - 1).title).toBe("wrapped");
    expect(clipFace(WRAPPED_CLIP - 1).title).toBe("spine");
    expect(clipFace(SPINE_CLIP - 1).title).toBe("none");
  });

  it("still names a song at the width twenty of them have in one window", () => {
    expect(clipFace(40)).toEqual({
      title: "spine",
      hasReadings: true,
      hasMenu: false,
      hasButtons: false,
    });
  });

  it("gives a clip a button of its own only where the title is written across", () => {
    for (let width = 1; width < 400; width += 1) {
      const { title, hasMenu, hasButtons } = clipFace(width);
      if (hasMenu) expect(["header", "line"]).toContain(title);
      // Removing the song is never the only button, or the first to appear.
      if (hasButtons) expect(hasMenu).toBe(true);
    }
    expect(clipFace(MENU_CLIP).hasButtons).toBe(false);
    expect(clipFace(BUTTONS_CLIP).hasButtons).toBe(true);
  });
});

describe("a clip's grips", () => {
  it("are inside its edges, with somewhere to press between them", () => {
    for (let width = 28; width < 400; width += 1) {
      const { start, end, isBeside } = clipGrips(width, { before: 0, after: 0 });
      expect(isBeside).toBe(false);
      expect(start!.x).toBe(0);
      expect(end!.x + end!.width).toBe(width);
      expect(end!.x - start!.width).toBeGreaterThanOrEqual(16);
    }
  });

  it("are beside a clip too narrow to hold them", () => {
    expect(clipGrips(20, ROOMY)).toEqual({
      start: { x: -GRIP_WIDTH, width: GRIP_WIDTH },
      end: { x: 20, width: GRIP_WIDTH },
      isBeside: true,
    });
  });

  it("take only what is free, and are left out where that is too little to hold", () => {
    expect(gripsBeside(20, { before: 5.8, after: 3 })).toEqual({
      start: { x: -5, width: 5 },
      end: null,
    });
    expect(gripsBeside(20, { before: 0, after: 0 })).toEqual({ start: null, end: null });
  });
});

describe("the room beside a clip", () => {
  it("runs to the next one on its own lane, whatever is on the other", () => {
    expect(
      roomBeside([
        { x: 0, width: 40, lane: "a" },
        { x: 30, width: 40, lane: "b" },
        { x: 60, width: 40, lane: "a" },
      ]),
    ).toEqual([
      { before: Infinity, after: 20 },
      { before: Infinity, after: Infinity },
      { before: 20, after: Infinity },
    ]);
  });

  it("is none between two that meet, or that lie over each other", () => {
    const [first, second, third] = roomBeside([
      { x: 0, width: 40, lane: "a0" },
      { x: 40, width: 26, lane: "a0" },
      { x: 50, width: 26, lane: "a0" },
    ]);
    expect(first!.after).toBe(0);
    expect(second).toEqual({ before: 0, after: 0 });
    expect(third!.before).toBe(0);
  });
});

import { describe, expect, it } from "vitest";

import {
  CLEARANCE,
  COLUMN_PITCH,
  NODE,
  ROW_GAP,
  blockSize,
  chromePadding,
  fallbackCentre,
  gridColumns,
  isVisible,
  layoutPlacement,
  mixPlacements,
  type Point,
  type Rect,
  type VisibleArea,
} from "./placement-layout.js";

function collides(a: Point, b: Point): boolean {
  return (
    a.x < b.x + NODE.width &&
    a.x + NODE.width > b.x &&
    a.y < b.y + NODE.height &&
    a.y + NODE.height > b.y
  );
}

describe("gridColumns", () => {
  it("keeps up to four in one row", () => {
    expect([1, 2, 3, 4].map(gridColumns)).toEqual([1, 2, 3, 4]);
  });

  it("makes twelve a block four wide and three deep", () => {
    expect(gridColumns(12)).toBe(4);
    expect(Math.ceil(12 / gridColumns(12))).toBe(3);
  });

  it("keeps a large batch wider than tall", () => {
    for (const count of [20, 50, 200]) {
      const size = blockSize(count, NODE);
      expect(size.width).toBeGreaterThan(size.height);
    }
  });
});

describe("layoutPlacement", () => {
  it("centres the block on the point it is given", () => {
    const centre = { x: 1000, y: 500 };
    const positions = layoutPlacement({ count: 12, centre, occupied: [], node: NODE });

    const left = Math.min(...positions.map((p) => p.x));
    const right = Math.max(...positions.map((p) => p.x + NODE.width));
    const top = Math.min(...positions.map((p) => p.y));
    const bottom = Math.max(...positions.map((p) => p.y + NODE.height));
    expect(Math.abs((left + right) / 2 - centre.x)).toBeLessThanOrEqual(1);
    expect(Math.abs((top + bottom) / 2 - centre.y)).toBeLessThanOrEqual(1);
  });

  it("lays tracks out in reading order on a regular grid, never stacked", () => {
    const positions = layoutPlacement({
      count: 6,
      centre: { x: 0, y: 0 },
      occupied: [],
      node: NODE,
    });

    // Six is two rows of three.
    expect(positions[1]!.x - positions[0]!.x).toBe(COLUMN_PITCH);
    expect(positions[1]!.y).toBe(positions[0]!.y);
    expect(positions[3]!.x).toBe(positions[0]!.x);
    expect(positions[3]!.y - positions[0]!.y).toBe(NODE.height + ROW_GAP);

    for (const [index, a] of positions.entries()) {
      for (const b of positions.slice(index + 1)) expect(collides(a, b)).toBe(false);
    }
  });

  it("moves the whole block clear of nodes already under the centre", () => {
    const centre = { x: 0, y: 0 };
    const occupied = [
      { x: -120, y: -52 },
      { x: 200, y: -52 },
      { x: -440, y: 100 },
    ];
    const positions = layoutPlacement({ count: 4, centre, occupied, node: NODE });

    for (const placed of positions) {
      for (const other of occupied) expect(collides(placed, other)).toBe(false);
    }
    // Still one row: the block moves, it does not break up.
    expect(new Set(positions.map((p) => p.y)).size).toBe(1);
  });

  it("keeps a clearance from existing nodes, not just a non-overlap", () => {
    const occupied = [{ x: -120, y: -52 }];
    const [placed] = layoutPlacement({ count: 1, centre: { x: 0, y: 0 }, occupied, node: NODE });

    const other = occupied[0]!;
    const gapX = Math.max(other.x - (placed!.x + NODE.width), placed!.x - (other.x + NODE.width));
    const gapY = Math.max(other.y - (placed!.y + NODE.height), placed!.y - (other.y + NODE.height));
    expect(Math.max(gapX, gapY)).toBeGreaterThanOrEqual(CLEARANCE);
  });

  it("prefers the nearest free spot, below before above", () => {
    const occupied = [{ x: -120, y: -52 }];
    const [placed] = layoutPlacement({ count: 1, centre: { x: 0, y: 0 }, occupied, node: NODE });
    expect(placed).toEqual({ x: -120, y: -52 + NODE.height + ROW_GAP });
  });

  it("falls back to the right of everything when nothing near is free", () => {
    // A wall of nodes far wider than the search reaches.
    const occupied: Point[] = [];
    for (let column = -40; column <= 40; column += 1) {
      for (let row = -20; row <= 20; row += 1) {
        occupied.push({ x: column * 260, y: row * 110 });
      }
    }
    const positions = layoutPlacement({ count: 3, centre: { x: 0, y: 0 }, occupied, node: NODE });

    const rightmost = Math.max(...occupied.map((p) => p.x + NODE.width));
    expect(Math.min(...positions.map((p) => p.x))).toBeGreaterThan(rightmost);
    for (const placed of positions) {
      for (const other of occupied) expect(collides(placed, other)).toBe(false);
    }
  });

  it("is deterministic", () => {
    const input = {
      count: 9,
      centre: { x: 37, y: -12 },
      occupied: [{ x: 0, y: 0 }],
      node: NODE,
    };
    expect(layoutPlacement(input)).toEqual(layoutPlacement(input));
  });

  it("returns nothing for nothing", () => {
    expect(layoutPlacement({ count: 0, centre: { x: 0, y: 0 }, occupied: [], node: NODE })).toEqual(
      [],
    );
  });
});

/**
 * A canvas at 100% with its origin at the top-left corner, so screen pixels
 * and flow units agree, wearing the app's chrome: the minimap in the
 * bottom-left corner, the tool rail down the left, the zoom cluster and the
 * framing buttons top right. Edge inset and chrome gap as the canvas applies
 * them.
 */
const GAP = 12;
function chrome(width: number, height: number): Rect[] {
  return [
    { x: 15, y: height - 115, width: 150, height: 100 }, // minimap
    { x: 12, y: 12, width: 40, height: 190 }, // tool rail
    { x: width - 212, y: 12, width: 200, height: 36 }, // zoom cluster
    { x: width - 132, y: 60, width: 120, height: 32 }, // framing buttons
  ];
}
function canvasView(width: number, height: number): VisibleArea {
  return {
    bounds: { x: GAP, y: GAP, width: width - GAP * 2, height: height - GAP * 2 },
    covered: chrome(width, height).map((rect) => ({
      x: rect.x - GAP,
      y: rect.y - GAP,
      width: rect.width + GAP * 2,
      height: rect.height + GAP * 2,
    })),
  };
}
const MINIMAP = (height: number): Rect => chrome(0, height)[0]!;

function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}
const asRect = (point: Point): Rect => ({ ...point, ...NODE });

describe("layoutPlacement on a visible canvas", () => {
  it("lands where it would anyway when the middle of the canvas is free", () => {
    const visible = canvasView(1000, 600);
    const centre = { x: 500, y: 300 };
    expect(layoutPlacement({ count: 3, centre, occupied: [], node: NODE, visible })).toEqual(
      layoutPlacement({ count: 3, centre, occupied: [], node: NODE }),
    );
  });

  it("does not step down under the minimap on a short canvas", () => {
    // The bug: the middle is taken, the nearest free grid spot is a row down,
    // and on a short canvas a row down is under the minimap.
    const visible = canvasView(1000, 360);
    const centre = { x: 500, y: 180 };
    const occupied = [{ x: 380, y: 128 }];
    const blind = layoutPlacement({ count: 1, centre, occupied, node: NODE });
    expect(isVisible(asRect(blind[0]!), visible)).toBe(false);

    const [placed] = layoutPlacement({ count: 1, centre, occupied, node: NODE, visible });
    expect(isVisible(asRect(placed!), visible)).toBe(true);
    expect(intersects(asRect(placed!), MINIMAP(360))).toBe(false);
    expect(collides(placed!, occupied[0]!)).toBe(false);
  });

  it("finds a visible gap between grid steps when no whole step is free", () => {
    // Narrow and short: every whole column or row from the centre is off
    // screen or under chrome, but a part-step to one side is clear.
    const visible = canvasView(640, 420);
    const centre = { x: 320, y: 210 };
    const occupied = [{ x: 260, y: 158 }];
    const [placed] = layoutPlacement({ count: 1, centre, occupied, node: NODE, visible });

    expect(isVisible(asRect(placed!), visible)).toBe(true);
    expect(collides(placed!, occupied[0]!)).toBe(false);
    expect((placed!.x - 260) % COLUMN_PITCH).not.toBe(0);
  });

  it("keeps a whole block visible and clear of every piece of chrome", () => {
    const visible = canvasView(1200, 520);
    const occupied = [
      { x: 480, y: 208 },
      { x: 160, y: 208 },
    ];
    const positions = layoutPlacement({
      count: 3,
      centre: { x: 600, y: 260 },
      occupied,
      node: NODE,
      visible,
    });
    for (const placed of positions) {
      expect(isVisible(asRect(placed), visible)).toBe(true);
      for (const other of occupied) expect(collides(placed, other)).toBe(false);
    }
  });

  it("falls back to the nearest free spot when nothing on screen is", () => {
    // Twelve tracks cannot fit a 500px canvas at 100%: it lands as it
    // would without a view, and the canvas moves the camera to it.
    const visible = canvasView(500, 300);
    const input = { count: 12, centre: { x: 250, y: 150 }, occupied: [], node: NODE };
    expect(layoutPlacement({ ...input, visible })).toEqual(layoutPlacement(input));
  });

  it("is deterministic", () => {
    const input = {
      count: 2,
      centre: { x: 500, y: 180 },
      occupied: [{ x: 380, y: 128 }],
      node: NODE,
      visible: canvasView(1000, 360),
    };
    expect(layoutPlacement(input)).toEqual(layoutPlacement(input));
  });
});

describe("chromePadding", () => {
  it("clears each piece of chrome along its cheaper axis", () => {
    const canvas = { width: 1000, height: 600 };
    const [minimap, rail, zoom, framing] = chrome(canvas.width, canvas.height);

    // The minimap is shallower than wide, so it lifts the bottom edge.
    expect(chromePadding(canvas, [minimap!], 8)).toEqual({
      top: 8,
      right: 8,
      bottom: 115 + 8,
      left: 8,
    });
    // The rail is narrower than tall, so it pushes the left edge in.
    expect(chromePadding(canvas, [rail!], 8).left).toBe(52 + 8);
    // The top-right cluster and the buttons under it lower the top edge.
    expect(chromePadding(canvas, [zoom!, framing!], 8).top).toBe(92 + 8);
  });

  it("is just the base with no chrome", () => {
    expect(chromePadding({ width: 800, height: 600 }, [], 24)).toEqual({
      top: 24,
      right: 24,
      bottom: 24,
      left: 24,
    });
  });
});

describe("fallbackCentre", () => {
  it("aims at the middle of what is placed", () => {
    expect(
      fallbackCentre(
        [
          { x: 0, y: 0 },
          { x: 640, y: 200 },
        ],
        NODE,
      ),
    ).toEqual({ x: 320 + NODE.width / 2, y: 100 + NODE.height / 2 });
  });

  it("starts an empty canvas at the origin", () => {
    expect(fallbackCentre([], NODE)).toEqual({ x: NODE.width / 2, y: NODE.height / 2 });
  });
});

describe("mixPlacements", () => {
  const mix = { sourceTrackId: "from", targetTrackId: "to" };
  const at = (trackId: string, x: number, y: number) => ({ trackId, x, y });

  it("puts a song one column on from the song it comes out of, or before the one it leads into", () => {
    expect(mixPlacements(mix, [at("from", 100, 40)])).toEqual([at("to", 100 + COLUMN_PITCH, 40)]);
    expect(mixPlacements(mix, [at("to", 100, 40)])).toEqual([at("from", 100 - COLUMN_PITCH, 40)]);
  });

  it("keeps clear of every other node, and stays in the next row when it can", () => {
    const nodes = [at("from", 0, 0), at("other", COLUMN_PITCH, 0)];
    const [song] = mixPlacements(mix, nodes);
    expect(song).toEqual(at("to", COLUMN_PITCH, NODE.height + ROW_GAP));

    const crowd = Array.from({ length: 60 }, (_, index) =>
      at(`n${index}`, (index % 10) * 260 - 1000, Math.floor(index / 10) * 120 - 300),
    );
    const [squeezed] = mixPlacements(mix, [at("from", 0, 0), ...crowd]);
    expect(crowd.some((node) => collides(node, squeezed!))).toBe(false);
  });

  it("puts two missing songs side by side in the order they are played", () => {
    expect(mixPlacements(mix, [])).toEqual([at("from", -160, 0), at("to", 160, 0)]);

    const nodes = [at("other", 0, 0), at("another", COLUMN_PITCH, 0)];
    const [from, to] = mixPlacements(mix, nodes);
    expect([to!.x - from!.x, to!.y - from!.y]).toEqual([COLUMN_PITCH, 0]);
    expect(nodes.some((node) => collides(node, from!) || collides(node, to!))).toBe(false);
  });

  it("has nothing to place when both are there", () => {
    expect(mixPlacements(mix, [at("from", 0, 0), at("to", 900, 900)])).toEqual([]);
  });
});

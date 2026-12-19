import { describe, expect, it } from "vitest";

import {
  CLEARANCE,
  COLUMN_PITCH,
  ROW_GAP,
  blockSize,
  fallbackCentre,
  gridColumns,
  layoutPlacement,
  type Point,
} from "./placement-layout.js";

const NODE = { width: 240, height: 104 };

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

/**
 * Where a batch of tracks lands on the canvas.
 *
 * A grid in reading order, centred on a point (the middle of what the DJ is
 * looking at), and moved as one block to the nearest spot where it covers no
 * node already there. The block is kept whole rather than threaded between
 * existing nodes: twelve tracks scattered into the gaps of a crowded graph
 * would be twelve things to find, where one block is one.
 *
 * Pure and deterministic, so the same selection over the same canvas always
 * lands in the same place, and the rules can be asserted without a canvas.
 */

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

/**
 * Horizontal distance between columns, left edge to left edge.
 *
 * The authored layout's column spacing, the same 320px a single double-click
 * steps right by, so a placed block reads as part of the same canvas.
 */
export const COLUMN_PITCH = 320;

/** Vertical gap between rows. A row reads as a row, not as a stack. */
export const ROW_GAP = 40;

/** Free space kept between the block and any node already on the canvas. */
export const CLEARANCE = 32;

/** How far the search walks, in grid steps, before giving up on "near". */
const MAX_RING = 8;

/**
 * Columns for a batch of `count`.
 *
 * Up to four sit in one row, read left to right like the set they may become.
 * Past that the block is kept a little wider than tall — twelve is four by
 * three — because the canvas is landscape and a tall block would push most of
 * it out of view.
 */
export function gridColumns(count: number): number {
  if (count <= 0) return 0;
  if (count <= 4) return count;
  return Math.ceil(Math.sqrt((count * 4) / 3));
}

/** The block's footprint for `count` nodes of `node` size. */
export function blockSize(count: number, node: Size): Size {
  const columns = gridColumns(count);
  if (columns === 0) return { width: 0, height: 0 };
  const rows = Math.ceil(count / columns);
  return {
    width: (columns - 1) * Math.max(COLUMN_PITCH, node.width + CLEARANCE) + node.width,
    height: (rows - 1) * (node.height + ROW_GAP) + node.height,
  };
}

/** Top-left corners of a grid of `count` starting at `origin`, row by row. */
export function gridPositions(count: number, origin: Point, node: Size): Point[] {
  const columns = gridColumns(count);
  const pitchX = Math.max(COLUMN_PITCH, node.width + CLEARANCE);
  const pitchY = node.height + ROW_GAP;
  return Array.from({ length: count }, (_, index) => ({
    x: Math.round(origin.x + (index % columns) * pitchX),
    y: Math.round(origin.y + Math.floor(index / columns) * pitchY),
  }));
}

/**
 * The offsets to try, nearest first.
 *
 * Steps are whole grid pitches, so the block moves by a column or a row at a
 * time and stays aligned with itself. Ties on distance prefer below, then
 * right: the canvas grows down and to the right, and that is where a DJ looks
 * for something new.
 */
function candidateOffsets(step: Size): Point[] {
  const offsets: Array<Point & { distance: number }> = [];
  for (let row = -MAX_RING; row <= MAX_RING; row += 1) {
    for (let column = -MAX_RING; column <= MAX_RING; column += 1) {
      const x = column * step.width;
      const y = row * step.height;
      offsets.push({ x, y, distance: Math.hypot(x, y) });
    }
  }
  return offsets
    .sort((a, b) => a.distance - b.distance || b.y - a.y || b.x - a.x)
    .map(({ x, y }) => ({ x, y }));
}

function overlaps(
  origin: Point,
  block: Size,
  occupied: readonly Point[],
  node: Size,
): boolean {
  const left = origin.x - CLEARANCE;
  const top = origin.y - CLEARANCE;
  const right = origin.x + block.width + CLEARANCE;
  const bottom = origin.y + block.height + CLEARANCE;
  return occupied.some(
    (other) =>
      other.x < right &&
      other.x + node.width > left &&
      other.y < bottom &&
      other.y + node.height > top,
  );
}

/**
 * The centre to aim for when there is no viewport to centre on — the library
 * is open but the canvas is not mounted. The middle of what is already
 * placed, so the search lands the block beside it; the origin on an empty
 * canvas.
 */
export function fallbackCentre(occupied: readonly Point[], node: Size): Point {
  if (occupied.length === 0) return { x: node.width / 2, y: node.height / 2 };
  const sum = occupied.reduce(
    (total, point) => ({ x: total.x + point.x, y: total.y + point.y }),
    { x: 0, y: 0 },
  );
  return {
    x: sum.x / occupied.length + node.width / 2,
    y: sum.y / occupied.length + node.height / 2,
  };
}

/**
 * Positions for `count` new nodes.
 *
 * `centre` is in flow coordinates; `occupied` are the top-left corners of the
 * nodes already on the canvas. Returns top-left corners in reading order, so
 * the first selected track is top left.
 */
export function layoutPlacement({
  count,
  centre,
  occupied,
  node,
}: {
  count: number;
  centre: Point;
  occupied: readonly Point[];
  node: Size;
}): Point[] {
  if (count <= 0) return [];

  const block = blockSize(count, node);
  const start = {
    x: Math.round(centre.x - block.width / 2),
    y: Math.round(centre.y - block.height / 2),
  };
  const step = {
    width: Math.max(COLUMN_PITCH, node.width + CLEARANCE),
    height: node.height + ROW_GAP,
  };

  for (const offset of candidateOffsets(step)) {
    const origin = { x: start.x + offset.x, y: start.y + offset.y };
    if (!overlaps(origin, block, occupied, node)) return gridPositions(count, origin, node);
  }

  // Nothing near is free. To the right of everything always is: every node's
  // right edge is left of this by at least the clearance.
  const right = Math.max(...occupied.map((point) => point.x + node.width));
  return gridPositions(count, { x: right + step.width - node.width, y: start.y }, node);
}

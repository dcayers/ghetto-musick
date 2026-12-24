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

export interface Rect extends Point, Size {}

/** The size every node is drawn at, in flow units. */
export const NODE: Size = { width: 240, height: 104 };

/**
 * What the DJ can actually see of the canvas, in flow coordinates.
 *
 * The canvas's rectangle is not all visible: the minimap, the tool rail, the
 * zoom cluster and the legend float over its corners, and a node drawn under
 * one of them can be neither seen nor clicked. `bounds` is the on-screen
 * rectangle (already inset from the canvas's edges); `covered` are the parts
 * of it that chrome sits over (already grown by a gap).
 */
export interface VisibleArea {
  readonly bounds: Rect;
  readonly covered: readonly Rect[];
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
 * The most lattice points the in-view search tries along one axis.
 *
 * Zoomed far out the visible area is tens of thousands of flow units wide; a
 * fixed step would mean tens of thousands of candidates, each checked against
 * every node. A capped count keeps a place on a thousand-node canvas instant.
 */
const MAX_FINE_STEPS = 48;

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
function candidateOffsets(step: Size, rings: Size = { width: MAX_RING, height: MAX_RING }): Point[] {
  const offsets: Array<Point & { distance: number }> = [];
  for (let row = -rings.height; row <= rings.height; row += 1) {
    for (let column = -rings.width; column <= rings.width; column += 1) {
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

function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

/** Whether `area` is wholly on screen and under no chrome. */
export function isVisible(area: Rect, visible: VisibleArea): boolean {
  const { bounds } = visible;
  if (
    area.x < bounds.x ||
    area.y < bounds.y ||
    area.x + area.width > bounds.x + bounds.width ||
    area.y + area.height > bounds.y + bounds.height
  ) {
    return false;
  }
  return !visible.covered.some((rect) => intersects(area, rect));
}

/**
 * A finer search, over just what is on screen.
 *
 * The grid-pitch search can step straight over the one free, visible spot on
 * a short canvas — a row down from the centre is already under the minimap.
 * This walks a lattice a quarter of a column and half a row apart (coarser
 * when zoomed far out, see `MAX_FINE_STEPS`), wide enough to reach every
 * corner of the visible area from the start point.
 */
function fineOffsets(step: Size, start: Point, block: Size, bounds: Rect): Point[] {
  const fine = {
    width: Math.max(step.width / 4, bounds.width / MAX_FINE_STEPS),
    height: Math.max(step.height / 2, bounds.height / MAX_FINE_STEPS),
  };
  // Steps from the start to the farther of the two places the block can sit
  // flush against an edge: past that, it would hang off the screen.
  const reach = (near: number, far: number, size: number) =>
    Math.max(0, Math.ceil(Math.max(Math.abs(near), Math.abs(far)) / size));
  const rings = {
    width: reach(bounds.x - start.x, bounds.x + bounds.width - block.width - start.x, fine.width),
    height: reach(bounds.y - start.y, bounds.y + bounds.height - block.height - start.y, fine.height),
  };
  return candidateOffsets(fine, rings);
}

/**
 * The padding, in screen pixels, that keeps a framed node out from under the
 * canvas's chrome.
 *
 * Each piece of chrome hugs a corner or an edge. It is cleared along whichever
 * axis costs less: the minimap in the bottom-left corner is shallower than it
 * is wide, so it pushes the bottom edge up; the tool rail down the left side
 * is narrower than it is tall, so it pushes the left edge in. `covered` is in
 * the canvas's own pixels, its top-left corner at 0,0.
 */
export function chromePadding(
  canvas: Size,
  covered: readonly Rect[],
  base: number,
): { top: number; right: number; bottom: number; left: number } {
  const padding = { top: base, right: base, bottom: base, left: base };
  for (const rect of covered) {
    const fromLeft = rect.x + rect.width;
    const fromRight = canvas.width - rect.x;
    const fromTop = rect.y + rect.height;
    const fromBottom = canvas.height - rect.y;
    const horizontal = Math.min(fromLeft, fromRight);
    const vertical = Math.min(fromTop, fromBottom);
    if (horizontal < vertical) {
      if (fromLeft <= fromRight) padding.left = Math.max(padding.left, fromLeft + base);
      else padding.right = Math.max(padding.right, fromRight + base);
    } else if (fromTop <= fromBottom) {
      padding.top = Math.max(padding.top, fromTop + base);
    } else {
      padding.bottom = Math.max(padding.bottom, fromBottom + base);
    }
  }
  return padding;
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
 *
 * With `visible`, the block lands on screen and clear of the canvas's chrome
 * whenever there is room: first by whole grid steps, then by a finer walk of
 * what is on screen. Only when nothing visible is free does it fall back to
 * the nearest free spot anywhere, and the caller brings that into view.
 */
export function layoutPlacement({
  count,
  centre,
  occupied,
  node,
  visible = null,
}: {
  count: number;
  centre: Point;
  occupied: readonly Point[];
  node: Size;
  visible?: VisibleArea | null;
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

  if (visible !== null) {
    const searches = [candidateOffsets(step), fineOffsets(step, start, block, visible.bounds)];
    for (const offsets of searches) {
      for (const offset of offsets) {
        const origin = { x: Math.round(start.x + offset.x), y: Math.round(start.y + offset.y) };
        if (isVisible({ ...origin, ...block }, visible) && !overlaps(origin, block, occupied, node)) {
          return gridPositions(count, origin, node);
        }
      }
    }
  }

  for (const offset of candidateOffsets(step)) {
    const origin = { x: start.x + offset.x, y: start.y + offset.y };
    if (!overlaps(origin, block, occupied, node)) return gridPositions(count, origin, node);
  }

  // Nothing near is free. To the right of everything always is: every node's
  // right edge is left of this by at least the clearance.
  const right = Math.max(...occupied.map((point) => point.x + node.width));
  return gridPositions(count, { x: right + step.width - node.width, y: start.y }, node);
}

/**
 * Where the songs of a mix go when they are not on the canvas.
 *
 * A mix reads left to right, so a song goes one column to the right of the
 * song it comes out of, or to the left of the one it leads into, and from
 * there to the nearest free spot. With neither song placed the two go side by
 * side, by what is already there. Empty when both are placed.
 */
export function mixPlacements(
  mix: { readonly sourceTrackId: string; readonly targetTrackId: string },
  nodes: readonly (Point & { readonly trackId: string })[],
): readonly (Point & { readonly trackId: string })[] {
  const [source, target] = [mix.sourceTrackId, mix.targetTrackId].map((trackId) =>
    nodes.find((node) => node.trackId === trackId),
  );
  if (source !== undefined && target !== undefined) return [];

  const beside = source ?? target;
  const centre =
    beside === undefined
      ? fallbackCentre(nodes, NODE)
      : {
          x: beside.x + (source === undefined ? -COLUMN_PITCH : COLUMN_PITCH) + NODE.width / 2,
          y: beside.y + NODE.height / 2,
        };
  const missing = [
    ...(source === undefined ? [mix.sourceTrackId] : []),
    ...(target === undefined ? [mix.targetTrackId] : []),
  ];
  const positions = layoutPlacement({ count: missing.length, centre, occupied: nodes, node: NODE });
  return missing.map((trackId, index) => ({ trackId, ...positions[index]! }));
}

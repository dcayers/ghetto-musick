import type { Ref } from "react";

import type { OverlayHost } from "../../lib/tutorial/lesson-overlay.js";
import type { FaderCal } from "../../lib/tutorial/scratch-engine.js";

/**
 * The crossfader drawn large: the fader hand moves too little to follow on
 * the whole picture. The two blocks that move are placed every frame by
 * `moveCloseUp`, outside React, like the rest of a lesson's picture.
 */

const ZOOM = { left: 30, right: 470, y: 38 };
const zoomX = (value: number) => ZOOM.left + value * (ZOOM.right - ZOOM.left);

type Host = Pick<OverlayHost, "resolved" | "drawn">;

/** Place the example's fader, and the player's once it has moved. Both are along the crossfader's own scale. */
export function moveCloseUp(host: Host, example: SVGRectElement | null, mine: SVGRectElement | null, exampleAt: number, mineAt: number | null) {
  const { part } = host.resolved.crossfader;
  example?.setAttribute("x", String(zoomX(host.drawn(part, exampleAt)) - 6));
  if (mineAt === null) return;
  mine?.setAttribute("x", String(zoomX(host.drawn(part, mineAt)) - 4));
  mine?.setAttribute("visibility", "visible");
}

export function CrossfaderCloseUp({
  host,
  cal,
  example,
  mine,
}: {
  host: Host;
  cal: FaderCal;
  example: Ref<SVGRectElement>;
  mine: Ref<SVGRectElement>;
}) {
  const { crossfader, deck } = host.resolved;
  const cut = zoomX(host.drawn(crossfader.part, cal.closedEnd === 1 ? 1 - cal.cutIn : cal.cutIn));
  const silentEnd = host.drawn(crossfader.part, cal.closedEnd);
  const silentFrom = Math.min(cut, zoomX(silentEnd));
  const silentTo = Math.max(cut, zoomX(silentEnd));
  return (
    <div className="lesson-closeup mt-2">
      <svg
        viewBox="0 0 500 70"
        role="img"
        aria-label={`The crossfader, close up: where deck ${deck.label} is silent, where its sound starts, the example's fader and yours`}
      >
        <text x={ZOOM.left} y={14}>
          CROSSFADER, CLOSE UP
        </text>
        <rect className="silent" x={silentFrom} y={ZOOM.y - 14} width={silentTo - silentFrom} height={28} rx={3} />
        <line className="slot" x1={ZOOM.left} y1={ZOOM.y} x2={ZOOM.right} y2={ZOOM.y} />
        <line className="lesson-cut-in" x1={cut} y1={ZOOM.y - 18} x2={cut} y2={ZOOM.y + 18} />
        <text x={cut} y={66} textAnchor={silentEnd === 1 ? "end" : "start"}>
          deck {deck.label} silent past here
        </text>
        <rect ref={example} className="lesson-fader-example" x={0} y={ZOOM.y - 14} width={12} height={28} rx={2} />
        <rect ref={mine} className="lesson-fader-you" x={0} y={ZOOM.y - 11} width={8} height={22} rx={2} visibility="hidden" />
      </svg>
    </div>
  );
}

import {
  memo,
  useContext,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";

import { InView } from "./in-view.js";
import { FRAME_PART, type useOverview } from "./use-overview.js";
import { OverviewMarks } from "../playback-marks.js";
import { cx } from "../primitives.js";
import type { TimelineClip, TimeScale } from "../../lib/timeline-lanes.js";
import type { TimelineLayout } from "../../lib/timeline-layout.js";
import { frameBox, shownWords, stretchShown, withinSet } from "../../lib/timeline-overview.js";
import type { Stretch } from "../../lib/timeline-zoom.js";
import { usePlayback } from "../../state/playback.js";
import { useTimelineEditor } from "../../state/timeline-editor.js";

/** Marks the strip, whose Home and End are its own and not the cursor's. */
const OWN_KEYS = { "data-overview": "" } as const;

/** Of the strip, in pixels from its top: a deck, the mixes, the other deck, the loop. */
const DECK_HEIGHT = 8;
const TOP = { a: 4, mixes: 13, b: 17, loop: 27 } as const;
const MIX_HEIGHT = 3;
const LOOP_HEIGHT = 3;
const HEIGHT = 32;

/** How much of the strip on each side of the frame takes hold of its end. */
const GRIP_WIDTH = 10;

/** A mix that is planned. */
export type OverviewMix = Stretch & { readonly position: number };

/**
 * The whole set on one strip, over the ruler, whenever the lanes below show
 * only a part of it: its songs on their two decks, its mixes, its loop, the
 * cursor and the playhead, and a frame round what the lanes are showing.
 *
 * The frame goes along with every frame of a scroll, and it is all that does.
 * The songs are drawn when the set changes, and what plays when it has moved by
 * a pixel of the strip.
 */
export function SetOverview({
  overview,
  layout,
  clips,
  mixes,
  scale,
  width,
  viewportPx,
  lanesPxPerSecond,
  gutter,
  pad,
  isSet,
  moved,
  rulerRef,
}: {
  overview: ReturnType<typeof useOverview>;
  layout: TimelineLayout;
  clips: readonly TimelineClip[];
  mixes: readonly OverviewMix[];
  /** The strip's own scale, which has all of the set in its width. */
  scale: TimeScale;
  width: number;
  /** How much of the lanes the window has room for, in pixels. */
  viewportPx: number;
  lanesPxPerSecond: number;
  /** The width of the lanes' names, which it is level with. */
  gutter: number;
  /** The room on each side of the lanes, and so of the strip. */
  pad: number;
  /** False for a lone pair, which has no cursor and no loop. */
  isSet: boolean;
  /** Where the music at a moment goes under the edit in hand. */
  moved: ((seconds: number) => number) | undefined;
  /** What to give the keyboard to when the strip goes away with it. */
  rulerRef: RefObject<HTMLElement | null>;
}) {
  return (
    <div data-testid="set-overview" className="border-border-quiet flex shrink-0 border-b">
      <span
        aria-hidden="true"
        className="border-border-quiet text-ink-muted flex shrink-0 items-center justify-end border-r pr-1.5 text-meta font-medium"
        style={{ width: gutter }}
      >
        {isSet ? "Set" : "Pair"}
      </span>
      <Strip
        overview={overview}
        layout={layout}
        scale={scale}
        width={width}
        viewportPx={viewportPx}
        lanesPxPerSecond={lanesPxPerSecond}
        gutter={gutter}
        pad={pad}
        rulerRef={rulerRef}
      >
        <Songs clips={clips} mixes={mixes} scale={scale} />
        {isSet && <Loop scale={scale} moved={moved} />}
        {isSet && <OverviewMarks scale={scale} moved={moved} />}
      </Strip>
    </div>
  );
}

function Strip({
  overview,
  layout,
  scale,
  width,
  viewportPx,
  lanesPxPerSecond,
  gutter,
  pad,
  rulerRef,
  children,
}: Pick<
  Parameters<typeof SetOverview>[0],
  | "overview"
  | "layout"
  | "scale"
  | "width"
  | "viewportPx"
  | "lanesPxPerSecond"
  | "gutter"
  | "pad"
  | "rulerRef"
> & {
  children: ReactNode;
}) {
  const view = useContext(InView);
  const { from } = useSyncExternalStore(view.subscribe, view.get);
  const shown = stretchShown(from + gutter, viewportPx, lanesPxPerSecond);
  const seen = withinSet(shown, layout.totalSeconds);

  const ref = useRef<HTMLDivElement>(null);
  // It goes when all of the set is in the window, which a key can do that was
  // pressed on it. The ruler is next, and goes along the set by the same keys.
  useLayoutEffect(() => {
    const strip = ref.current;
    return () => {
      if (strip !== null && strip === document.activeElement) {
        rulerRef.current?.focus({ preventScroll: true });
      }
    };
  }, [rulerRef]);

  return (
    <div
      ref={ref}
      {...OWN_KEYS}
      {...overview.handlers}
      role="slider"
      tabIndex={0}
      aria-label="In view"
      aria-keyshortcuts="ArrowLeft ArrowRight PageDown PageUp Home End"
      aria-valuemin={0}
      // Where it starts, which is as far as this when the end is in view.
      aria-valuemax={Math.round(layout.totalSeconds - (seen.endSeconds - seen.startSeconds))}
      aria-valuenow={Math.round(seen.startSeconds)}
      aria-valuetext={shownWords(shown, layout)}
      title="Press to go there. Drag the frame to move along, or an end of it to zoom."
      // `touch-none`, or a finger along it is the browser's. The ring is inside,
      // because the panel ends where the strip does.
      className={cx(
        "relative touch-none select-none [--focus-ring-offset:calc(var(--focus-ring-width)*-1)]",
        overview.held === null
          ? "cursor-pointer"
          : overview.held === "body"
            ? "cursor-grabbing"
            : "cursor-ew-resize",
      )}
      style={{ paddingInline: pad }}
    >
      <div data-strip="" className="relative" style={{ width, height: HEIGHT }}>
        {children}
        <Frame box={frameBox(seen, scale, width)} isHeld={overview.held !== null} />
      </div>
    </div>
  );
}

/** Its two ends are outside of it, so that a narrow one still has both. */
function Frame({
  box: { x, width },
  isHeld,
}: {
  box: { readonly x: number; readonly width: number };
  isHeld: boolean;
}) {
  return (
    <>
      <span
        aria-hidden="true"
        data-testid="overview-frame"
        {...{ [FRAME_PART]: "body" }}
        className={cx(
          "border-ink bg-ink/10 absolute inset-y-0.5 z-20 rounded-sm border",
          !isHeld && "cursor-grab",
        )}
        style={{ left: x, width }}
      />
      {(["start", "end"] as const).map((edge) => (
        <span
          key={edge}
          aria-hidden="true"
          data-testid={`overview-frame-${edge}`}
          {...{ [FRAME_PART]: edge }}
          className={cx(
            "group/grip absolute inset-y-0 z-20 flex items-center",
            edge === "start" ? "justify-end" : "justify-start",
            !isHeld && "cursor-ew-resize",
          )}
          style={{ left: edge === "start" ? x - GRIP_WIDTH : x + width, width: GRIP_WIDTH }}
        >
          <span
            className={cx(
              "bg-ink h-3 w-1",
              edge === "start" ? "rounded-l-sm" : "rounded-r-sm",
            )}
          />
        </span>
      ))}
    </>
  );
}

/** Drawn when the set changes, and not when anything moves on it. */
const Songs = memo(function Songs({
  clips,
  mixes,
  scale,
}: {
  clips: readonly TimelineClip[];
  mixes: readonly OverviewMix[];
  scale: TimeScale;
}) {
  const box = ({ startSeconds, endSeconds }: Stretch, least: number) => {
    const left = scale.toX(startSeconds);
    return { left, width: Math.max(least, scale.toX(endSeconds) - left) };
  };
  return (
    <>
      {clips.map((clip) => (
        <span
          key={clip.itemId}
          aria-hidden="true"
          data-overview-song={clip.deck}
          className={cx(
            "border-border bg-surface-card absolute rounded-[2px] border",
            // Its length is not known, as on the lanes.
            clip.assumed && "border-dashed",
          )}
          style={{
            ...box(
              {
                startSeconds: clip.startSeconds,
                endSeconds: clip.startSeconds + clip.durationSeconds,
              },
              2,
            ),
            top: TOP[clip.deck],
            height: DECK_HEIGHT,
          }}
        />
      ))}
      {mixes.map((mix) => (
        <span
          key={mix.position}
          aria-hidden="true"
          data-overview-mix={mix.position}
          // Not in its technique's hue, which is never without its dash and its
          // word, and three pixels have room for neither.
          className="bg-ink-muted absolute"
          style={{ ...box(mix, 2), top: TOP.mixes, height: MIX_HEIGHT }}
        />
      ))}
    </>
  );
});

/** Told apart as on the ruler: solid where it goes round, dashes where it is off. */
function Loop({
  scale,
  moved = (seconds) => seconds,
}: {
  scale: TimeScale;
  moved?: ((seconds: number) => number) | undefined;
}) {
  const kept = usePlayback((state) => state.loop);
  const draft = useTimelineEditor((state) => state.loopDraft);
  const shown = draft ?? kept;
  if (shown === null) return null;
  const left = scale.toX(draft === null ? moved(shown.startSeconds) : shown.startSeconds);
  const right = scale.toX(draft === null ? moved(shown.endSeconds) : shown.endSeconds);
  const isLooped =
    (kept?.isOn ?? true) &&
    draft?.isRefused !== true &&
    (draft !== null || kept?.refusal === null);
  return (
    <span
      aria-hidden="true"
      data-testid="overview-loop"
      data-on={isLooped}
      className={cx("absolute", isLooped ? "bg-ink" : "border-ink border border-dashed")}
      style={{ left, width: Math.max(2, right - left), top: TOP.loop, height: LOOP_HEIGHT }}
    />
  );
}

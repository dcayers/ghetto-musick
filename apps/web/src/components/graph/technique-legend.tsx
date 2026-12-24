import { Fragment, useId, useMemo } from "react";
import { Button } from "react-aria-components";
import { AlertTriangle, ChevronDown, ChevronUp, Sparkles } from "lucide-react";
import {
  deriveTechniqueLegend,
  legendEntryLabel,
  legendEntryTechniques,
  type TechniqueLegendEntry,
} from "../../lib/technique-legend.js";
import { TECHNIQUES, type TechniqueSpec } from "../../lib/workspace-data.js";
import { useStoredFlag } from "../../state/use-stored-flag.js";
import { useRegisterCommands } from "../../state/commands.js";
import { FLOATING_CHROME } from "../canvas-tools.js";
import { TechniqueMark, cx } from "../primitives.js";
import {
  STROKE_OPACITY,
  STROKE_WIDTH,
  type EdgeWeight,
} from "./edge-markers.js";
import { TECHNIQUE_MIME, endTechniqueDrag, startTechniqueDrag } from "./technique-drag.js";

/**
 * The key to the canvas's transition code, floating over the graph.
 *
 * Every edge encodes its technique as a hue, a dash and a word, and the word
 * alone is enough to read one edge — but the hue and dash are what let the DJ
 * scan forty of them, and nothing on screen used to say which was which. So
 * the code had to be learned from the labels, which is recall where the
 * canvas should offer recognition.
 *
 * Unobtrusive by construction. Collapsed, it is one chip carrying the five
 * strokes in miniature — enough to say "there is a key, and this is what it
 * keys" without spending canvas. Expanded, it is a list the width of its
 * longest line. The choice is remembered, because a DJ who has learned the
 * code should not have to close it on every visit.
 *
 * The rows are derived from the same definitions the edge draws from, and the
 * swatch is `TechniqueMark` — the miniature the timeline, booth and inspector
 * already share — so the key cannot describe a stroke the canvas never paints.
 *
 * Open, it is also where a technique is picked up: each name drags onto an
 * edge to change that edge's technique. The inspector's Technique picker does
 * the same thing from the keyboard.
 */

const ENTRIES = deriveTechniqueLegend();

/** The techniques one row covers: the row names them, and a drag needs their ids. */
function techniquesOf(entry: TechniqueLegendEntry): TechniqueSpec[] {
  return Object.values(TECHNIQUES).filter(
    (spec) => spec.family === entry.family && spec.dash === entry.dash,
  );
}

const STORAGE_KEY = "flowgraph.canvas.legend-open";

/** How the three edge weights are named in words. Keyed by the edge's own type. */
const ROUTE_ROWS: readonly { weight: EdgeWeight; label: string }[] = [
  // The numbers a set edge's label carries are part of the code too.
  { weight: "set", label: "In the set, with its place (2 → 3)" },
  { weight: "alt", label: "Alternative route" },
  { weight: "selected", label: "Selected" },
];

const SWATCH_WIDTH = 28;
const SWATCH_HEIGHT = 10;

export function TechniqueLegend({ className }: { className?: string }) {
  const [isOpen, setOpen] = useStoredFlag(STORAGE_KEY, false);
  useRegisterCommands(
    "technique-legend",
    useMemo(
      () => [
        {
          id: "canvas-toggle-legend",
          title: isOpen
            ? "Hide the technique legend"
            : "Show the technique legend",
          group: "view" as const,
          // After the canvas's own framing commands, which it renders inside.
          order: 1,
          keywords: ["key", "colours", "colors", "toggle"],
          run: () => setOpen(!isOpen),
        },
      ],
      [isOpen, setOpen],
    ),
  );
  const regionId = useId();
  const headingId = useId();

  return (
    <div
      className={cx(
        FLOATING_CHROME,
        // Its own overflow, so on a short canvas the key scrolls inside its
        // chrome instead of climbing over the tool rail. The caller sets the
        // max height and width, because only it knows what else is in the
        // corner.
        "flex w-max flex-col",
        className,
      )}
    >
      {isOpen && (
        <div
          id={regionId}
          role="region"
          aria-labelledby={headingId}
          className="min-h-0 overflow-y-auto px-1.5 pt-1 pb-1.5"
        >
          <h2 id={headingId} className="sr-only">
            Transition legend
          </h2>

          <LegendHeading className="mb-1">Technique</LegendHeading>
          <ul className="flex flex-col gap-1">
            {ENTRIES.map((entry) => (
              <li key={entry.key} className="flex items-start gap-2">
                {/* One sentence for a screen reader; the swatch, the name and
                    the list are three pieces only an eye can put together. */}
                <span className="sr-only">{legendEntryLabel(entry)}</span>
                <span
                  aria-hidden="true"
                  className="flex h-4 shrink-0 items-center"
                >
                  <TechniqueMark
                    spec={entry.sample}
                    width={SWATCH_WIDTH}
                    height={SWATCH_HEIGHT}
                  />
                </span>
                <span
                  aria-hidden="true"
                  className="text-label min-w-0 leading-4"
                >
                  {/* The family name wears its own hue — the same pairing an
                      edge label makes — so the row teaches the code it lists.
                      Every technique hue clears 4.5:1 on this surface; the
                      theme test holds that. */}
                  <span className="font-medium" style={{ color: entry.color }}>
                    {entry.familyLabel}
                  </span>{" "}
                  <span className="text-ink-muted">
                    {entry.techniques.length === 0
                      ? legendEntryTechniques(entry)
                      : techniquesOf(entry).map((spec, index) => (
                          <Fragment key={spec.id}>
                            {index > 0 && ", "}
                            <DraggableTechnique spec={spec} />
                          </Fragment>
                        ))}
                  </span>
                </span>
              </li>
            ))}
          </ul>

          <p aria-hidden="true" className="text-ink-subtle mt-1.5 text-meta">
            Drag a technique onto an edge to change it.
          </p>

          <LegendHeading className="mt-2 mb-1">Route</LegendHeading>
          <ul className="flex flex-col gap-1">
            {ROUTE_ROWS.map((row) => (
              <li
                key={row.weight}
                className="text-ink-muted flex items-center gap-2 text-label"
              >
                <RouteSwatch weight={row.weight} />
                {row.label}
              </li>
            ))}
            <li className="text-ink-muted flex items-center gap-2 text-label">
              <span className="flex w-7 shrink-0 justify-center">
                {/* The same glyph and token the edge label carries. */}
                <Sparkles
                  size={10}
                  aria-hidden="true"
                  className="text-accent-text"
                />
              </span>
              AI suggested
            </li>
            <li className="text-ink-muted flex items-center gap-2 text-label">
              <span className="flex w-7 shrink-0 justify-center">
                <AlertTriangle
                  size={11}
                  aria-hidden="true"
                  className="text-warn"
                />
              </span>
              Has a warning
            </li>
          </ul>
        </div>
      )}

      <Button
        aria-expanded={isOpen}
        // Only point at the region while it exists; a dangling idref is an
        // error in the accessibility tree.
        {...(isOpen ? { "aria-controls": regionId } : {})}
        onPress={() => setOpen(!isOpen)}
        className={cx(
          "text-ink-muted hover:bg-surface-hover hover:text-ink rounded-control flex min-h-7 shrink-0 items-center gap-1.5 px-1.5 text-label transition-colors",
          isOpen && "border-border-quiet mt-0.5 rounded-t-none border-t",
        )}
      >
        {isOpen ? (
          <ChevronDown size={12} aria-hidden="true" />
        ) : (
          <ChevronUp size={12} aria-hidden="true" />
        )}
        Legend
        {!isOpen && (
          // The strokes in miniature: the collapsed chip says what it keys
          // without the DJ having to open it to find out.
          <span aria-hidden="true" className="flex items-center gap-1 pl-0.5">
            {ENTRIES.map((entry) => (
              <TechniqueMark
                key={entry.key}
                spec={entry.sample}
                width={12}
                height={6}
              />
            ))}
          </span>
        )}
      </Button>
    </div>
  );
}

/**
 * One technique's name, to be dragged onto an edge.
 *
 * Underlined with dots rather than boxed: eleven boxes would turn a key into a
 * toolbar, and the line under the word, the grab cursor and the sentence below
 * the list say it can be picked up. The row it sits in is hidden from the
 * accessibility tree, as it was, because a drag is not something a screen
 * reader user can do here; the inspector's picker is.
 */
function DraggableTechnique({ spec }: { spec: TechniqueSpec }) {
  return (
    <span
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(TECHNIQUE_MIME, spec.id);
        event.dataTransfer.effectAllowed = "copy";
        startTechniqueDrag(spec.id);
      }}
      // Fires however the drag ends, Escape included, so an edge cannot be
      // left lit by a drag that is over.
      onDragEnd={endTechniqueDrag}
      className="hover:text-ink decoration-ink-subtle cursor-grab whitespace-nowrap underline decoration-dotted underline-offset-2 active:cursor-grabbing"
    >
      {spec.label}
    </span>
  );
}

/**
 * A visual group label. Hidden from the tree because each row already says
 * what it is in full; "Technique" read before every list would be noise.
 */
function LegendHeading({
  children,
  className,
}: {
  children: string;
  className: string;
}) {
  return (
    <p
      aria-hidden="true"
      className={cx(
        "text-ink-subtle text-section font-medium uppercase",
        className,
      )}
    >
      {children}
    </p>
  );
}

/**
 * An edge weight in miniature.
 *
 * Drawn in a neutral ink, not a technique hue, because these rows are about
 * weight and the hue belongs to the rows above. Width and opacity come from
 * the edge's own tables. The selected row carries the same violet halo the
 * edge does — selection is the one thing violet is allowed to mean.
 */
function RouteSwatch({ weight }: { weight: EdgeWeight }) {
  const y = SWATCH_HEIGHT / 2;
  return (
    <svg
      width={SWATCH_WIDTH}
      height={SWATCH_HEIGHT}
      viewBox={`0 0 ${SWATCH_WIDTH} ${SWATCH_HEIGHT}`}
      aria-hidden="true"
      className="shrink-0"
    >
      {weight === "selected" && (
        <line
          x1={3}
          y1={y}
          x2={SWATCH_WIDTH - 3}
          y2={y}
          stroke="var(--color-accent)"
          strokeWidth={STROKE_WIDTH.selected + 4}
          strokeOpacity={0.3}
          strokeLinecap="round"
        />
      )}
      <line
        x1={3}
        y1={y}
        x2={SWATCH_WIDTH - 3}
        y2={y}
        stroke="var(--color-ink-muted)"
        strokeWidth={STROKE_WIDTH[weight]}
        strokeOpacity={STROKE_OPACITY[weight]}
        strokeLinecap="round"
      />
    </svg>
  );
}

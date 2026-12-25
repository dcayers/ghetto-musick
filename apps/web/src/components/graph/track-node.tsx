import { memo, type ReactNode } from "react";
import { Handle, Position, useConnection, type Node, type NodeProps } from "@xyflow/react";
import { Layers, Sparkles, TriangleAlert } from "lucide-react";
import { useIsTrackPlaying } from "../../state/playing-now.js";
import { useTrackById, useWorkspace } from "../../state/workspace.js";
import { NODE } from "../../lib/placement-layout.js";
import { effectsSentence, type SongEffect } from "../../lib/song-effects.js";
import { spotifyNote } from "../../lib/track-source.js";
import { peaksAreInvented } from "../../lib/workspace-data.js";
import {
  Artwork,
  Bpm,
  CamelotKey,
  EnergyDots,
  SourceDot,
  Truncate,
  Waveform,
  cx,
} from "../primitives.js";
import { Pill, SpotifyMark } from "../ui.js";
import { EffectCount, NodeEffects } from "./node-effects.js";

/**
 * A track on the canvas.
 *
 * Fixed dimensions rather than intrinsic sizing: the canvas needs the size to
 * place a dropped track under the cursor and to reason about overlap, and a
 * node whose height depends on how many badges it happens to carry makes edge
 * anchors drift as data changes.
 */
export const NODE_WIDTH = NODE.width;
export const NODE_HEIGHT = NODE.height;

export interface TrackNodeData extends Record<string, unknown> {
  readonly trackId: string;
  /** Below the zoom threshold the node renders as a compact chip. */
  readonly simplified: boolean;
  readonly inActiveSet: boolean;
  /** 1-based position in the active set, or null when not a member. */
  readonly setPosition: number | null;
  readonly isAiSuggested: boolean;
  /** The effects the active set lays over it, in the order they are played. */
  readonly effects: readonly SongEffect[];
}

/**
 * Round the card of a song that can be heard.
 *
 * In the ink the Timeline's playhead is drawn in, never violet: the song
 * playing is very often not the selected one, and a node that is both has to
 * show both. So it stands off the card, outside the selection's ring and the
 * focus ring, where a second line is a second fact even in greyscale. An
 * outline takes up no room, and the card's box is the same with it on.
 *
 * Thicker on the chip, which is drawn at under half size.
 */
const PLAYING_OUTLINE = { outline: "2px solid var(--color-ink)", outlineOffset: 5 } as const;
const PLAYING_OUTLINE_FAR = { outline: "6px solid var(--color-ink)", outlineOffset: 5 } as const;

/**
 * The two ends a transition attaches to, and the whole card as a place to
 * drop one.
 *
 * The left handle is an 8px dot, which is the right size for an anchor and
 * the wrong size for a target: a transition dragged onto the card itself used
 * to be dropped without a word. So while a transition is being dragged from
 * another track, a second target handle covers the card. React Flow accepts
 * whichever handle is under the pointer, and because this one has no id of
 * its own it resolves to the left handle: the line snaps there and the
 * transition is anchored there.
 *
 * It is mounted only for the length of the drag, and after the dot, so the
 * dot stays the first target handle React Flow measures and every edge keeps
 * its anchor.
 */
function TransitionHandles({ nodeId, children }: { nodeId: string; children: ReactNode }) {
  // A boolean, so a drag re-renders each node once when it starts and once
  // when it ends, not on every pointer move.
  const acceptsDrop = useConnection(
    (connection) =>
      connection.inProgress &&
      connection.fromHandle.type === "source" &&
      connection.fromNode.id !== nodeId,
  );
  return (
    <>
      <Handle type="target" position={Position.Left} />
      {children}
      <Handle type="source" position={Position.Right} />
      {acceptsDrop && (
        <Handle
          type="target"
          position={Position.Left}
          isConnectableStart={false}
          className="track-node__drop"
        />
      )}
    </>
  );
}

export const TrackNode = memo(function TrackNode({
  id,
  data,
  selected,
  dragging,
}: NodeProps<Node<TrackNodeData>>) {
  /*
   * Both selectors return a boolean, so zustand re-renders only the two or
   * three nodes whose answer actually flipped. §18 forbids repainting the
   * whole graph on a selection change, and subscribing to the selection object
   * itself would do exactly that.
   */
  const isPrimary = useWorkspace(
    (state) => state.selectedTrackId === data.trackId,
  );
  const inMultiSelection = useWorkspace((state) =>
    state.multiSelectedTrackIds.includes(data.trackId),
  );

  // The transport ticks twenty times a second and this changes a few times an
  // hour. It is a boolean from a store that is only written when it does.
  const isPlaying = useIsTrackPlaying(data.trackId);

  const track = useTrackById(data.trackId);

  // Mutually exclusive by construction: a member of a group that is not the
  // primary reads as multi-selected even while React Flow also flags it
  // `selected`, which it does for the whole rectangle during a box-select.
  const isMultiSelected = inMultiSelection && !isPrimary;
  const isSelected = !isMultiSelected && (selected || isPrimary);

  if (!track) {
    // A node can outlive its track — a graph saved before a library re-import,
    // say. Rendering the id keeps the edge topology intact and debuggable
    // instead of dropping a hole in the middle of the path.
    return (
      <div
        role="img"
        aria-label="Track unavailable"
        // Full node geometry even here. React Flow measures whatever this
        // branch renders and re-centres the handles on it, so a short box
        // would move this node's edge anchors somewhere no other node's are.
        style={{ width: NODE_WIDTH, height: NODE_HEIGHT }}
        className="border-border-strong bg-surface-card text-ink-subtle rounded-card flex items-center border border-dashed px-2 text-node-label"
      >
        <TransitionHandles nodeId={id}>
          <Truncate className="flex-1">{`Track unavailable — ${data.trackId}`}</Truncate>
        </TransitionHandles>
      </div>
    );
  }

  const missing = track.source === "missing";
  // The graph has no set to ask Play's plan about: the mark names the
  // service, and whether Play will skip the song is said where the set is.
  const spotify = spotifyNote(track);

  if (data.simplified) {
    /*
     * Below the zoom threshold, the budget is DOM nodes, not fidelity: at a
     * thousand tracks the artwork, waveform, and badges cost more than they
     * communicate at 8px tall. The set bar rides on the left border so the
     * chip keeps its element count.
     *
     * The *box* does not shrink with the contents, though. This branch used to
     * set width only and measure about 26px tall, so crossing the zoom
     * threshold moved every handle from the node's midline to near its top and
     * every edge anchor on the canvas jumped with it. Fixed geometry is what
     * The Fixed-Node Rule is protecting, and the cheap rendering is separate
     * from it: same 240×104 footprint, three elements inside instead of a
     * dozen.
     */
    return (
      <div
        aria-hidden="true"
        data-playing={isPlaying ? "" : undefined}
        style={{
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
          ...(data.inActiveSet ? { borderLeftColor: "var(--color-accent)" } : {}),
          ...(isPlaying ? PLAYING_OUTLINE_FAR : {}),
        }}
        className={cx(
          // Cards round at 8px, and at this size the chip *is* the card — a
          // 6px radius here would pop a step the moment the zoom crossed.
          "rounded-card flex items-center gap-2 border px-2 py-1",
          data.inActiveSet && "border-l-[3px]",
          isSelected
            ? "border-accent bg-surface-selected ring-accent/60 ring-1"
            : isMultiSelected
              ? "border-accent/85 bg-surface-raised"
              : cx(
                  "bg-surface-card hover:border-border-strong",
                  data.isAiSuggested ? "border-accent/85 border-dashed" : "border-border",
                ),
          dragging && "opacity-90 shadow-lg shadow-black/60",
        )}
      >
        <TransitionHandles nodeId={id}>
          <Truncate className="text-ink flex-1 text-node-label">{track.title}</Truncate>
          {data.effects.length > 0 && (
            // Told, and not a control: drawn this far out it would be a target
            // a few pixels high.
            <span title={effectsSentence(data.effects) ?? undefined}>
              <EffectCount effects={data.effects} size={16} />
            </span>
          )}
          <Bpm value={track.bpm} />
        </TransitionHandles>
      </div>
    );
  }

  /*
   * The React Flow wrapper is a focusable, labelled button. Everything inside
   * is visual decoration for that control, so it stays out of the accessibility
   * tree instead of presenting the selectable node as an image.
   */
  const card = (
    <div
      aria-hidden="true"
      data-playing={isPlaying ? "" : undefined}
      style={{
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        ...(isPlaying ? PLAYING_OUTLINE : {}),
      }}
      className={cx(
        "rounded-card relative flex flex-col justify-between gap-1.5 border px-2.5 py-2 transition-colors",
        /*
         * Selection is a border, a raised surface, *and* a ring; the ring is
         * what survives greyscale and what separates it from set membership,
         * which paints a bar and nothing else (§17). No shadow on either
         * state: a selected node is picked, not picked *up*, and the only
         * thing on this canvas genuinely held above the plane is the one under
         * the cursor.
         *
         * Every alpha below is set by measurement, not by taste. A translucent
         * border composites over the node's OWN background (`background-clip`
         * is border-box), and the five surface steps are 1.04–1.24:1 against
         * the canvas — so the 1px border is the only thing separating a node
         * from what is behind it, and SC 1.4.11's 3:1 floor lands squarely on
         * it. At the old values the three states below composited to 2.91,
         * 2.19 and 2.59:1. `accent/85` over Raised Black is 3.68:1 against the
         * canvas and 3.37:1 against its own fill; over Card Black, 3.72 and
         * 3.25. `danger/65` is 3.86 and 3.37. The alphas stay rather than
         * going solid because they are what keeps a provisional node quieter
         * than a chosen one; they are just no longer quieter than visible.
         */
        isSelected
          ? "border-accent bg-surface-selected ring-accent/60 ring-1"
          : isMultiSelected
            ? // A group member: same violet as the primary, and the ring and
              // the violet tint are what the primary has that this does not.
              // That difference is geometric; the difference from an
              // *unselected* node is the hue plus the tonal step up to Raised
              // Black, which is the pair the removed `shadow-md` used to be a
              // third of.
              "border-accent/85 bg-surface-raised"
            : cx(
                "bg-surface-card hover:border-border-strong hover:bg-surface-hover",
                data.isAiSuggested
                  ? // Dashed reads as provisional at any zoom and in any
                    // palette — the Sparkles pill is the second cue.
                    "border-accent/85 border-dashed"
                  : missing
                    ? "border-danger/65"
                    : "border-border",
              ),
        dragging && "opacity-90 shadow-2xl shadow-black/60",
      )}
    >
      <TransitionHandles nodeId={id}>
        {data.inActiveSet && (
          <span
            aria-hidden="true"
            className="bg-accent/80 absolute inset-y-2 left-0 w-[3px] rounded-r-full"
          />
        )}

        <div className="flex items-start gap-2">
          <Artwork seed={track.id} size="40px" />
          <div className="min-w-0 flex-1">
            <Truncate className="text-ink text-node-title leading-tight font-medium">
              {track.title}
            </Truncate>
            <Truncate className="text-ink-muted text-node-label leading-tight">{track.artist}</Truncate>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-0.5">
            <Bpm value={track.bpm} />
            <CamelotKey value={track.keySignature} />
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Muted where there is no local file: the peaks would be invented.
              The predicate is shared so the library row, the timeline card and
              the inspector cannot answer it three different ways. */}
          <Waveform
            trackId={track.id}
            bars={28}
            ask="kept"
            energy={track.energy}
            muted={peaksAreInvented(track.source)}
            {...(isSelected ? { color: "var(--color-waveform-active)" } : {})}
            className="flex-1"
          />
          <EnergyDots value={track.energy} size="5px" />
        </div>

        <div className="flex h-3.5 items-center gap-1.5">
          {data.setPosition !== null && (
            <Pill tone="accent" title={`Position ${data.setPosition} in the set`}>
              #{data.setPosition}
            </Pill>
          )}
          {spotify !== null ? (
            <SpotifyMark note={spotify} />
          ) : (
            track.source !== "local" && <SourceDot source={track.source} />
          )}
          {missing && (
            <span title="Local file missing" className="text-danger inline-flex">
              <TriangleAlert size={11} aria-hidden="true" />
            </span>
          )}
          {data.isAiSuggested && (
            <Pill tone="info" title="Suggested by AI">
              <Sparkles size={9} aria-hidden="true" />
              AI
            </Pill>
          )}
          {track.hasStems && (
            <span title="Stems available" className="text-ink-subtle inline-flex">
              <Layers size={11} aria-hidden="true" />
            </span>
          )}
        </div>
      </TransitionHandles>
    </div>
  );

  if (data.effects.length === 0) return card;
  // Beside the card and not in it: the card is hidden from screen readers
  // whole, and this is a control. The wrapper is then a group and no longer a
  // button (`project`, in graph-canvas.tsx).
  return (
    <>
      {card}
      <NodeEffects effects={data.effects} />
    </>
  );
});

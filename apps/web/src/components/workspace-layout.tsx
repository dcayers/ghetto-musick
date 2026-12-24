import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Button, Tab, TabList, TabPanel, Tabs } from "react-aria-components";
import { Clock, Library, List, ListOrdered, Share2, SlidersHorizontal, X } from "lucide-react";
import { cx } from "./primitives.js";
import { IconButton } from "./ui.js";
import { BoothView } from "./booth-view.js";
import { CommandPalette } from "./command-palette.js";
import { SpotifyImportHost } from "./library/spotify-import.js";
import { ShortcutReferenceHost } from "./shortcut-reference.js";
import { DeviceTrouble } from "./spotify/device-trouble.js";
import { SpotifyDevicesHost } from "./spotify/devices-host.js";
import { SetTempoHost } from "./tempo/set-tempo-dialog.js";
import { useTransportKeys } from "./transport-keys.js";
import { troubleNews, type SpotifyTrouble } from "../lib/spotify-recovery.js";
import { NO_CARDS, nextCards } from "../lib/status-cards.js";
import { useSpotifyDevices } from "../state/spotify-devices.js";
import {
  MESSAGE_TTL_MS,
  PANEL_LIMITS,
  useMessages,
  useUndoOffer,
  useWorkspace,
  type PanelKey,
  type PanelState,
  type StatusTone,
  type ViewMode,
} from "../state/workspace.js";
import { useLayoutMode } from "../state/use-layout-mode.js";
import { useSurfaceRevealer } from "../state/commands.js";

/**
 * The workspace shell.
 *
 * Takes the five surfaces as slots and imports none of them: the shell decides
 * where things sit and how big they are, the panels decide what is in them.
 * That separation is what lets the same library render as a column, a drawer,
 * and a tab without knowing which it is.
 *
 * Sizes live in the store rather than here so a resize survives a remount and
 * so the layout is one persisted write instead of three.
 */

export interface WorkspaceLayoutProps {
  nav: ReactNode;
  library: ReactNode;
  graph: ReactNode;
  /**
   * The set timeline panel, or null for none. Null when the main area is
   * already showing the set (the Timeline view), so it is not drawn twice:
   * the row goes in the wide and medium layouts, the Set tab in the compact.
   */
  timeline: ReactNode | null;
  inspector: ReactNode;
}

type Surfaces = Omit<WorkspaceLayoutProps, "nav">;

/**
 * Grid, not flex, for a slot's wrapper: a lone grid item stretches to its cell,
 * so an opaque `ReactNode` fills the space without the shell reaching inside it
 * to add `flex-1`. The explicit `minmax(0, 1fr)` tracks stop a wide table or a
 * long title from forcing the cell past its share.
 */
const SLOT = "grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]";

const PANEL_META: Readonly<
  Record<PanelKey, { label: string; noun: string; icon: typeof Library }>
> = {
  library: { label: "Library", noun: "library", icon: Library },
  inspector: { label: "Inspector", noun: "inspector", icon: SlidersHorizontal },
  timeline: { label: "Set timeline", noun: "set timeline", icon: ListOrdered },
};

export function WorkspaceLayout({
  nav,
  library,
  graph,
  timeline,
  inspector,
}: WorkspaceLayoutProps): JSX.Element {
  const mode = useLayoutMode();
  const surfaces = { library, graph, timeline, inspector };
  const boothOpen = useWorkspace((state) => state.boothOpen);
  const setBoothOpen = useWorkspace((state) => state.setBoothOpen);
  useTransportKeys();

  /*
   * Where focus goes when the booth closes.
   *
   * Captured continuously from `focusin` rather than snapshotted when the booth
   * mounts, because there is no moment after the mount when the answer still
   * exists: `inert` goes on the desk in the same commit that renders the
   * overlay, and making an ancestor inert blurs the focused element on the
   * spot, so every effect — the booth's own included — reads `<body>`. Focus
   * moves inside the booth are ignored by asking the store rather than closing
   * over `boothOpen`: the booth's focus effect is a child's and runs before
   * this one, so a re-registered listener would be a commit behind.
   */
  const boothTrigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const remember = (event: FocusEvent) => {
      if (useWorkspace.getState().boothOpen) return;
      if (event.target instanceof HTMLElement) boothTrigger.current = event.target;
    };
    document.addEventListener("focusin", remember);
    return () => document.removeEventListener("focusin", remember);
  }, []);

  /*
   * Restored here rather than from the booth's cleanup, for the mirror-image
   * reason: React runs an unmounting component's cleanup during the deletion
   * phase of the commit that *later* removes `inert`, so focusing from there
   * lands on an element that is still inert and silently drops to `<body>`
   * again — leaving a keyboard user at the top of the tab order, fifty stops
   * from the control they opened the booth with, on the one surface whose
   * premise is divided attention. A passive effect runs after the whole commit.
   */
  const boothWasOpen = useRef(false);
  useEffect(() => {
    if (boothWasOpen.current && !boothOpen) boothTrigger.current?.focus();
    boothWasOpen.current = boothOpen;
  }, [boothOpen]);

  return (
    // §2: the shell is the viewport. Nothing outside a panel ever scrolls.
    <div className="bg-canvas relative flex h-screen flex-col overflow-hidden">
      {/*
       * The booth renders *over* the shell, not instead of it.
       *
       * Returning it early unmounted everything below, and `StatusRegion` is
       * the app's only live region and the only consumer of `status` — so
       * every announcement the booth made went nowhere, and the message left
       * behind popped as a stale toast on the way back. Unmounting also threw
       * away the compact layout's active tab and the React Flow viewport.
       *
       * Kept mounted and hidden: `inert` takes the whole desk out of the tab
       * order and the accessibility tree while the booth is up, which is the
       * behaviour the early return was reaching for without the side effects.
       */}
      <div className="contents" inert={boothOpen}>
        <div className="shrink-0">{nav}</div>

        {mode === "compact" ? (
          <CompactLayout {...surfaces} />
        ) : mode === "medium" ? (
          <MediumLayout {...surfaces} />
        ) : (
          <WideLayout {...surfaces} />
        )}
      </div>

      {boothOpen && <BoothView onExit={() => setBoothOpen(false)} />}

      <StatusRegion />

      {/* App-wide like the status region: a modal over the whole workspace,
          mounted once, outside the desk the booth makes inert. */}
      <CommandPalette />
      <ShortcutReferenceHost />

      {/* Here for the same reason, and one more: the library panel that holds
          its button comes and goes with the layout, and the dialog must not. */}
      <SpotifyImportHost />
      <SetTempoHost />
      <SpotifyDevicesHost />
    </div>
  );
}

/* -------------------------------------------------------------- wide (xl) -- */

/**
 * A hidden panel's track.
 *
 * `auto` rather than `0` because §2 also asks for a restore rail where the
 * panel was, and a rail in a zero-width column is a rail nobody can press. The
 * panel's *size* contributes nothing; the column shrinks to the rail.
 */
function track(panel: PanelState): string {
  return panel.visible ? `${panel.size}px` : "auto";
}

function WideLayout({ library, graph, timeline, inspector }: Surfaces) {
  const panels = useWorkspace((state) => state.panels);
  const hasSet = timeline !== null;
  const togglePanel = useWorkspace((state) => state.togglePanel);
  // What needs the library or the inspector brings a collapsed column back;
  // the graph is always showing here.
  useSurfaceRevealer(
    useCallback(
      (surface) => {
        if (surface !== "graph" && !useWorkspace.getState().panels[surface].visible) {
          togglePanel(surface);
        }
      },
      [togglePanel],
    ),
  );

  return (
    <div
      className="grid min-h-0 flex-1 gap-px"
      style={{
        gridTemplateColumns: `${track(panels.library)} minmax(0, 1fr) ${track(panels.inspector)}`,
        gridTemplateRows: hasSet ? `minmax(0, 1fr) ${track(panels.timeline)}` : "minmax(0, 1fr)",
      }}
    >
      <div className={cx(SLOT, "relative col-start-1 row-start-1", hasSet && "row-span-2")}>
        {panels.library.visible ? (
          <>
            {library}
            <Resizer
              panel="library"
              axis="x"
              className="absolute top-0 -right-[7px] h-full w-1.5"
            />
          </>
        ) : (
          <Rail panel="library" />
        )}
      </div>

      <div className={cx(SLOT, "col-start-2 row-start-1")}>{graph}</div>

      {hasSet && <TimelineRow timeline={timeline} visible={panels.timeline.visible} />}

      <div className={cx(SLOT, "relative col-start-3 row-start-1", hasSet && "row-span-2")}>
        {panels.inspector.visible ? (
          <>
            {inspector}
            <Resizer
              panel="inspector"
              axis="x"
              invert
              className="absolute top-0 -left-[7px] h-full w-1.5"
            />
          </>
        ) : (
          <Rail panel="inspector" />
        )}
      </div>
    </div>
  );
}

/**
 * The set timeline's row under the main area, in the wide and medium layouts:
 * the panel with its resizer, or the restore rail when it is collapsed.
 */
function TimelineRow({ timeline, visible }: { timeline: ReactNode; visible: boolean }) {
  return (
    <div className={cx(SLOT, "relative col-start-2 row-start-2")}>
      {visible ? (
        <>
          {timeline}
          <Resizer
            panel="timeline"
            axis="y"
            invert
            className="absolute -top-[7px] left-0 h-1.5 w-full"
          />
        </>
      ) : (
        <Rail panel="timeline" />
      )}
    </div>
  );
}

/* ---------------------------------------------------------- medium (md–xl) -- */

/**
 * Tablet width: rails either side, graph dominant, inspector on top.
 *
 * Drawer state is local rather than `panels[key].visible` on purpose. `visible`
 * is a persisted preference for the three-column desktop, and reusing it here
 * would open the inspector over the graph on first load — the opposite of what
 * §16 asks for — and would silently rewrite the desktop layout every time
 * someone peeked at a panel on a tablet.
 */
function MediumLayout({ library, graph, timeline, inspector }: Surfaces) {
  const panels = useWorkspace((state) => state.panels);
  const hasSet = timeline !== null;
  const [drawer, setDrawer] = useState<"library" | "inspector" | null>(null);
  // What needs the library or the inspector opens its drawer; what needs the
  // graph closes whichever drawer is over it.
  useSurfaceRevealer(
    useCallback((surface) => setDrawer(surface === "graph" ? null : surface), []),
  );

  return (
    <div
      className="relative grid min-h-0 flex-1 gap-2 p-2"
      style={{
        gridTemplateColumns: "auto minmax(0, 1fr) auto",
        gridTemplateRows: hasSet ? `minmax(0, 1fr) ${track(panels.timeline)}` : "minmax(0, 1fr)",
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && drawer !== null) {
          event.stopPropagation();
          setDrawer(null);
        }
      }}
    >
      <div className={cx("col-start-1 row-start-1 grid", hasSet && "row-span-2")}>
        <DrawerRail panel="library" onPress={() => setDrawer("library")} />
      </div>

      <div className={cx(SLOT, "col-start-2 row-start-1")}>{graph}</div>

      {hasSet && <TimelineRow timeline={timeline} visible={panels.timeline.visible} />}

      <div className={cx("col-start-3 row-start-1 grid", hasSet && "row-span-2")}>
        <DrawerRail panel="inspector" onPress={() => setDrawer("inspector")} />
      </div>

      {drawer !== null && (
        <>
          {/* A real button, not a div with a click handler: dismissing the
              drawer has to be reachable without a pointer, and the scrim is
              the only thing between the drawer and the graph. */}
          <Button
            onPress={() => setDrawer(null)}
            aria-label={`Close ${PANEL_META[drawer].noun}`}
            className="bg-canvas/70 absolute inset-0 z-20 cursor-default backdrop-blur-[1px]"
          />
          <aside
            className={cx(
              SLOT,
              "absolute inset-y-2 z-30 max-w-[85vw]",
              drawer === "library" ? "left-2" : "right-2",
            )}
            style={{ width: panels[drawer].size }}
          >
            {drawer === "library" ? library : inspector}
          </aside>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------- compact (< md) -- */

type SurfaceTab = "library" | "graph" | "inspector" | "set";

const SURFACES: ReadonlyArray<{ id: SurfaceTab; label: string; icon: typeof Library }> = [
  { id: "library", label: "Library", icon: Library },
  { id: "graph", label: "Graph", icon: Share2 },
  { id: "inspector", label: "Inspector", icon: SlidersHorizontal },
  { id: "set", label: "Set", icon: ListOrdered },
];

/** The compact main tab is named for the view it is showing. */
const MAIN_TAB: Readonly<Record<ViewMode, { label: string; icon: typeof Library }>> = {
  graph: { label: "Graph", icon: Share2 },
  timeline: { label: "Timeline", icon: Clock },
  list: { label: "List", icon: List },
};

function isSurfaceTab(value: string): value is SurfaceTab {
  return SURFACES.some((surface) => surface.id === value);
}

/**
 * Phone width: one surface at a time.
 *
 * Every panel stays mounted (`shouldForceMount`) and is hidden rather than
 * unmounted, so switching tabs does not throw away the graph viewport or a
 * scrolled library. React Aria marks the inactive ones `inert`, which keeps
 * them out of the tab order while they are off screen.
 *
 * `panels[key].visible` is ignored here — it describes the desktop column
 * layout, and a collapsed desktop inspector is no reason to remove the only
 * way to reach the inspector on a phone.
 */
function CompactLayout({ library, graph, timeline, inspector }: Surfaces) {
  const [chosenTab, setTab] = useState<SurfaceTab>("graph");
  const view = useWorkspace((state) => state.view);
  // A command that needs a surface brings its tab forward.
  useSurfaceRevealer(useCallback((surface) => setTab(surface), []));
  const content: Record<SurfaceTab, ReactNode> = {
    library,
    graph,
    inspector,
    set: timeline,
  };
  // With no set panel there is no Set tab, and the main tab — named for the
  // view it shows — already is the set. A Set tab chosen earlier lands there.
  const surfaces = SURFACES.flatMap((surface) =>
    surface.id === "set" && timeline === null
      ? []
      : surface.id === "graph"
        ? [{ ...surface, ...MAIN_TAB[view] }]
        : [surface],
  );
  const tab: SurfaceTab = chosenTab === "set" && timeline === null ? "graph" : chosenTab;

  return (
    <Tabs
      selectedKey={tab}
      onSelectionChange={(key) => {
        const next = String(key);
        if (isSurfaceTab(next)) setTab(next);
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      {/* React Aria registers tab ids while the list renders. Keeping the list
          first in DOM order prevents force-mounted panels from looking up ids
          that do not exist yet; `order-2` preserves the bottom navigation. */}
      <TabList
        aria-label="Workspace surface"
        className="border-border-quiet bg-surface order-2 flex shrink-0 items-stretch border-t"
        // Home indicators and rounded corners eat the bottom row of a
        // full-bleed bar. Padding, not a fixed offset, so it costs nothing on
        // hardware without an inset.
        style={{
          paddingBottom: "env(safe-area-inset-bottom)",
          paddingLeft: "env(safe-area-inset-left)",
          paddingRight: "env(safe-area-inset-right)",
        }}
      >
        {surfaces.map(({ id, label, icon: Icon }) => (
          <Tab
            key={id}
            id={id}
            className={({ isSelected }) =>
              cx(
                "flex flex-1 cursor-pointer flex-col items-center gap-1 pt-1.5 pb-2 text-label transition-colors",
                isSelected ? "text-accent-text" : "text-ink-muted",
              )
            }
          >
            {({ isSelected }) => (
              <>
                {/* The bar is the state cue; the colour only reinforces it.
                    §17 forbids hue as the sole difference between tabs. */}
                <span
                  aria-hidden="true"
                  className={cx(
                    "h-0.5 w-6 rounded-full",
                    isSelected ? "bg-accent" : "bg-transparent",
                  )}
                />
                <Icon size={17} aria-hidden="true" />
                {label}
              </>
            )}
          </Tab>
        ))}
      </TabList>

      <div className="relative order-1 min-h-0 flex-1">
        {surfaces.map(({ id }) => (
          <TabPanel
            key={id}
            id={id}
            shouldForceMount
            // Inactive panels retain dimensions so React Flow's resize observer
            // never sees a 0×0 canvas and logs a warning. Visibility and inert
            // state still remove them visually and from interaction.
            className={cx(
              "absolute inset-2 grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]",
              tab === id ? "visible z-10" : "invisible pointer-events-none",
            )}
          >
            {content[id]}
          </TabPanel>
        ))}
      </div>
    </Tabs>
  );
}

/* ------------------------------------------------------------------ rails -- */

/** Restores a collapsed panel to its column. */
function Rail({ panel }: { panel: PanelKey }) {
  const togglePanel = useWorkspace((state) => state.togglePanel);
  const announce = useWorkspace((state) => state.announce);
  const meta = PANEL_META[panel];

  return (
    <RailShell horizontal={panel === "timeline"}>
      <IconButton
        icon={meta.icon}
        label={`Show ${meta.noun}`}
        onPress={() => {
          togglePanel(panel);
          // Transient chatter, on the channel that only holds chatter. It used
          // to share one slot with the undo offer, so restoring a panel after
          // deleting a node destroyed the recovery mid-reach. A toggle is not
          // an edit either — it pushes nothing onto the history stacks.
          announce(`${meta.label} shown`);
        }}
      />
    </RailShell>
  );
}

/** The md–xl variant: opens the panel over the graph instead of beside it. */
function DrawerRail({ panel, onPress }: { panel: "library" | "inspector"; onPress: () => void }) {
  const meta = PANEL_META[panel];
  return (
    <RailShell horizontal={false}>
      <IconButton icon={meta.icon} label={`Open ${meta.noun}`} onPress={onPress} />
    </RailShell>
  );
}

function RailShell({ horizontal, children }: { horizontal: boolean; children: ReactNode }) {
  return (
    <div
      className={cx(
        // Same chrome as `Panel`, so a collapsed panel still reads as part of
        // the workspace rather than as a gap with a button in it.
        "border-border bg-surface rounded-panel flex items-center justify-center border",
        horizontal ? "h-10 w-full" : "h-full w-10",
      )}
    >
      {children}
    </div>
  );
}

/* -------------------------------------------------------------- resizers -- */

const NUDGE = 16;

interface ResizerProps {
  panel: PanelKey;
  /** Which pointer axis the drag reads. */
  axis: "x" | "y";
  /** Set when moving along the axis should *shrink* the panel — true for the
      panels that sit to the right of and below their separator. */
  invert?: boolean | undefined;
  className: string;
}

/**
 * A window splitter.
 *
 * `role="separator"` with a value and a tab stop, not a `Button`: this is the
 * ARIA window-splitter pattern, and a button would announce an action it does
 * not have. Keyboard operation is not a nicety — a separator that only responds
 * to a drag is unusable without a pointer (§17).
 *
 * The gesture never reads layout. The pointer origin and the panel's size are
 * captured on pointerdown and every subsequent position is resolved against
 * those, which also means the panel cannot drift when the clamp in the store
 * bites at a limit and then the pointer comes back.
 */
function Resizer({ panel, axis, invert = false, className }: ResizerProps) {
  const size = useWorkspace((state) => state.panels[panel].size);
  const setPanelSize = useWorkspace((state) => state.setPanelSize);
  const [isDragging, setIsDragging] = useState(false);
  const origin = useRef<{ at: number; size: number } | null>(null);
  const limits = PANEL_LIMITS[panel];
  const meta = PANEL_META[panel];

  const position = (event: ReactPointerEvent<HTMLDivElement>) =>
    axis === "x" ? event.clientX : event.clientY;

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (origin.current === null) return;
    origin.current = null;
    setIsDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    let next: number;
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowUp":
        next = size + (invert ? NUDGE : -NUDGE);
        break;
      case "ArrowRight":
      case "ArrowDown":
        next = size + (invert ? -NUDGE : NUDGE);
        break;
      case "Home":
        next = limits.min;
        break;
      case "End":
        next = limits.max;
        break;
      default:
        return;
    }
    event.preventDefault();
    setPanelSize(panel, next);
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={`Resize ${meta.noun}`}
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-valuenow={size}
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      // A bare number is read as "280" with no unit; the text says what it is.
      aria-valuetext={`${size} pixels`}
      data-dragging={isDragging || undefined}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // Otherwise the drag paints a selection across both panels.
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        origin.current = { at: position(event), size };
        setIsDragging(true);
      }}
      onPointerMove={(event) => {
        const start = origin.current;
        if (start === null) return;
        const delta = position(event) - start.at;
        setPanelSize(panel, start.size + (invert ? -delta : delta));
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
      // Double-click restores the default width, which is the only cheap way
      // back from a drag that went somewhere silly.
      onDoubleClick={() => setPanelSize(panel, limits.initial)}
      className={cx(
        "group z-10 flex touch-none items-center justify-center",
        axis === "x" ? "cursor-col-resize" : "cursor-row-resize",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          // Invisible until pointed at, so three permanent lines do not divide
          // the workspace into boxes — but discoverable the moment you go near.
          "group-hover:bg-accent/60 group-data-[dragging]:bg-accent rounded-full bg-transparent transition-colors",
          axis === "x" ? "h-full w-0.5" : "h-0.5 w-full",
        )}
      />
    </div>
  );
}

/* ---------------------------------------------------------------- status -- */

/**
 * The single live region.
 *
 * One per document, mounted for the life of the app: a region added at the same
 * time as its text is not announced, so every `announce()` has to land in a node
 * that was already there (§17).
 */
function StatusRegion() {
  const messages = useMessages();
  const offer = useUndoOffer();
  const dismissMessage = useWorkspace((state) => state.dismissMessage);
  const takeUndo = useWorkspace((state) => state.takeUndo);
  const dismissUndo = useWorkspace((state) => state.dismissUndo);
  const trouble = useSpotifyDevices((state) => state.trouble);

  /*
   * What is drawn: one card for each thing there is to say, however often it
   * was said (`status-cards.ts`). Worked out as the messages change and not in
   * an effect, or the copy would be on screen for a frame.
   */
  const [drawn, setDrawn] = useState({ messages, status: nextCards(NO_CARDS, messages) });
  if (drawn.messages !== messages) {
    setDrawn({ messages, status: nextCards(drawn.status, messages) });
  }
  const { cards, stale } = drawn.status;

  // The store holds three at the most. A copy left in it would push out a
  // failure that nobody has read.
  useEffect(() => {
    for (const id of stale) dismissMessage(id);
  }, [stale, dismissMessage]);

  /*
   * Informational messages clear themselves; failures do not, and an offer
   * never does.
   *
   * A failure that fades is a failure the DJ can miss entirely, and this is
   * the surface that reports a rolled-back write — the one thing they must
   * not learn about by noticing later. Successes are the opposite: leaving
   * "Added to the set" on screen turns confirmation into clutter. An offer is
   * neither: it needs time to be taken.
   *
   * One timer per message, held in a ref rather than restarted by the effect,
   * because a message arriving beside an older one must not extend the older
   * one's life.
   */
  const timers = useRef(new Map<number, number>());
  useEffect(() => {
    const live = new Set(messages.map((message) => message.id));
    for (const [id, handle] of timers.current) {
      if (live.has(id)) continue;
      window.clearTimeout(handle);
      timers.current.delete(id);
    }
    for (const message of messages) {
      if (!message.transient || timers.current.has(message.id)) continue;
      timers.current.set(
        message.id,
        window.setTimeout(() => {
          timers.current.delete(message.id);
          dismissMessage(message.id);
        }, MESSAGE_TTL_MS),
      );
    }
  }, [messages, dismissMessage]);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const handle of pending.values()) window.clearTimeout(handle);
      pending.clear();
    };
  }, []);

  /*
   * What the live region is currently saying.
   *
   * Messages and offers share one monotonic counter, so "newest" is a
   * comparison rather than a guess, and the region only ever re-keys on an id
   * it has not spoken — dismissing one of three standing messages must not
   * make the reader recite the remaining two.
   */
  const [spoken, setSpoken] = useState<{
    /** Counts what has been said. */
    turn: number;
    /** The newest message or offer that has been. */
    id: number;
    /** What was last being done about Spotify not being open. */
    trouble: SpotifyTrouble | null;
    text: string;
  }>({ turn: 0, id: 0, trouble: null, text: "" });
  useEffect(() => {
    /*
     * Every message that has not been spoken yet, not just the newest.
     *
     * While the channel was one slot, "speak the newest" and "speak all of
     * them" were the same sentence. The stack broke that: `MESSAGE_CAP` is 3
     * and a failure never fades, so three can stand at once — and each card's
     * text carries `aria-hidden` because the live region is what announces, so
     * an unspoken message existed nowhere in the accessibility tree at all. It
     * is reachable from code written in this pass: the canvas announces
     * "Connection cancelled." and the link-tool hint in one synchronous
     * handler, and only the second was heard.
     *
     * The offer is folded in by id rather than handled separately, so the
     * reader hears things in the order they happened.
     */
    const unspoken: Array<{ id: number; text: string }> = messages
      .filter((message) => message.id > spoken.id)
      .map((message) => ({
        id: message.id,
        text: message.tone === "failure" ? `Failed: ${message.message}` : message.message,
      }));

    if (offer !== null && offer.id > spoken.id) {
      // The offer's own sentence plus the recovery, because the offer is the
      // only thing on screen that says a recovery exists.
      unspoken.push({ id: offer.id, text: `${offer.message} ${offer.label} is available.` });
    }

    if (unspoken.length === 0 && trouble === spoken.trouble) return;
    unspoken.sort((a, b) => a.id - b.id);
    const texts = unspoken.map((entry) => entry.text);
    // After the failure it is about.
    texts.push(...troubleNews(spoken.trouble, trouble));
    setSpoken({
      turn: texts.length === 0 ? spoken.turn : spoken.turn + 1,
      id: unspoken.at(-1)?.id ?? spoken.id,
      trouble,
      text: texts.length === 0 ? spoken.text : texts.join(" "),
    });
  }, [messages, offer, trouble, spoken]);

  return (
    <>
      {/* The live region proper: one per document, mounted for the life of the
          app and never conditionally rendered, because a region added at the
          same time as its text is not announced (§17). The visible surface
          below is a separate node, so dismissing it never mutes the reader. */}
      <div role="status" aria-live="polite" className="sr-only">
        {/* Keyed on a counter, not the message. A live region only
            speaks when its content changes, so pressing the same inert control
            twice used to be silent — the second announce wrote an equal string
            and the text node never mutated. Re-keying mounts a fresh node. */}
        <span key={spoken.turn}>{spoken.text}</span>
      </div>

      {/* Bottom-right of the shell, over the canvas so it reads from any panel
          without moving layout. The offer sits last so it stays anchored to
          the corner while transient messages come and go above it — a
          recovery control that moves under the cursor is one that gets
          mis-hit. Above the booth overlay (z-50), because the booth announces
          with no other visible feedback and an occluded toast is no toast. */}
      <div className="pointer-events-none fixed right-3 bottom-3 z-[60] flex max-h-[min(70vh,34rem)] flex-col items-end gap-2">
        {/*
         * The messages scroll; the offer does not.
         *
         * Three non-fading failures plus an offer is reachable — `MESSAGE_CAP`
         * is 3 and `announceFailure` never expires — and at booth density each
         * card is 24px type in a 544px box, which walked the column off the top
         * of a short display taking its Dismiss buttons with it. The column
         * owns its own overflow, so The Viewport Rule is untouched. The
         * recovery is anchored outside the scroller because a control that can
         * scroll out of reach is not a recovery.
         */}
        <div className="pointer-events-auto flex min-h-0 flex-col items-end gap-2 overflow-y-auto">
          {cards.map((card) => {
            const about = trouble?.message === card.message ? trouble : null;
            const update = about?.update ?? null;
            return (
              <StatusCard
                key={card.key}
                // Spotify is open by now, which is no failure.
                tone={update === null ? card.tone : "info"}
                message={update ?? card.message}
                times={card.times}
                onDismiss={() => dismissMessage(card.id)}
              >
                {about !== null && <DeviceTrouble trouble={about} />}
              </StatusCard>
            );
          })}
        </div>

        {offer !== null && (
          <StatusCard
            tone={offer.tone}
            message={offer.message}
            onDismiss={dismissUndo}
            action={
              <Button
                onPress={takeUndo}
                // Named for what it undoes. "Undo" alone, reached by tab with
                // no surrounding context, does not say what is about to change.
                aria-label={`${offer.label}: ${offer.message}`}
                className="text-accent-text hover:bg-accent-muted rounded-control shrink-0 px-1.5 py-0.5 text-label font-medium"
              >
                {offer.label}
              </Button>
            }
          />
        )}
      </div>
    </>
  );
}

/**
 * One card in the status stack.
 *
 * Not aria-hidden as a whole. It was, on the reasoning that the live region
 * already speaks the message and two nodes would say it twice. But a card can
 * hold focusable controls, and `aria-hidden` over a focusable subtree is
 * invalid ARIA: the buttons stay in the tab order while being absent from the
 * accessibility tree, so a screen-reader user lands on an Undo they are never
 * told about — the one recovery the whole surface exists to offer.
 *
 * The duplicate-speech problem is solved where it actually lives: the
 * *message text* carries `aria-hidden`, since the live region announces it,
 * while the controls stay reachable and named.
 */
function StatusCard({
  tone,
  message,
  times = 1,
  onDismiss,
  action,
  children,
}: {
  tone: StatusTone;
  message: string;
  /** How often it has happened while the card was up. Only said of a failure. */
  times?: number;
  onDismiss: () => void;
  action?: ReactNode;
  /** Under the message: more to do about it than one button. */
  children?: ReactNode;
}) {
  const isFailure = tone === "failure";

  return (
    <div
      className={cx(
        // Two caps, not one. `--spacing-toast-max` is 380px at the desk and
        // 544px in the booth — and the toast deliberately renders above the
        // booth overlay, so it inherits booth density wherever the booth is
        // open, including the compact layout the booth can be entered from.
        // 544px inside a `fixed right-3` container on a 390px viewport
        // overflows the *left* edge, and `body` has `overflow: hidden`, so
        // there is no scroll to recover it — on the one channel that reports a
        // rolled-back write. The vw ceiling gives the venue monitor its full
        // width and the phone a readable one.
        "bg-surface-overlay rounded-card pointer-events-auto flex max-w-[min(var(--spacing-toast-max),calc(100vw-1.5rem))] items-start gap-2 border py-2 pr-2 pl-3 shadow-lg shadow-black/40",
        // The word carries the severity; the hue only reinforces it (§17).
        isFailure ? "border-danger/50" : "border-border",
      )}
    >
      {isFailure && (
        <span aria-hidden="true" className="text-danger mt-px shrink-0 text-label font-medium">
          {times === 1 ? "Failed" : `Failed ${times} times`}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p aria-hidden="true" className="text-ink text-label leading-relaxed">
          {message}
        </p>
        {children}
      </div>

      {action}

      {/* `size-target`, not `size-5`. 20px is under SC 2.5.8's floor, and this
          is the one control in the product that is deliberately presented
          *inside* the booth scene — where every token around it says 48px and
          the hand is travelling between a mixer and a laptop in the dark. The
          glyph stays small; the target is what grows. */}
      <Button
        onPress={onDismiss}
        aria-label="Dismiss message"
        className="text-ink-subtle hover:bg-surface-hover hover:text-ink rounded-control grid size-target shrink-0 place-items-center"
      >
        <X size={12} aria-hidden="true" />
      </Button>
    </div>
  );
}

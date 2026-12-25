import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { useGridList, useGridListItem } from "react-aria";
import { useListState, type Key, type ListState, type Node, type Selection } from "react-stately";
import {
  Button,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Menu,
  MenuItem,
  MenuTrigger,
  NumberField,
  Popover,
  SearchField,
  Select,
  SelectValue,
  ToggleButton,
} from "react-aria-components";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Check,
  ChevronDown,
  Ellipsis,
  Music4,
  PanelLeftClose,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  Artwork,
  Bpm,
  CamelotKey,
  EmptyState,
  EnergyDots,
  Panel,
  SourceDot,
  Truncate,
  cx,
} from "../primitives.js";
import { Hint, IconButton, SpotifyMark, Waveform } from "../ui.js";
import { EMPTY_FILTERS, useWorkspace, type LibraryFilters } from "../../state/workspace.js";
import { placeTrack, placeTracks } from "../../state/place-tracks.js";
import { MAX_NODES_PER_BATCH } from "../../lib/graph-api.js";
import {
  TRACK_LIST_MIME,
  TrackCollection,
  TrackKeyboardDelegate,
  mirrorStoreSelection,
  primaryTrack,
  pruneSelection,
  selectedTracks,
} from "../../lib/library-selection.js";
import { spotifyClause, spotifyNote } from "../../lib/track-source.js";
import { byHandClause, peaksAreInvented } from "../../lib/workspace-data.js";
import { MAX_LIBRARY_TRACKS } from "../../lib/track-paging.js";
import type { WorkspaceTrack } from "../../lib/workspace-data.js";
import { DEMO_IMPORT_HINT, useSeratoImport } from "../../state/use-serato-import.js";
import { useLibrarySort } from "../../state/use-library-sort.js";
import {
  SORT_FIELDS,
  availableSortFields,
  camelotOrder,
  describeSort,
  sortTracks,
  type SortField,
} from "../../lib/library-sort.js";
import { ByHand } from "../tempo/by-hand.js";
import { DEMO_TEMPO_HINT, useSetTempo } from "../tempo/set-tempo.js";
import { settleLibraryRequest, useLibraryRequest } from "./library-commands.js";
import { useNoTempoFilter } from "./no-tempo-filter.js";
import { honouredSort, matches } from "./shown-songs.js";
import { SpotifyImportButton } from "./spotify-import.js";
import { MENU_ITEM, MENU_POPOVER } from "../timeline/effect-menu.js";

/**
 * The track library.
 *
 * Reads and writes the workspace store directly rather than taking props: §13
 * requires the library, canvas, timeline, and inspector to agree on the
 * selection at all times, and a panel that owns a copy of it is a panel that
 * can disagree.
 */

/* --------------------------------------------------------------- filters -- */

/** Sentinel for "no constraint". A `Select` key cannot be null. */
/**
 * The import buttons in the panel's footer. Shared so the two sources cannot
 * drift into looking like a primary and a secondary; why it is an outline is
 * explained where the first one is rendered.
 */
const IMPORT_BUTTON_CLASS =
  "border-border bg-surface-raised text-ink-muted hover:border-border-strong hover:text-ink rounded-control flex w-full items-center justify-center gap-1.5 border px-2 py-1.5 text-body transition-colors disabled:opacity-60";

const ANY = "any";

interface Option {
  readonly id: string;
  readonly label: string;
}

const COLLECTIONS: readonly Option[] = [
  { id: "all", label: "All Tracks" },
  { id: "canvas", label: "On Canvas" },
  { id: "set", label: "In Active Set" },
  { id: "unplaced", label: "Not on Canvas" },
];

const SOURCES: readonly Option[] = [
  { id: ANY, label: "Any source" },
  { id: "local", label: "Local file" },
  { id: "streaming", label: "Streaming only" },
  { id: "missing", label: "File missing" },
];

const MIN_ENERGY: readonly Option[] = [
  { id: ANY, label: "Any energy" },
  ...Array.from({ length: 5 }, (_, index) => ({
    id: String(index + 1),
    label: `${index + 1}+`,
  })),
];

const FILTER_KEYS = Object.keys(EMPTY_FILTERS) as Array<keyof LibraryFilters>;

function hasActiveFilters(filters: LibraryFilters): boolean {
  return FILTER_KEYS.some((key) => filters[key] !== EMPTY_FILTERS[key]);
}

/* ------------------------------------------------------------ windowing -- */

const ROW_HEIGHT = 64;
/** Rows rendered beyond each edge, so a fast flick never shows a blank band. */
const OVERSCAN = 5;

/**
 * The row's accessible name.
 *
 * Stated rather than derived from the row's contents. The title, the artist and
 * the two metric spans sit adjacent with no text between them, so the computed
 * name fuses into "AwakeSolomun1246A" — four fields announced as one word.
 *
 * An unknown value drops its clause instead of contributing the em dash the row
 * renders. A name is read aloud in sequence, and the list is scanned rather than
 * read, so silence is both the honest mark for an absent value and the shorter
 * one.
 */
function rowLabel(track: WorkspaceTrack): string {
  const parts = [`${track.title} by ${track.artist}`];
  if (track.bpm !== null) {
    parts.push(`${Math.round(track.bpm)} BPM${byHandClause(track, "bpm")}`);
  }
  if (track.keySignature) {
    parts.push(`Camelot key ${track.keySignature}${byHandClause(track, "keySignature")}`);
  }
  // EnergyDots' own wording and rounding, so the count a reader hears and the
  // count a reader sees can never disagree.
  if (track.energy !== null) parts.push(`energy ${Math.round(track.energy)} of 5`);
  // Only the two states that change what the DJ can do with the track. A local
  // file is the unremarkable case, and naming it on every row is noise — but
  // the missing case is otherwise carried by a dimmed row, which is nothing a
  // screen reader can perceive.
  // The service by name where it is known: it is what Play will need.
  const spotify = spotifyNote(track);
  if (spotify !== null) parts.push(spotifyClause(spotify));
  else if (track.source === "streaming") parts.push("streaming only");
  if (track.source === "missing") parts.push("file missing");
  return parts.join(", ");
}

/* --------------------------------------------------------------- controls -- */

function FilterSelect({
  label,
  value,
  options,
  onChange,
  hideLabel = false,
  prefix,
}: {
  label: string;
  value: string;
  options: readonly Option[];
  onChange: (id: string) => void;
  hideLabel?: boolean;
  /**
   * A visible word ahead of the value, for a select whose label is hidden but
   * whose value alone would not say what it controls — "BPM" could be a filter
   * as easily as an order. Visual only: React Aria names the trigger from the
   * value and the hidden label, so a reader already hears "BPM, Sort by".
   */
  prefix?: string;
}) {
  return (
    <Select
      selectedKey={value}
      onSelectionChange={(key) => onChange(String(key))}
      className="flex min-w-0 flex-col gap-1"
    >
      <Label
        className={
          hideLabel
            ? "sr-only"
            : "text-ink-subtle text-section font-medium uppercase"
        }
      >
        {label}
      </Label>
      <Button className="border-border bg-surface-raised text-ink hover:border-border-strong rounded-control flex w-full items-center justify-between gap-1 border px-2 py-1 text-body transition-colors">
        <span className="flex min-w-0 items-baseline gap-1">
          {prefix && (
            <span aria-hidden="true" className="text-ink-subtle shrink-0">
              {prefix}
            </span>
          )}
          <SelectValue className="min-w-0 truncate" />
        </span>
        <ChevronDown size={13} className="text-ink-subtle shrink-0" aria-hidden="true" />
      </Button>
      <Popover className="border-border bg-surface-overlay rounded-card z-50 w-[var(--trigger-width)] border p-1 shadow-2xl">
        <ListBox className="max-h-64 overflow-y-auto outline-none">
          {options.map((option) => (
            <ListBoxItem
              key={option.id}
              id={option.id}
              textValue={option.label}
              className="text-ink data-[focused]:bg-surface-raised flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1 text-body outline-none"
            >
              {({ isSelected }) => (
                <>
                  <span className="min-w-0 truncate">{option.label}</span>
                  {/* A tick, not a tint: §17 forbids the current option being
                      distinguishable by hue alone. */}
                  {isSelected && (
                    <Check size={12} className="text-accent-text shrink-0" aria-hidden="true" />
                  )}
                </>
              )}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </Select>
  );
}

function BpmField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  return (
    <NumberField
      // React Stately spells "empty" as NaN; null is our store's spelling.
      value={value ?? Number.NaN}
      onChange={(next) => onChange(Number.isNaN(next) ? null : next)}
      minValue={60}
      maxValue={220}
      step={1}
      formatOptions={{ maximumFractionDigits: 0, useGrouping: false }}
      className="flex min-w-0 flex-col gap-1"
    >
      <Label className="text-ink-subtle text-section font-medium uppercase">
        {label}
      </Label>
      <Input
        placeholder="—"
        className="border-border bg-surface-raised text-ink placeholder:text-ink-subtle focus:border-accent rounded-control w-full border px-2 py-1 text-body tabular-nums outline-none"
      />
    </NumberField>
  );
}

/* -------------------------------------------------------------------- row -- */

interface LibraryRowProps {
  readonly node: Node<WorkspaceTrack>;
  readonly state: ListState<WorkspaceTrack>;
  /** Position in the filtered, sorted list — the row's place in the scroll. */
  readonly index: number;
  /** True while two or more rows are selected, which is when the tick shows. */
  readonly inGroup: boolean;
  readonly isDragging: boolean;
  readonly onAdd: (track: WorkspaceTrack) => void;
  /** Null in the demo, whose songs cannot be changed. */
  readonly onSetTempo: ((track: WorkspaceTrack) => void) | null;
  readonly onDragStart: (event: DragEvent<HTMLDivElement>, track: WorkspaceTrack) => void;
  readonly onDragEnd: () => void;
}

/**
 * One track, as a row of React Aria's grid list.
 *
 * The row is the focus and selection target; React Aria gives it the roving
 * tab stop, `aria-selected`, and the pointer and keyboard conventions (see
 * `library-selection.ts`). The controls are cell children reached with
 * ArrowRight, as the grid pattern has it, rather than more tab stops per row.
 */
function LibraryRow({
  node,
  state,
  index,
  inGroup,
  isDragging,
  onAdd,
  onSetTempo,
  onDragStart,
  onDragEnd,
}: LibraryRowProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  // `isVirtualized` is left off: with it, React Aria computes `aria-rowindex`
  // by spreading the whole collection on every row render — 50,000 entries,
  // per row, per frame. The index is already known here, so it is stated.
  const { rowProps, gridCellProps, isSelected } = useGridListItem({ node }, state, ref);
  const track = node.value!;
  const isMissing = track.source === "missing";
  // No plan to read in the library: the mark says where the song is, and
  // leaves whether Play will skip it to the set.
  const spotify = spotifyNote(track);

  return (
    <div
      {...rowProps}
      ref={ref}
      aria-rowindex={index + 1}
      // `draggable` on the row itself: React Aria's press handling leaves the
      // pointer-down alone on a draggable element so the browser can start
      // the drag, and selection waits for the release (`shouldSelectOnPressUp`)
      // so dragging a selected row does not first collapse the group to it.
      draggable
      onDragStart={(event) => onDragStart(event, track)}
      onDragEnd={onDragEnd}
      // Absolutely placed rather than translated as a block, so the focused
      // row can stay mounted at its own offset while it is scrolled out of
      // the window — it holds the list's only tab stop.
      style={{ position: "absolute", top: index * ROW_HEIGHT, left: 0, right: 0, height: ROW_HEIGHT }}
      className="rounded-md px-2 py-1"
    >
      <div
        {...gridCellProps}
        className={cx(
          // `pr-9` reserves the lane the add control occupies, so it never
          // lands on top of the tempo/key readout.
          "relative flex h-full w-full cursor-grab items-center gap-2 rounded-md border pr-9 pl-2 text-left transition-colors",
          // Selection is a violet tint with the accent border — never a
          // saturated fill: a selected row must still read as a row.
          isSelected
            ? "border-accent bg-surface-selected"
            : "border-border bg-surface-raised/45 hover:border-border-strong hover:bg-surface-hover",
          isMissing && "opacity-60",
          isDragging && "opacity-40",
        )}
      >
        {/* `flex`, so the artwork stays a flex item: it is a span sized by
            inline width and height, which an inline box ignores. */}
        <span className="relative flex shrink-0">
          <Artwork seed={track.id} size="44px" />
          {/* The non-colour half of group membership (§17). One selected row
              is carried by the border and tint like every other selection;
              once several are, a tick on each is what survives greyscale and
              lets the DJ count the group at a glance. */}
          {inGroup && isSelected && (
            <span
              aria-hidden="true"
              className="bg-accent text-ink absolute -top-1 -left-1 grid size-4 place-items-center rounded-full"
            >
              <Check size={11} strokeWidth={3} />
            </span>
          )}
        </span>

        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <Truncate className="text-ink text-body leading-4 font-medium">{track.title}</Truncate>
          <Truncate className="text-ink-muted text-label leading-[13px]">{track.artist}</Truncate>
          {/* `peaksAreInvented`, not `isMissing`. This row asked "is the file
              missing" while the node and the timeline card asked "is there a
              local file", so a streaming track painted a bright energy hue
              here and a dim one on the canvas — visible side by side on a
              wide layout, and against the commitment that a track reads
              identically on all four surfaces. */}
          <Waveform
            trackId={track.id}
            bars={24}
            ask="kept"
            energy={track.energy}
            muted={peaksAreInvented(track.source)}
            {...(isSelected ? { color: "var(--color-waveform-active)" } : {})}
          />
        </span>

        <span className="flex shrink-0 flex-col items-end gap-1">
          <span className="flex items-center gap-1.5">
            {track.bpm === null && onSetTempo !== null ? (
              // In place of the dash, and one word, so that it takes no more of
              // the title than a tempo would: a DJ working through these has
              // the title and nothing else to know a song by.
              <Hint label="Set the tempo">
                <Button
                  excludeFromTabOrder
                  aria-label={`Set the tempo of ${track.title}`}
                  onPress={() => onSetTempo(track)}
                  className="border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control h-6 border px-1.5 text-label transition-colors"
                >
                  Set
                </Button>
              </Hint>
            ) : (
              <ByHand track={track} field="bpm">
                <Bpm value={track.bpm} />
              </ByHand>
            )}
            <ByHand track={track} field="keySignature">
              <CamelotKey value={track.keySignature} />
            </ByHand>
          </span>
          <span className="flex items-center gap-1.5">
            <EnergyDots value={track.energy} size="5px" />
            {/* The cloud where the ring was. The ring said "streaming" in
                seven pixels; the row's name says "on Spotify" in words. */}
            {spotify === null ? (
              <SourceDot source={track.source} />
            ) : (
              <SpotifyMark note={spotify} form="tag" isNamed />
            )}
          </span>
        </span>

        <span className="absolute inset-y-0 right-1.5 flex flex-col justify-center">
          {/* The single-track place, for a pointer that does not double-click
              and a keyboard that reaches it with ArrowRight. Enter on the row
              does the same — or places the whole group when the row is part of
              one. */}
          <Button
            excludeFromTabOrder
            aria-label={`Add ${track.title} to canvas`}
            onPress={() => onAdd(track)}
            className={ROW_CONTROL}
          >
            <Plus size={14} aria-hidden="true" />
          </Button>
          <RowMenu track={track} onAdd={onAdd} onSetTempo={onSetTempo} />
        </span>
      </div>
    </div>
  );
}

const ROW_CONTROL =
  "text-ink-subtle hover:bg-surface-hover hover:text-ink rounded-control grid size-6 place-items-center transition-colors";

/** Everything that can be done to one track from its row. */
function RowMenu({
  track,
  onAdd,
  onSetTempo,
}: Pick<LibraryRowProps, "onAdd" | "onSetTempo"> & { track: WorkspaceTrack }) {
  const announce = useWorkspace((state) => state.announce);
  return (
    <MenuTrigger>
      <Button
        excludeFromTabOrder
        aria-label={`More for ${track.title}`}
        className={ROW_CONTROL}
      >
        <Ellipsis size={14} aria-hidden="true" />
      </Button>
      <Popover placement="bottom end" className={MENU_POPOVER}>
        <Menu aria-label={`More for ${track.title}`} className="outline-none">
          <MenuItem
            onAction={() => (onSetTempo === null ? announce(DEMO_TEMPO_HINT) : onSetTempo(track))}
            className={MENU_ITEM}
          >
            Set tempo and key…
          </MenuItem>
          <MenuItem onAction={() => onAdd(track)} className={MENU_ITEM}>
            Add to canvas
          </MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

/* ------------------------------------------------------------------ panel -- */

export function LibraryPanel() {
  const tracks = useWorkspace((state) => state.tracks);
  const libraryTruncated = useWorkspace((state) => state.libraryTruncated);
  const nodes = useWorkspace((state) => state.nodes);
  const setItems = useWorkspace((state) => state.set.items);
  const filters = useWorkspace((state) => state.filters);
  const selectedTrackId = useWorkspace((state) => state.selectedTrackId);
  const multiSelectedTrackIds = useWorkspace((state) => state.multiSelectedTrackIds);
  const setFilters = useWorkspace((state) => state.setFilters);
  const resetFilters = useWorkspace((state) => state.resetFilters);
  const selectTrack = useWorkspace((state) => state.selectTrack);
  const announce = useWorkspace((state) => state.announce);
  const togglePanel = useWorkspace((state) => state.togglePanel);
  const isLive = useWorkspace((state) => state.source === "live");
  const noTempoOnly = useNoTempoFilter((state) => state.isOn);
  const turnNoTempoOnly = useNoTempoFilter((state) => state.turn);
  const openSetTempo = useSetTempo((state) => state.open);
  const goThroughTempos = useSetTempo((state) => state.goThrough);
  const seratoImport = useSeratoImport();

  // Memoised on the store's own arrays rather than read through
  // `usePlacedTrackIds`, which builds a fresh set every render: the visible
  // list below is memoised on these, and the selection's collection on that.
  const placed = useMemo(() => new Set(nodes.map((node) => node.trackId)), [nodes]);
  const inSet = useMemo(() => new Set(setItems.map((item) => item.trackId)), [setItems]);
  const [storedSort, setSort] = useLibrarySort();

  const [searchOpen, setSearchOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dragging, setDragging] = useState<ReadonlySet<string>>(() => new Set());

  const gridRef = useRef<HTMLDivElement | null>(null);
  const viewportObserver = useRef<ResizeObserver | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(ROW_HEIGHT * 8);

  // Option lists are derived, never authored — a genre that exists only in the
  // data would otherwise be unfilterable, and one that no longer exists would
  // sit in the menu returning nothing.
  const genres = useMemo(
    () =>
      [...new Set(tracks.map((track) => track.genre))]
        .filter((genre): genre is string => genre !== null)
        .sort((a, b) => a.localeCompare(b)),
    [tracks],
  );
  const keys = useMemo(() => {
    const distinct = new Set<string>();
    for (const track of tracks) if (track.keySignature) distinct.add(track.keySignature);
    return [...distinct].sort((a, b) => camelotOrder(a) - camelotOrder(b));
  }, [tracks]);

  const sortFields = useMemo(() => availableSortFields(tracks), [tracks]);
  const sort = useMemo(() => honouredSort(storedSort, tracks), [storedSort, tracks]);
  const sortOptions = useMemo(
    () => sortFields.map((field) => ({ id: field, label: SORT_FIELDS[field].label })),
    [sortFields],
  );
  const directionLabel = SORT_FIELDS[sort.field].directions[sort.direction];

  // Sorted once per change of library or order, then filtered once per change
  // of filter or membership. Filtering a sorted list keeps its order, so the
  // two compose without re-sorting. `sort` is either the hook's state or the
  // DEFAULT_SORT constant, so its identity only changes when the order does.
  const sorted = useMemo(() => sortTracks(tracks, sort), [tracks, sort]);
  const matching = useMemo(
    () => sorted.filter((track) => matches(track, filters, placed, inSet)),
    [sorted, filters, placed, inSet],
  );
  // Counted among what the other filters let through, so that the number is
  // how many rows turning this on will leave.
  const withoutTempo = useMemo(() => matching.filter((track) => track.bpm === null), [matching]);
  const visible = noTempoOnly ? withoutTempo : matching;
  const isTempoMissing = useMemo(() => tracks.some((track) => track.bpm === null), [tracks]);
  const total = visible.length;
  const collection = useMemo(() => new TrackCollection(visible, rowLabel), [visible]);

  /* Selection ------------------------------------------------------------ */

  // Opens on the store's selection, so the row the inspector describes is the
  // row that is lit.
  const [selection, setSelection] = useState<ReadonlySet<Key>>(
    () => new Set(selectedTrackId === null ? [] : [selectedTrackId]),
  );
  const stateRef = useRef<ListState<WorkspaceTrack> | null>(null);

  /**
   * Takes React Aria's new selection and tells the store which track is now
   * the one to inspect.
   *
   * The store hears about one track, not the group: the library's group may
   * hold tracks the canvas cannot show, and the canvas's own group is what
   * `multiSelectedTrackIds` means. Writing it also drops any canvas group, so
   * the two surfaces never show two different groups at once.
   */
  const commitSelection = (next: Selection) => {
    const chosenKeys: ReadonlySet<Key> = next === "all" ? new Set(collection.getKeys()) : next;
    setSelection(chosenKeys);
    const focused = stateRef.current?.selectionManager.focusedKey ?? null;
    const primary = primaryTrack(selectedTracks(visible, chosenKeys), focused);
    const store = useWorkspace.getState();
    if (primary === null) {
      // Escape or "Clear selection": the inspector lets go too, or the
      // mirror below would hand the row straight back.
      if (store.selectedTrackId !== null || store.multiSelectedTrackIds.length > 0) {
        selectTrack(null);
      }
      return;
    }
    if (primary !== store.selectedTrackId || store.multiSelectedTrackIds.length > 0) {
      selectTrack(primary);
    }
  };

  const state = useListState<WorkspaceTrack>({
    collection,
    selectionMode: "multiple",
    // Click selects one, Cmd/Ctrl-click toggles, Shift-click extends; arrow
    // keys move the selection. The desktop convention, not checkbox mode.
    selectionBehavior: "replace",
    selectedKeys: selection,
    onSelectionChange: commitSelection,
  });
  stateRef.current = state;

  // Mirrors selections made on the canvas and the timeline, and lets go of
  // rows a filter has just hidden (`pruneSelection` says why).
  useEffect(() => {
    setSelection((current) => {
      const mirrored =
        mirrorStoreSelection({ selectedTrackId, multiSelectedTrackIds }, current) ?? current;
      return pruneSelection(mirrored, collection);
    });
  }, [collection, selectedTrackId, multiSelectedTrackIds]);

  const chosen = useMemo(() => selectedTracks(visible, selection), [visible, selection]);
  const toPlace = chosen.filter((track) => !placed.has(track.id));
  const alreadyOnCanvas = chosen.length - toPlace.length;
  const tooMany = toPlace.length > MAX_NODES_PER_BATCH;

  function placeSelected() {
    placeTracks(chosen.map((track) => track.id));
  }

  /* Windowing ------------------------------------------------------------ */

  const filtered = hasActiveFilters(filters) || noTempoOnly;

  function clearFilters() {
    resetFilters();
    turnNoTempoOnly(false);
  }

  // The stored offset outlives the list it was measured against: narrowing a
  // filter shrinks the content under a viewport that is still scrolled down, and
  // an unclamped start index then runs past `last` and slices out nothing at all
  // while the header still reports matches.
  const maxScrollTop = Math.max(0, total * ROW_HEIGHT - viewportHeight);
  const windowTop = Math.min(scrollTop, maxScrollTop);

  const first = Math.max(0, Math.floor(windowTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(total, Math.ceil((windowTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN);

  /*
   * The rows to mount: the window, plus the focused row wherever it is.
   *
   * The focused row holds the list's only tab stop. Unmounting it when it
   * scrolls out of the window would take the whole library out of the tab
   * order, and an arrow key pressed on it would have nothing to move from.
   */
  const focusedKey = state.selectionManager.focusedKey;
  const focusedIndex = focusedKey === null ? -1 : collection.indexOf(focusedKey);
  const indices: number[] = [];
  for (let index = first; index < last; index += 1) indices.push(index);
  if (focusedIndex >= 0 && (focusedIndex < first || focusedIndex >= last)) {
    indices.push(focusedIndex);
  }

  const pageSize = useRef(8);
  pageSize.current = Math.max(1, Math.floor(viewportHeight / ROW_HEIGHT) - 1);
  const keyboardDelegate = useMemo(
    () => new TrackKeyboardDelegate(collection, () => pageSize.current),
    [collection],
  );

  const { gridProps } = useGridList<WorkspaceTrack>(
    {
      "aria-label": "Tracks",
      // States the row count to assistive tech, since most rows are not in
      // the DOM to be counted.
      isVirtualized: true,
      keyboardDelegate,
      shouldSelectOnPressUp: true,
      // Double-click or Enter. On a row inside a group it places the group —
      // Enter on one of several selected files opens them all, which is the
      // convention this follows.
      onAction: (key) => {
        const track = collection.getItem(key)?.value;
        if (!track) return;
        if (chosen.length > 1 && chosen.some((member) => member.id === track.id)) {
          placeSelected();
        } else {
          addToCanvas(track);
        }
      },
    },
    state,
    gridRef,
  );

  /**
   * Binds the height observer to whichever scroll container is currently mounted.
   *
   * A callback ref rather than a mount effect: the container only exists while
   * something matches, so filtering to zero results and back replaces the node.
   * A `[]` effect would stay bound to the first one and leave the height frozen
   * at whatever the detaching element last reported.
   */
  const attachList = useCallback((element: HTMLDivElement | null) => {
    viewportObserver.current?.disconnect();
    viewportObserver.current = null;
    gridRef.current = element;
    if (element === null) return;
    // A fresh container starts at the top; the previous one's offset would
    // translate the rows away from where the browser is actually looking.
    setScrollTop(element.scrollTop);
    const observer = new ResizeObserver((entries) => {
      const height = entries[0]?.contentRect.height ?? 0;
      // A detaching element reports 0×0. Storing that would poison the window
      // for the rest of the session.
      if (height > 0) setViewportHeight(height);
    });
    observer.observe(element);
    viewportObserver.current = observer;
  }, []);

  /*
   * Requests from the command palette: open the search, or show a track.
   *
   * Handled a frame after the render that sees them. The palette asks the
   * layout to bring the library forward in the same breath, and on a phone or
   * a tablet the panel is hidden, inert or not yet mounted until that lands —
   * a focus call made sooner goes nowhere and says nothing.
   */
  const libraryRequest = useLibraryRequest();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const request = libraryRequest;
    if (request === null) return;

    if (request.kind === "search") {
      if (!searchOpen) {
        setSearchOpen(true);
        return;
      }
      const frame = requestAnimationFrame(() => {
        const input = searchInputRef.current;
        if (input === null) return;
        settleLibraryRequest(request);
        input.focus();
        input.select();
      });
      return () => cancelAnimationFrame(frame);
    }

    const index = visible.findIndex((track) => track.id === request.trackId);
    if (index === -1) {
      const track = tracks.find((candidate) => candidate.id === request.trackId);
      if (track && filtered) {
        // Clearing is the honest way to show it: a track the filters hide is
        // still in the library. Said aloud, because the list just changed.
        clearFilters();
        announce(`Cleared the library filters to show ${track.title}.`);
        return;
      }
      settleLibraryRequest(request);
      announce("That track is no longer in the library.");
      return;
    }

    const frame = requestAnimationFrame(() => {
      settleLibraryRequest(request);
      // Through the store, so the mirror effect lights the row and the
      // inspector follows, exactly as a click on the canvas would.
      selectTrack(request.trackId);
      // Centred rather than scrolled just into view: the DJ asked for this
      // row, so it should not arrive pinned to an edge.
      const element = gridRef.current;
      if (element) {
        const top = Math.max(0, index * ROW_HEIGHT - (element.clientHeight - ROW_HEIGHT) / 2);
        element.scrollTop = top;
        setScrollTop(element.scrollTop);
      }
      // The focused row is always mounted (see the window above), and React
      // Aria moves DOM focus to it once it is both focused and rendered.
      state.selectionManager.setFocused(true);
      state.selectionManager.setFocusedKey(request.trackId);
    });
    return () => cancelAnimationFrame(frame);
  });

  /*
   * Closing the dialog gives the focus back to what opened it. Here that has
   * often gone: the button with the tempo it asked for, and the whole row
   * while only songs with no tempo are listed. So the focus goes to the row in
   * that place, which is the next one to do. The dialog may have gone on to
   * other songs, and then it is the place of the last. Not for a dialog that
   * was opened from somewhere else, whose focus is no business of the
   * library's.
   */
  const settingTempoOf = useSetTempo((state) => state.trackId);
  const settingAt = useRef<number | null>(null);
  const shownWithoutTempo = () => withoutTempo.map((track) => track.id);
  function setTempoOf(track: WorkspaceTrack) {
    settingAt.current = collection.indexOf(track.id);
    openSetTempo(track.id, shownWithoutTempo());
  }
  function setTempoOfAll() {
    settingAt.current = 0;
    goThroughTempos(shownWithoutTempo());
  }
  useEffect(() => {
    if (settingTempoOf !== null) {
      if (settingAt.current === null) return;
      settingAt.current = Math.max(collection.indexOf(settingTempoOf), 0);
      return;
    }
    const index = settingAt.current;
    settingAt.current = null;
    if (index === null) return;
    // After React Aria has looked for what had the focus before.
    const timer = window.setTimeout(() => {
      const next = collection.at(Math.min(index, collection.size - 1));
      if (document.activeElement !== document.body || next === null) return;
      state.selectionManager.setFocused(true);
      state.selectionManager.setFocusedKey(next.key);
    }, 50);
    return () => window.clearTimeout(timer);
    // Only as it moves on or closes, whatever the list does meanwhile.
  }, [settingTempoOf]);

  /**
   * A new order starts from the top.
   *
   * The scroll offset is a position in the old order; kept, it would land the
   * DJ somewhere arbitrary in the new one. The selection is kept — it names
   * tracks, not positions.
   */
  function changeSort(field: SortField, direction = SORT_FIELDS[field].initial) {
    setSort({ field, direction });
    if (gridRef.current) gridRef.current.scrollTop = 0;
    setScrollTop(0);
  }

  // In view and clear of the minimap and the canvas controls, beside rather
  // than on top of what is there — the same landing rules as a group place.
  function addToCanvas(track: WorkspaceTrack) {
    placeTrack(track.id);
  }

  /**
   * Starts a drag of one row, or of the whole group when the row is in one.
   *
   * The group travels as a list beside the single id, so a drop target that
   * only knows one track still gets the row under the pointer.
   */
  function startDrag(event: DragEvent<HTMLDivElement>, track: WorkspaceTrack) {
    const group =
      chosen.length > 1 && chosen.some((member) => member.id === track.id)
        ? chosen.map((member) => member.id)
        : null;
    event.dataTransfer.setData("application/flowgraph-track", track.id);
    if (group !== null) event.dataTransfer.setData(TRACK_LIST_MIME, JSON.stringify(group));
    event.dataTransfer.effectAllowed = "copy";
    // theme.css keys off this to kill text selection for the duration of the
    // drag.
    document.body.dataset.dragging = "true";
    setDragging(new Set(group ?? [track.id]));
  }

  function endDrag() {
    delete document.body.dataset.dragging;
    setDragging(new Set());
  }

  return (
    <Panel
      flush={false}
      className="h-full"
      title={
        <span className="flex items-baseline gap-2">
          Library
          <span className="text-ink-subtle text-label font-normal tabular-nums">
            {total} {total === 1 ? "track" : "tracks"}
          </span>
        </span>
      }
      actions={
        <>
          <IconButton
            icon={Search}
            label="Search tracks"
            isActive={searchOpen}
            size={14}
            onPress={() => {
              // Closing clears the query. A search that keeps filtering from
              // behind a hidden field is a list that lies about its contents.
              if (searchOpen && filters.query) setFilters({ query: "" });
              setSearchOpen(!searchOpen);
            }}
          />
          <IconButton
            icon={SlidersHorizontal}
            label="Filter tracks"
            isActive={drawerOpen}
            size={14}
            onPress={() => setDrawerOpen(!drawerOpen)}
          />
          <IconButton
            icon={seratoImport.isImporting ? RefreshCw : Plus}
            label={seratoImport.label}
            size={14}
            isDisabled={seratoImport.isImporting}
            onPress={seratoImport.run}
          />
          {/* The layout renders a restore rail once this is hidden; without a
              hide control here the rail is unreachable. Wide only: the compact
              and medium layouts ignore `panels.library.visible`, so on a phone
              this would do nothing visible while silently collapsing the
              desktop column for next time. `xl` is the same 80rem the shell
              switches to its column layout at. */}
          <span className="hidden xl:flex">
            <IconButton
              icon={PanelLeftClose}
              label="Hide library"
              size={14}
              onPress={() => togglePanel("library")}
            />
          </span>
        </>
      }
    >
      {searchOpen && (
        <div className="border-border-quiet shrink-0 border-b p-2">
          <SearchField
            value={filters.query}
            onChange={(query) => setFilters({ query })}
            // The field only exists because the DJ just asked for it, by the
            // icon or the palette, so the caret goes straight in: opening a
            // search and then having to click it is two steps for one intent.
            autoFocus
            className="relative flex flex-col"
          >
            <Label className="sr-only">Search tracks by title or artist</Label>
            {/* The browser's own clear mark is hidden: the button below is the
                one with a name and a 24px target, and two crosses in one field
                read as two different actions. */}
            <Input
              ref={searchInputRef}
              placeholder="Search title or artist…"
              className="border-border bg-surface-raised text-ink placeholder:text-ink-subtle focus:border-accent rounded-control w-full border py-1.5 pr-7 pl-2 text-body outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            {/* `size-6`, not `size-5`: 20px is under SC 2.5.8's 24px floor, and
                the field is 28px tall so the box fits without changing the row.
                The glyph stays 13px — the target grew, not the mark. */}
            {filters.query && (
              <Button
                aria-label="Clear search"
                className="text-ink-subtle hover:text-ink absolute top-1/2 right-1 grid size-6 -translate-y-1/2 place-items-center rounded"
              >
                <X size={13} aria-hidden="true" />
              </Button>
            )}
          </SearchField>
        </div>
      )}

      {/* Scope and order share one row: both are answers to "which tracks,
          in what order", and a second row would cost the list a track. */}
      <div className="border-border-quiet flex shrink-0 items-end gap-1.5 border-b px-2 py-1.5">
        <div className="min-w-0 flex-1">
          <FilterSelect
            label="Collection"
            hideLabel
            value={filters.collection}
            options={COLLECTIONS}
            onChange={(collection) => setFilters({ collection })}
          />
        </div>
        <div className="min-w-0 flex-1">
          <FilterSelect
            label="Sort by"
            hideLabel
            prefix="Sort"
            value={sort.field}
            options={sortOptions}
            onChange={(field) => changeSort(field as SortField)}
          />
        </div>
        {/* Not `isActive`: the direction is a setting, not a selection, and
            the violet active treatment is reserved for selection. The glyph's
            shape carries the direction; the name says it in words. */}
        <IconButton
          icon={sort.direction === "asc" ? ArrowUpNarrowWide : ArrowDownWideNarrow}
          label={`Reverse order (currently ${directionLabel})`}
          size={14}
          onPress={() => changeSort(sort.field, sort.direction === "asc" ? "desc" : "asc")}
        />
      </div>

      {/* Only while there is such a song, or the list is held to them: for a
          library that Serato has been through this row would never say
          anything. */}
      {(isTempoMissing || noTempoOnly) && (
        <div className="border-border-quiet flex shrink-0 flex-wrap gap-1.5 border-b px-2 py-1.5">
          <ToggleButton
            isSelected={noTempoOnly}
            onChange={turnNoTempoOnly}
            className={cx(
              "rounded-control flex h-6 min-w-0 grow items-center gap-1.5 border px-2 text-label transition-colors",
              noTempoOnly
                ? "border-border-strong bg-surface-hover text-ink"
                : "border-border text-ink-muted hover:border-border-strong hover:text-ink",
            )}
          >
            {/* A tick, not a tint, as in the lists above. */}
            {noTempoOnly && <Check size={12} className="shrink-0" aria-hidden="true" />}
            <span className="min-w-0 truncate">Only songs with no tempo</span>
            <span className="ml-auto tabular-nums">{withoutTempo.length}</span>
          </ToggleButton>
          {/* Not in the demo, whose songs cannot be changed. */}
          {isLive && (
            <Button
              isDisabled={withoutTempo.length === 0}
              onPress={setTempoOfAll}
              className="border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control h-6 grow border px-2 text-label transition-colors disabled:opacity-40"
            >
              Set tempos one by one…
            </Button>
          )}
        </div>
      )}

      {/* Standing, not a toast: every sort and filter below is over this
          partial list, and a notice that faded would leave them looking like
          answers about the whole library. */}
      {libraryTruncated && (
        <p className="border-border-quiet text-warn shrink-0 border-b px-2 py-1.5 text-meta">
          Showing the first {MAX_LIBRARY_TRACKS.toLocaleString("en-US")} tracks. The library is
          longer, and sorting and filtering cover only these.
        </p>
      )}

      {drawerOpen && (
        <div className="border-border-quiet bg-surface-raised/40 shrink-0 space-y-2 border-b p-2">
          <div className="grid grid-cols-2 gap-2">
            <FilterSelect
              label="Genre"
              value={filters.genre ?? ANY}
              options={[{ id: ANY, label: "Any genre" }, ...genres.map((g) => ({ id: g, label: g }))]}
              onChange={(genre) => setFilters({ genre: genre === ANY ? null : genre })}
            />
            <FilterSelect
              label="Key"
              value={filters.key ?? ANY}
              options={[{ id: ANY, label: "Any key" }, ...keys.map((k) => ({ id: k, label: k }))]}
              onChange={(key) => setFilters({ key: key === ANY ? null : key })}
            />
            <FilterSelect
              label="Source"
              value={filters.source ?? ANY}
              options={SOURCES}
              onChange={(source) => setFilters({ source: source === ANY ? null : source })}
            />
            <FilterSelect
              label="Min energy"
              value={filters.minEnergy === null ? ANY : String(filters.minEnergy)}
              options={MIN_ENERGY}
              onChange={(value) =>
                setFilters({ minEnergy: value === ANY ? null : Number(value) })
              }
            />
            <BpmField
              label="Min BPM"
              value={filters.minBpm}
              onChange={(minBpm) => setFilters({ minBpm })}
            />
            <BpmField
              label="Max BPM"
              value={filters.maxBpm}
              onChange={(maxBpm) => setFilters({ maxBpm })}
            />
          </div>

          <Button
            isDisabled={!filtered}
            onPress={clearFilters}
            className="border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control flex w-full items-center justify-center gap-1.5 border px-2 py-1 text-label transition-colors disabled:opacity-40"
          >
            <X size={12} aria-hidden="true" />
            Clear filters
          </Button>
        </div>
      )}

      {/* The visible count is in the header; this repeats it for screen readers,
          which otherwise get no signal that a filter changed anything. The
          order rides along for the same reason: re-sorting moves every row
          and says nothing on its own. */}
      <span role="status" aria-live="polite" className="sr-only">
        {total} tracks shown, sorted by {describeSort(sort)}
        {libraryTruncated && ", from a library too long to load in full"}
      </span>

      {total === 0 ? (
        <EmptyState
          title="No matching tracks"
          hint={
            matching.length > 0
              ? "Every song here has a tempo."
              : filtered
                ? "Nothing in the library satisfies every active filter."
                : "The library is empty."
          }
          {...(filtered
            ? {
                actions: (
                  <Button
                    onPress={clearFilters}
                    className="border-border text-ink-muted hover:text-ink rounded-control border px-2 py-1 text-body"
                  >
                    Clear filters
                  </Button>
                ),
              }
            : {})}
        />
      ) : (
        <div
          {...gridProps}
          ref={attachList}
          onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto outline-none"
        >
          <div className="relative" style={{ height: total * ROW_HEIGHT }}>
            {indices.map((index) => {
              const node = collection.at(index)!;
              return (
                <LibraryRow
                  key={node.key}
                  node={node}
                  state={state}
                  index={index}
                  inGroup={chosen.length > 1}
                  isDragging={dragging.has(String(node.key))}
                  onAdd={addToCanvas}
                  onSetTempo={isLive ? setTempoOf : null}
                  onDragStart={startDrag}
                  onDragEnd={endDrag}
                />
              );
            })}
          </div>
        </div>
      )}

      {/* The group and what can be done with it. Shown from two rows up: one
          selected row is the ordinary selection, with its own add control.
          React Aria already announces every change to the selection, so this
          count is not a live region — it would say everything twice. */}
      {chosen.length > 1 && (
        <div
          role="group"
          aria-label="Selected tracks"
          className="border-border-quiet flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t px-2 py-1.5"
        >
          <span className="text-ink text-label tabular-nums">
            {chosen.length} selected
            {alreadyOnCanvas > 0 && (
              <span className="text-ink-subtle"> · {alreadyOnCanvas} on canvas</span>
            )}
          </span>
          <span className="ml-auto flex items-center gap-1">
            {/* An outline button, not an accent fill: violet means selection
                and nothing else, and emphasis here comes from the strong
                border. */}
            <Button
              isDisabled={toPlace.length === 0 || tooMany}
              onPress={placeSelected}
              className="border-border-strong bg-surface-raised text-ink hover:bg-surface-hover rounded-control flex items-center gap-1.5 border px-2 py-1 text-label transition-colors disabled:opacity-50"
            >
              <Plus size={12} aria-hidden="true" />
              {toPlace.length === 0
                ? "All on canvas"
                : `Place ${toPlace.length} on canvas`}
            </Button>
            <IconButton
              icon={X}
              label="Clear selection"
              size={14}
              onPress={() => commitSelection(new Set())}
            />
          </span>
          {tooMany && (
            <p className="text-warn w-full text-meta">
              One place takes at most {MAX_NODES_PER_BATCH} tracks. Narrow the selection to
              place it.
            </p>
          )}
        </div>
      )}

      <div className="border-border-quiet flex shrink-0 flex-col gap-1.5 border-t p-2">
        {/* `title` sits on the wrapper because a disabled button emits no
            pointer events, so a React Aria tooltip on it would never open. */}
        <span
          {...(seratoImport.isAvailable ? {} : { title: DEMO_IMPORT_HINT })}
          className="block"
        >
          {/* The outline button, not a dashed one. A dashed border means
              provisional — it is what marks an AI-suggested node as unconfirmed
              — and reading the library is a committed action the DJ asked for.
              Emphasis here comes from the fill and the border weight instead. */}
          <Button
            isDisabled={!seratoImport.isAvailable || seratoImport.isImporting}
            aria-label={seratoImport.label}
            onPress={seratoImport.run}
            className={IMPORT_BUTTON_CLASS}
          >
            <Music4 size={13} aria-hidden="true" />
            {seratoImport.isImporting ? "Reading library…" : "Import from Serato"}
          </Button>
        </span>
        {/* The second source, at the same weight: neither import is the
            "main" one, and which a DJ reaches for depends on where their
            crates live (ADR-0013). */}
        <SpotifyImportButton className={IMPORT_BUTTON_CLASS} />
      </div>
    </Panel>
  );
}

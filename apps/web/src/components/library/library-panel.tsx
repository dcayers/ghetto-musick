import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  Button,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  NumberField,
  Popover,
  SearchField,
  Select,
  SelectValue,
} from "react-aria-components";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Check,
  ChevronDown,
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
import { IconButton, Waveform } from "../ui.js";
import {
  EMPTY_FILTERS,
  useActiveSetTrackIds,
  usePlacedTrackIds,
  useWorkspace,
  type LibraryFilters,
} from "../../state/workspace.js";
import { peaksAreInvented } from "../../lib/workspace-data.js";
import { MAX_LIBRARY_TRACKS } from "../../lib/track-paging.js";
import type { WorkspaceGraphNode, WorkspaceTrack } from "../../lib/workspace-data.js";
import { DEMO_IMPORT_HINT, useSeratoImport } from "../../state/use-serato-import.js";
import { useLibrarySort } from "../../state/use-library-sort.js";
import {
  DEFAULT_SORT,
  SORT_FIELDS,
  availableSortFields,
  camelotOrder,
  describeSort,
  sortTracks,
  type SortField,
} from "../../lib/library-sort.js";
import { settleLibraryRequest, useLibraryRequest } from "./library-commands.js";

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

function matches(
  track: WorkspaceTrack,
  filters: LibraryFilters,
  placed: ReadonlySet<string>,
  inSet: ReadonlySet<string>,
): boolean {
  const query = filters.query.trim().toLowerCase();
  if (
    query &&
    !track.title.toLowerCase().includes(query) &&
    !track.artist.toLowerCase().includes(query)
  ) {
    return false;
  }

  if (filters.collection === "canvas" && !placed.has(track.id)) return false;
  if (filters.collection === "unplaced" && placed.has(track.id)) return false;
  if (filters.collection === "set" && !inSet.has(track.id)) return false;

  if (filters.genre !== null && track.genre !== filters.genre) return false;
  if (filters.key !== null && track.keySignature !== filters.key) return false;
  if (filters.source !== null && track.source !== filters.source) return false;
  if (
    filters.minEnergy !== null &&
    (track.energy === null || track.energy < filters.minEnergy)
  )
    return false;

  // A track with no analysed tempo cannot satisfy a tempo window; excluding it
  // is the honest answer, and the source dot already explains why.
  if (filters.minBpm !== null && (track.bpm === null || track.bpm < filters.minBpm)) return false;
  if (filters.maxBpm !== null && (track.bpm === null || track.bpm > filters.maxBpm)) return false;

  return true;
}

/* ------------------------------------------------------------ windowing -- */

const ROW_HEIGHT = 64;
/** Rows rendered beyond each edge, so a fast flick never shows a blank band. */
const OVERSCAN = 5;

/**
 * Where a double-clicked track lands on the canvas.
 *
 * To the right of everything already placed, on the cluster's centre line —
 * 320px is the column spacing the authored layout uses, so a new node reads as
 * the next step rather than as debris. The canvas re-fits, so this only has to
 * be sensible, not exact.
 */
function nextNodePosition(nodes: readonly WorkspaceGraphNode[]): { x: number; y: number } {
  if (nodes.length === 0) return { x: 0, y: 0 };
  const maxX = Math.max(...nodes.map((node) => node.x));
  const meanY = Math.round(nodes.reduce((sum, node) => sum + node.y, 0) / nodes.length);
  return { x: maxX + 320, y: meanY };
}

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
  if (track.bpm !== null) parts.push(`${Math.round(track.bpm)} BPM`);
  if (track.keySignature) parts.push(`Camelot key ${track.keySignature}`);
  // EnergyDots' own wording and rounding, so the count a reader hears and the
  // count a reader sees can never disagree.
  if (track.energy !== null) parts.push(`energy ${Math.round(track.energy)} of 5`);
  // Only the two states that change what the DJ can do with the track. A local
  // file is the unremarkable case, and naming it on every row is noise — but
  // the missing case is otherwise carried by a dimmed row, which is nothing a
  // screen reader can perceive.
  if (track.source === "streaming") parts.push("streaming only");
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

/* ------------------------------------------------------------------ panel -- */


export function LibraryPanel() {
  const tracks = useWorkspace((state) => state.tracks);
  const libraryTruncated = useWorkspace((state) => state.libraryTruncated);
  const nodes = useWorkspace((state) => state.nodes);
  const filters = useWorkspace((state) => state.filters);
  const selectedTrackId = useWorkspace((state) => state.selectedTrackId);
  const setFilters = useWorkspace((state) => state.setFilters);
  const resetFilters = useWorkspace((state) => state.resetFilters);
  const selectTrack = useWorkspace((state) => state.selectTrack);
  const addTrackToGraph = useWorkspace((state) => state.addTrackToGraph);
  const announce = useWorkspace((state) => state.announce);
  const togglePanel = useWorkspace((state) => state.togglePanel);
  const seratoImport = useSeratoImport();

  const placed = usePlacedTrackIds();
  const inSet = useActiveSetTrackIds();
  const [storedSort, setSort] = useLibrarySort();

  const [searchOpen, setSearchOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);
  const viewportObserver = useRef<ResizeObserver | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(ROW_HEIGHT * 8);
  const [activeIndex, setActiveIndex] = useState(0);
  const pendingFocus = useRef(false);

  const panelId = useId();
  const rowId = (trackId: string) => `${panelId}-${trackId}`;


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
  // A stored order this library cannot honour — "Added" on the demo, which has
  // no import dates — falls back without overwriting the preference, so it
  // returns the next time a live library loads.
  const sort = sortFields.includes(storedSort.field) ? storedSort : DEFAULT_SORT;
  const sortOptions = useMemo(
    () => sortFields.map((field) => ({ id: field, label: SORT_FIELDS[field].label })),
    [sortFields],
  );
  const directionLabel = SORT_FIELDS[sort.field].directions[sort.direction];

  // Sorted once per change of library or order, then filtered per render.
  // Sorting is the O(n log n) half and its inputs are stable store references;
  // filtering stays per render because the membership sets are rebuilt each
  // time and a memo keyed on them would always miss. Filtering a sorted list
  // keeps its order, so the two compose without re-sorting.
  // `sort` is either the hook's state or the DEFAULT_SORT constant, so its
  // identity only changes when the order does.
  const sorted = useMemo(() => sortTracks(tracks, sort), [tracks, sort]);
  const visible = sorted.filter((track) => matches(track, filters, placed, inSet));
  const total = visible.length;

  const dropSpot = nextNodePosition(nodes);
  const filtered = hasActiveFilters(filters);

  // The stored offset outlives the list it was measured against: narrowing a
  // filter shrinks the content under a viewport that is still scrolled down, and
  // an unclamped start index then runs past `last` and slices out nothing at all
  // while the header still reports matches.
  const maxScrollTop = Math.max(0, total * ROW_HEIGHT - viewportHeight);
  const windowTop = Math.min(scrollTop, maxScrollTop);

  const first = Math.max(0, Math.floor(windowTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(total, Math.ceil((windowTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN);
  const rows = visible.slice(first, last);

  /**
   * Which row holds the tab stop.
   *
   * Clamped into the *rendered* window, not just into the list. A tab stop is an
   * attribute of a mounted element, so pinning it to a row that has scrolled out
   * of the window unmounts the only tabbable thing in the list and takes the
   * whole library out of the tab order.
   */
  const tabbable =
    total === 0
      ? -1
      : Math.min(Math.max(Math.max(activeIndex, 0), first), Math.max(first, last - 1));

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
    listRef.current = element;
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

  // Arrow keys move focus to a row that may not have been mounted when the key
  // was pressed, so the focus call has to wait for the window to re-render.
  useEffect(() => {
    if (!pendingFocus.current) return;
    pendingFocus.current = false;
    const track = visible[tabbable];
    if (track) document.getElementById(rowId(track.id))?.focus();
  });

  function focusRow(index: number) {
    const clamped = Math.max(0, Math.min(total - 1, index));
    const element = listRef.current;
    let scrolled = false;
    if (element) {
      const top = clamped * ROW_HEIGHT;
      let next = element.scrollTop;
      if (top < next) next = top;
      else if (top + ROW_HEIGHT > next + element.clientHeight) {
        next = top + ROW_HEIGHT - element.clientHeight;
      }
      if (next !== element.scrollTop) {
        // Both the DOM and the state are set here: the browser's scroll event
        // is async, and the focus effect below runs before it would land.
        element.scrollTop = next;
        setScrollTop(next);
        scrolled = true;
      }
    }
    // Only ask for focus when something will actually re-render to consume the
    // request. ArrowUp on the first row changes nothing, and the effect below
    // clears the flag only when it runs — a flag left set is picked up by the
    // next unrelated render and yanks focus back into the library from wherever
    // the user had moved it.
    if (clamped === activeIndex && !scrolled) return;
    setActiveIndex(clamped);
    pendingFocus.current = true;
  }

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
        resetFilters();
        announce(`Cleared the library filters to show ${track.title}.`);
        return;
      }
      settleLibraryRequest(request);
      announce("That track is no longer in the library.");
      return;
    }

    const frame = requestAnimationFrame(() => {
      settleLibraryRequest(request);
      selectTrack(request.trackId);
      // Centred rather than scrolled just into view: the DJ asked for this
      // row, so it should not arrive pinned to an edge.
      const element = listRef.current;
      if (element) {
        const top = Math.max(0, index * ROW_HEIGHT - (element.clientHeight - ROW_HEIGHT) / 2);
        element.scrollTop = top;
        setScrollTop(element.scrollTop);
      }
      setActiveIndex(index);
      pendingFocus.current = true;
    });
    return () => cancelAnimationFrame(frame);
  });

  function onListKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    const next =
      event.key === "ArrowDown"
        ? activeIndex + 1
        : event.key === "ArrowUp"
          ? activeIndex - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? total - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    focusRow(next);
  }

  /**
   * A new order starts from the top.
   *
   * The scroll offset and the roving tab stop are positions in the old order;
   * kept, they would land the DJ somewhere arbitrary in the new one.
   */
  function changeSort(field: SortField, direction = SORT_FIELDS[field].initial) {
    setSort({ field, direction });
    if (listRef.current) listRef.current.scrollTop = 0;
    setScrollTop(0);
    setActiveIndex(0);
  }

  function addToCanvas(track: WorkspaceTrack) {
    if (placed.has(track.id)) {
      announce(`${track.title} is already on the canvas.`);
      return;
    }
    addTrackToGraph(track.id, dropSpot.x, dropSpot.y);
    announce(`Added ${track.title} to the canvas.`);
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
            className="relative flex flex-col"
          >
            <Label className="sr-only">Search tracks by title or artist</Label>
            <Input
              ref={searchInputRef}
              placeholder="Search title or artist…"
              className="border-border bg-surface-raised text-ink placeholder:text-ink-subtle focus:border-accent rounded-control w-full border py-1.5 pr-7 pl-2 text-body outline-none"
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
            onPress={resetFilters}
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
            filtered
              ? "Nothing in the library satisfies every active filter."
              : "The library is empty."
          }
          {...(filtered
            ? {
                actions: (
                  <Button
                    onPress={resetFilters}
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
          ref={attachList}
          onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
        >
          <div style={{ height: total * ROW_HEIGHT }}>
            <ul
              role="list"
              aria-label="Tracks"
              onKeyDown={onListKeyDown}
              style={{ transform: `translateY(${first * ROW_HEIGHT}px)` }}
            >
              {rows.map((track, offset) => {
                const index = first + offset;
                const isSelected = track.id === selectedTrackId;
                const isMissing = track.source === "missing";

                return (
                  <li
                    key={track.id}
                    style={{ height: ROW_HEIGHT }}
                    // Positioned so the add control can sit over the row's own
                    // background — a sibling in normal flow would cut the
                    // selected tint short of the right edge.
                    className="relative px-2 py-1"
                    // The window renders a slice, so position has to be stated
                    // rather than counted from the DOM.
                    aria-posinset={index + 1}
                    aria-setsize={total}
                    draggable
                    onDragStart={(event) => {
                      event.dataTransfer.setData("application/flowgraph-track", track.id);
                      event.dataTransfer.effectAllowed = "copy";
                      // theme.css keys off this to kill text selection for the
                      // duration of the drag.
                      document.body.dataset.dragging = "true";
                      setDraggingId(track.id);
                    }}
                    onDragEnd={() => {
                      delete document.body.dataset.dragging;
                      setDraggingId(null);
                    }}
                  >
                    <Button
                      id={rowId(track.id)}
                      excludeFromTabOrder={index !== tabbable}
                      aria-label={rowLabel(track)}
                      aria-current={isSelected}
                      onFocus={() => setActiveIndex(index)}
                      onPress={() => selectTrack(track.id)}
                      onDoubleClick={() => addToCanvas(track)}
                      className={cx(
                        // `pr-9` reserves the lane the add control occupies, so
                        // it never lands on top of the tempo/key readout.
                        "flex h-full w-full cursor-grab items-center gap-2 rounded-md border pr-9 pl-2 text-left transition-colors",
                        // The left bar is the non-colour half of the selected
                        // state (§17): a stripe that is present or absent
                        // survives greyscale where the violet tint does not.
                        isSelected
                          ? "border-accent bg-surface-selected"
                          : "border-border bg-surface-raised/45 hover:border-border-strong hover:bg-surface-hover",
                        isMissing && "opacity-60",
                        draggingId === track.id && "opacity-40",
                      )}
                    >
                      <Artwork seed={track.id} size="44px" />

                      <span className="flex min-w-0 flex-1 flex-col gap-px">
                        <Truncate className="text-ink text-body leading-4 font-medium">
                          {track.title}
                        </Truncate>
                        <Truncate className="text-ink-muted text-label leading-[13px]">
                          {track.artist}
                        </Truncate>
                        {/* `peaksAreInvented`, not `isMissing`. This row asked
                            "is the file missing" while the node and the
                            timeline card asked "is there a local file", so a
                            streaming track painted a bright energy hue here
                            and a dim one on the canvas — visible side by side
                            on a wide layout, and against the commitment that a
                            track reads identically on all four surfaces. */}
                        <Waveform
                          trackId={track.id}
                          bars={24}
                          energy={track.energy}
                          muted={peaksAreInvented(track.source)}
                          {...(isSelected ? { color: "var(--color-waveform-active)" } : {})}
                        />
                      </span>

                      <span className="flex shrink-0 flex-col items-end gap-1">
                        <span className="flex items-center gap-1.5">
                          <Bpm value={track.bpm} />
                          <CamelotKey value={track.keySignature} />
                        </span>
                        <span className="flex items-center gap-1.5">
                          <EnergyDots value={track.energy} size="5px" />
                          <SourceDot source={track.source} />
                        </span>
                      </span>
                    </Button>

                    {/* The keyboard equivalent of double-clicking a row. Without
                        it the app's core action is pointer-only: Enter on a row
                        selects, and every other route onto the canvas is a drag
                        or a disabled button. A sibling of the row rather than a
                        child, because a button inside a button is neither valid
                        nor operable, and it joins the same roving tab order so
                        one Tab reaches the row and the next reaches its action
                        instead of walking all fifteen rendered rows. */}
                    <Button
                      excludeFromTabOrder={index !== tabbable}
                      aria-label={`Add ${track.title} to canvas`}
                      onPress={() => addToCanvas(track)}
                      className="text-ink-subtle hover:bg-surface-hover hover:text-ink rounded-control absolute top-1/2 right-3.5 grid size-6 -translate-y-1/2 place-items-center transition-colors"
                    >
                      <Plus size={14} aria-hidden="true" />
                    </Button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}

      <div className="border-border-quiet shrink-0 border-t p-2">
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
            className="border-border bg-surface-raised text-ink-muted hover:border-border-strong hover:text-ink rounded-control flex w-full items-center justify-center gap-1.5 border px-2 py-1.5 text-body transition-colors disabled:opacity-60"
          >
            <Music4 size={13} aria-hidden="true" />
            {seratoImport.isImporting ? "Reading library…" : "Import from Serato"}
          </Button>
        </span>
      </div>
    </Panel>
  );
}

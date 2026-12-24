import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Button,
  Dialog,
  Form,
  Heading,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Modal,
  ModalOverlay,
  Popover,
  Select,
  SelectValue,
  Text,
  TextField,
} from "react-aria-components";
import { Check, ChevronDown, Pause, Play } from "lucide-react";

import { refusalOf, savedSentence, saveSong } from "./save-song.js";
import { useSetTempo } from "./set-tempo.js";
import { useSongPlace, type SongPlace } from "./song-place.js";
import { cx } from "../primitives.js";
import {
  TAPS_NEEDED,
  addTap,
  doubleTempo,
  halfTempo,
  readTaps,
  wholeTempoNear,
  type Tap,
} from "../../lib/tap-tempo.js";
import {
  CAMELOT_KEYS,
  editsBetween,
  firstBeatText,
  isTempo,
  numberIn,
  readFirstBeat,
  readTempo,
  readUnless,
  tempoText,
  type SongFacts,
} from "../../lib/tempo-entry.js";
import { isSetByHand, type WorkspaceTrack } from "../../lib/workspace-data.js";
import { useWorkspace } from "../../state/workspace.js";
import { useTrackBeats } from "../timeline/use-song-marks.js";

const TAP_KEY = "t";

const OUTLINE_BUTTON =
  "border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control border px-2.5 py-1.5 text-body transition-colors disabled:opacity-40";
const COMMIT_BUTTON =
  "border-border text-ink hover:border-border-strong hover:bg-surface-hover rounded-control border px-2.5 py-1.5 text-body transition-colors disabled:opacity-40";
const SMALL_BUTTON =
  "border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control shrink-0 border px-2 py-1 text-body whitespace-nowrap transition-colors disabled:opacity-40";
const FIELD =
  "border-border bg-surface-raised text-ink placeholder:text-ink-subtle focus:border-accent data-[invalid]:border-danger rounded-control w-24 min-w-0 flex-1 border px-2 py-1 text-body tabular-nums outline-none disabled:opacity-60";
const FIELD_LABEL = "text-ink-subtle text-section font-medium uppercase";

/** How long after the last tap the tempo is read out: not at every one. */
const SAY_AFTER_MS = 900;

/**
 * The dialog's home, for whatever opens it.
 *
 * Set by the DJ and nobody else, so it is the one place the web app writes a
 * tempo, a key or a first beat (ADR-0019).
 */
export function SetTempoHost() {
  const trackId = useSetTempo((state) => state.trackId);
  const close = useSetTempo((state) => state.close);
  const track = useWorkspace((state) =>
    trackId === null ? undefined : state.tracks.find((candidate) => candidate.id === trackId),
  );
  // A song that has left the library must not bring the dialog with it if it
  // comes back.
  const isGone = trackId !== null && track === undefined;
  useEffect(() => {
    if (isGone) close();
  }, [isGone, close]);
  return track === undefined ? null : (
    <SetTempoDialog key={track.id} track={track} onClose={close} />
  );
}

/** What a text field holds, and whether the DJ is done with it. */
interface Draft {
  readonly text: string;
  /** Nothing is called wrong while it is still being typed. */
  readonly isDone: boolean;
  /** Put there by the taps, which may then put another in its place. */
  readonly isTapped?: boolean;
}

const tappedIn = (text: string): Draft => ({ text, isDone: true, isTapped: true });

/**
 * A field after another tap. One that was filled already is right as far as
 * anybody knows, typed or imported, and closer than taps come. They then only
 * offer theirs, in a button beside it.
 */
const fromTaps =
  (text: string) =>
  (was: Draft): Draft =>
    was.text === "" || was.isTapped ? tappedIn(text) : was;

function SetTempoDialog({ track, onClose }: { track: WorkspaceTrack; onClose: () => void }) {
  const announce = useWorkspace((state) => state.announce);
  const place = useSongPlace(track.id);

  // As the song was when this opened. It can change underneath, and what is
  // saved is what the DJ changed and not what somebody else did.
  const [before] = useState<SongFacts>(() => ({
    bpm: track.bpm,
    keySignature: track.keySignature,
    firstBeatSeconds: track.firstBeatSeconds ?? null,
  }));
  const [isTempoByHand] = useState(() => isSetByHand(track, "bpm"));
  const [isKeyByHand] = useState(() => isSetByHand(track, "keySignature"));
  const hasOwnGrid = useTrackBeats(track)?.isRead === true;
  const [tempo, setTempo] = useState<Draft>({ text: tempoText(before.bpm), isDone: false });
  const [firstBeat, setFirstBeat] = useState<Draft>({
    text: firstBeatText(before.firstBeatSeconds),
    isDone: false,
  });
  const [key, setKey] = useState(before.keySignature);
  const [isSaving, setIsSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const tempoEntry = readUnless(tempo.text === tempoText(before.bpm), before.bpm, () =>
    readTempo(tempo.text, before.bpm !== null && !isTempoByHand),
  );
  const firstBeatEntry = readUnless(
    firstBeat.text === firstBeatText(before.firstBeatSeconds),
    before.firstBeatSeconds,
    () => readFirstBeat(firstBeat.text, track.durationSeconds),
  );
  const problem = tempoEntry.problem ?? firstBeatEntry.problem;
  const edits =
    problem === null
      ? editsBetween(before, {
          bpm: tempoEntry.value,
          keySignature: key,
          firstBeatSeconds: firstBeatEntry.value,
        })
      : null;

  /* ------------------------------------------------------------- tapping -- */

  // In a ref as well: two taps can come before the first has been drawn.
  const run = useRef<readonly Tap[]>([]);
  const [taps, setTaps] = useState<readonly Tap[]>([]);
  const reading = readTaps(taps);

  const tap = () => {
    if (isSaving) return;
    run.current = addTap(run.current, { atMs: performance.now(), songSeconds: place.now() });
    setTaps(run.current);
    const now = readTaps(run.current);
    if (now === null) return;
    setTempo(fromTaps(tempoText(now.bpm)));
    const { firstBeatSeconds } = now;
    if (firstBeatSeconds === null || hasOwnGrid) return;
    setFirstBeat(fromTaps(firstBeatText(firstBeatSeconds)));
  };

  const dialogRef = useRef<HTMLElement | null>(null);
  const tapRef = useRef<HTMLButtonElement | null>(null);
  useTapKey(dialogRef, tap);
  useKeptFocus(tapRef);

  /* -------------------------------------------------------------- saving -- */

  const tempoRef = useRef<HTMLInputElement | null>(null);
  const firstBeatRef = useRef<HTMLInputElement | null>(null);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving) return;
    if (problem !== null) {
      setTempo((was) => ({ ...was, isDone: true }));
      setFirstBeat((was) => ({ ...was, isDone: true }));
      (tempoEntry.problem === null ? firstBeatRef : tempoRef).current?.focus();
      return;
    }
    if (edits === null) return;
    setIsSaving(true);
    setRefusal(null);
    let saved: WorkspaceTrack;
    try {
      saved = await saveSong(track.id, edits);
    } catch (error) {
      setRefusal(refusalOf(error));
      setIsSaving(false);
      return;
    }
    announce(savedSentence(saved, edits));
    onClose();
  };

  /* ------------------------------------------------------------- drawing -- */

  const typedTempo = numberIn(tempo.text);
  const isUntouched = problem === null && edits === null && taps.length === 0;
  const change = (to: number) => setTempo({ text: tempoText(to), isDone: true });

  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      // A tap that lands beside the dialog must not take the others with it.
      isDismissable={!isSaving && isUntouched}
      isKeyboardDismissDisabled={isSaving}
      // The column is held to the screen: left to itself it grows to the
      // longest title that is asked to be cut short.
      className="bg-canvas/70 fixed inset-0 z-[70] grid grid-cols-[minmax(0,1fr)] place-items-center p-4 backdrop-blur-[1px]"
    >
      <Modal className="w-full max-w-md">
        <Dialog
          ref={dialogRef}
          className="border-border bg-surface-overlay rounded-panel flex max-h-[90vh] flex-col overflow-y-auto border p-4 shadow-2xl outline-none"
        >
          <Heading slot="title" className="text-ink text-title font-medium">
            Set tempo and key
          </Heading>
          <p className="mt-1 truncate text-body">
            <span className="text-ink">{track.title}</span>
            <span className="text-ink-muted"> by {track.artist}</span>
          </p>

          <Form onSubmit={(event) => void save(event)} className="mt-3 flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Button
                ref={tapRef}
                // The song is counted by hand far more often than typed in, so
                // Space and Enter tap from the moment this opens.
                autoFocus
                isDisabled={isSaving}
                onPressStart={tap}
                aria-label="Tap the beat"
                className="border-border-strong bg-surface-raised text-ink hover:bg-surface-hover data-[pressed]:bg-surface-card rounded-card flex h-24 w-full flex-col items-center justify-center gap-1 border transition-colors select-none disabled:opacity-40"
              >
                <span className="text-headline font-semibold">Tap</span>
                <span className="text-ink-muted text-label tabular-nums" data-testid="tap-reading">
                  {tapText(taps.length, reading?.bpm ?? null)}
                </span>
              </Button>
              <TapReadout count={taps.length} bpm={reading?.bpm ?? null} />
              <p className="text-ink-subtle text-label">
                Press the button or the T key on every beat, and start on the first beat of a bar. A
                tapped tempo is approximate: the longer you tap, the closer it gets.
              </p>
              <Listening place={place} setsFirstBeat={!hasOwnGrid} isDisabled={isSaving} />
            </div>

            <TextField
              value={tempo.text}
              onChange={(text) => setTempo({ text, isDone: false })}
              onBlur={() => setTempo((was) => ({ ...was, isDone: true }))}
              isDisabled={isSaving}
              isInvalid={tempo.isDone && tempoEntry.problem !== null}
              className="flex flex-col gap-1"
            >
              <Label className={FIELD_LABEL}>Tempo in BPM</Label>
              <div className="flex flex-wrap items-center gap-1.5">
                <Input ref={tempoRef} inputMode="decimal" placeholder="Not known" className={FIELD} />
                <ChangeTempo
                  from={typedTempo}
                  to={typedTempo === null ? null : halfTempo(typedTempo)}
                  isDisabled={isSaving}
                  onChange={change}
                >
                  Halve
                </ChangeTempo>
                <ChangeTempo
                  from={typedTempo}
                  to={typedTempo === null ? null : doubleTempo(typedTempo)}
                  isDisabled={isSaving}
                  onChange={change}
                >
                  Double
                </ChangeTempo>
                <RoundTempo from={typedTempo} isDisabled={isSaving} onChange={change} />
                {reading !== null && reading.bpm !== typedTempo && (
                  <Button
                    isDisabled={isSaving}
                    onPress={() => setTempo(tappedIn(tempoText(reading.bpm)))}
                    className={SMALL_BUTTON}
                  >
                    Use your taps
                    <span className="text-ink-subtle tabular-nums"> {tempoText(reading.bpm)}</span>
                  </Button>
                )}
              </div>
              {isTempoByHand && (
                <Text slot="description" className="text-ink-subtle text-label">
                  Set by hand. Empty the field to take it back.
                </Text>
              )}
              <Problem text={tempo.isDone ? tempoEntry.problem : null} />
            </TextField>

            <TextField
              value={firstBeat.text}
              onChange={(text) => setFirstBeat({ text, isDone: false })}
              onBlur={() => setFirstBeat((was) => ({ ...was, isDone: true }))}
              isDisabled={isSaving}
              isInvalid={firstBeat.isDone && firstBeatEntry.problem !== null}
              className="flex flex-col gap-1"
            >
              <Label className={FIELD_LABEL}>First beat of a bar</Label>
              <div className="flex flex-wrap items-center gap-1.5">
                <Input ref={firstBeatRef} placeholder="Not set" className={FIELD} />
                <PlaceButton
                  seconds={place.cursorSeconds}
                  current={firstBeatEntry.value}
                  isDisabled={isSaving}
                  onUse={(seconds) => setFirstBeat({ text: firstBeatText(seconds), isDone: true })}
                >
                  Use the cursor
                </PlaceButton>
                <PlaceButton
                  seconds={reading?.firstBeatSeconds ?? null}
                  current={firstBeatEntry.value}
                  isDisabled={isSaving}
                  onUse={(seconds) => setFirstBeat(tappedIn(firstBeatText(seconds)))}
                >
                  Use your first tap
                </PlaceButton>
              </div>
              <Text slot="description" className="text-ink-subtle text-label">
                {hasOwnGrid
                  ? "This song's file has a beat grid of its own, and beats and bars are counted from that."
                  : firstBeat.isTapped
                    ? tappedHint(place.isOnSpotify)
                    : "A time in the song, like 0:00.42. Beats and bars are counted from here."}
              </Text>
              <Problem text={firstBeat.isDone ? firstBeatEntry.problem : null} />
            </TextField>

            <KeyPicker
              value={key}
              empty={isKeyByHand ? "Not set by hand" : before.keySignature === null ? "Not known" : null}
              isDisabled={isSaving}
              onChange={setKey}
            />

            {refusal !== null && (
              <p
                role="alert"
                className="border-danger/50 text-danger rounded border px-2 py-1.5 text-body"
              >
                {refusal}
              </p>
            )}

            <div className="flex items-center justify-end gap-2">
              <Button onPress={onClose} isDisabled={isSaving} className={OUTLINE_BUTTON}>
                Cancel
              </Button>
              <Button
                type="submit"
                isDisabled={isSaving || (problem === null && edits === null)}
                className={COMMIT_BUTTON}
              >
                {isSaving ? "Saving…" : "Save"}
              </Button>
            </div>
          </Form>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** `SLOWEST_ANSWER_MS` is what makes it a quarter of a second. */
const tappedHint = (isOnSpotify: boolean): string =>
  isOnSpotify
    ? "Taken from your first tap. Spotify does not say exactly where a song is, so this can be a quarter of a second out, which is about half a beat."
    : "Taken from your first tap, so it is approximate too. Beats and bars are counted from here.";

/* --------------------------------------------------------------- tapping -- */

function tapText(count: number, bpm: number | null): string {
  if (count === 0) return "on every beat";
  if (bpm !== null) return `${tempoText(bpm)} BPM from ${count} taps`;
  const more = Math.max(TAPS_NEEDED - count, 1);
  return `${more} more ${more === 1 ? "tap" : "taps"}`;
}

/** The same for a screen reader, once the hand rests. */
function TapReadout({ count, bpm }: { count: number; bpm: number | null }) {
  const [said, setSaid] = useState("");
  useEffect(() => {
    if (count === 0) return;
    const timer = window.setTimeout(() => setSaid(tapText(count, bpm)), SAY_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [count, bpm]);
  return (
    <span role="status" className="sr-only">
      {said}
    </span>
  );
}

/**
 * T taps wherever the focus is in the dialog, a field included: none of them
 * has any use for the letter. Not in the list of keys, which is a layer of its
 * own over the dialog and goes to what is typed.
 *
 * In the capture phase, because React Aria stops the keys pressed on its own
 * controls from bubbling.
 */
function useTapKey(dialogRef: RefObject<HTMLElement | null>, tap: () => void): void {
  const onTap = useEffectEvent(tap);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== TAP_KEY) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!(event.target instanceof Node) || !dialogRef.current?.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) onTap();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [dialogRef]);
}

/**
 * How long nothing may have the focus before that is seen to. It has none for a
 * moment on its way from a field to a button, and until the list of keys, once
 * closed, has given it back to what opened it.
 */
const FOCUS_LOST_MS = 50;

/**
 * Keeps the focus in the dialog when the control that had it can do no more. A
 * tempo that was rounded cannot be rounded again, and a disabled button lets
 * the focus fall to the page behind, where T does not tap and Escape does not
 * close. It goes to Tap, which is where it was when the dialog opened, or back
 * to a control that works again: Save, after a save that failed.
 */
function useKeptFocus(tapRef: RefObject<HTMLButtonElement | null>): void {
  // Noted as it is given, because by the time a disabled button has been drawn
  // the browser has let go of it.
  const lastRef = useRef<EventTarget | null>(null);
  const timerRef = useRef<number | undefined>(undefined);

  const keep = useEffectEvent(() => {
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      const { activeElement } = document;
      if (activeElement !== document.body && !activeElement?.matches(":disabled")) return;
      const last = lastRef.current;
      const works = last instanceof HTMLElement && last.isConnected && !last.matches(":disabled");
      (works ? last : tapRef.current)?.focus();
    }, FOCUS_LOST_MS);
  });

  // Not every browser says so when a button loses it by being disabled.
  useEffect(() => keep());
  useEffect(() => {
    const onFocusIn = ({ target }: FocusEvent) => {
      lastRef.current = target;
    };
    const onFocusOut = () => keep();
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      window.clearTimeout(timerRef.current);
    };
  }, []);
}

/** Playing the song from here, and what tapping along to it will do. */
function Listening({
  place,
  setsFirstBeat,
  isDisabled,
}: {
  place: SongPlace;
  setsFirstBeat: boolean;
  isDisabled: boolean;
}) {
  const { isHeard, play, pause } = place;
  if (!isHeard && play === null) {
    return (
      <p className="text-ink-subtle text-label">
        FlowGraph plays only the songs of the open set. Tap along to this one wherever you have it
        playing.
      </p>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <Button
        isDisabled={isDisabled}
        onPress={isHeard ? pause : (play ?? pause)}
        className={cx(SMALL_BUTTON, "flex items-center gap-1.5")}
      >
        {isHeard ? <Pause size={12} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />}
        {isHeard ? "Pause the song" : "Play the song"}
      </Button>
      {setsFirstBeat && (
        <p className="text-ink-subtle min-w-0 text-label">
          {isHeard
            ? "Your first tap sets the first beat as well."
            : "Tap while it plays here to set the first beat as well."}
        </p>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- fields -- */

function Problem({ text }: { text: string | null }) {
  return text === null ? null : (
    <Text slot="errorMessage" className="text-danger text-label">
      {text}
    </Text>
  );
}

/** Puts another tempo in the field, where it makes one that can be saved. */
function ChangeTempo({
  from,
  to,
  isDisabled,
  onChange,
  children,
}: {
  from: number | null;
  to: number | null;
  isDisabled: boolean;
  onChange: (bpm: number) => void;
  children: ReactNode;
}) {
  const isPossible = to !== null && to !== from && isTempo(to);
  return (
    <Button
      isDisabled={isDisabled || !isPossible}
      onPress={() => isPossible && onChange(to)}
      className={SMALL_BUTTON}
    >
      {children}
    </Button>
  );
}

function RoundTempo({
  from,
  isDisabled,
  onChange,
}: {
  from: number | null;
  isDisabled: boolean;
  onChange: (bpm: number) => void;
}) {
  const whole = from === null ? null : wholeTempoNear(from);
  return (
    <ChangeTempo from={from} to={whole} isDisabled={isDisabled} onChange={onChange}>
      {whole === null ? "Round" : `Round to ${whole}`}
    </ChangeTempo>
  );
}

/** Offers a place in the song for the first beat, unless it is there already. */
function PlaceButton({
  seconds,
  current,
  isDisabled,
  onUse,
  children,
}: {
  seconds: number | null;
  current: number | null;
  isDisabled: boolean;
  onUse: (seconds: number) => void;
  children: ReactNode;
}) {
  if (seconds === null || firstBeatText(seconds) === firstBeatText(current)) return null;
  return (
    <Button isDisabled={isDisabled} onPress={() => onUse(seconds)} className={SMALL_BUTTON}>
      {children}
      <span className="text-ink-subtle tabular-nums"> {firstBeatText(seconds)}</span>
    </Button>
  );
}

const NO_KEY = "none";

function KeyPicker({
  value,
  empty,
  isDisabled,
  onChange,
}: {
  value: string | null;
  /** What it is to choose none of them. Null when an import gave one, which stays. */
  empty: string | null;
  isDisabled: boolean;
  onChange: (key: string | null) => void;
}) {
  const keys = [
    ...(empty === null ? [] : [{ id: NO_KEY, label: empty }]),
    // An import may have left a key that is no Camelot code. It is shown as it
    // is everywhere else, and any other can be chosen in its place.
    ...(value !== null && !CAMELOT_KEYS.includes(value) ? [{ id: value, label: value }] : []),
    ...CAMELOT_KEYS.map((key) => ({ id: key, label: key })),
  ];
  return (
    <Select
      selectedKey={value ?? NO_KEY}
      onSelectionChange={(chosen) => onChange(chosen === NO_KEY ? null : String(chosen))}
      isDisabled={isDisabled}
      className="flex flex-col gap-1"
    >
      <Label className={FIELD_LABEL}>Key</Label>
      <Button className="border-border bg-surface-raised text-ink hover:border-border-strong rounded-control flex w-full items-center justify-between gap-1 border px-2 py-1 text-body transition-colors disabled:opacity-60">
        <SelectValue className="min-w-0 truncate" />
        <ChevronDown size={13} className="text-ink-subtle shrink-0" aria-hidden="true" />
      </Button>
      <Popover className="border-border bg-surface-overlay rounded-card z-[80] w-[var(--trigger-width)] border p-1 shadow-2xl">
        <ListBox items={keys} className="max-h-64 overflow-y-auto outline-none">
          {(key) => (
            <ListBoxItem
              id={key.id}
              textValue={key.label}
              className="text-ink data-[focused]:bg-surface-raised flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1 text-body outline-none"
            >
              {({ isSelected }) => (
                <>
                  {key.label}
                  {isSelected && (
                    <Check size={12} className="text-accent-text shrink-0" aria-hidden="true" />
                  )}
                </>
              )}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </Select>
  );
}

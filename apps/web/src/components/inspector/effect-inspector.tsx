import { useEffect, useId, useMemo, type ReactNode } from "react";
import {
  Button,
  Slider,
  SliderThumb,
  SliderTrack,
  ToggleButton,
  ToggleButtonGroup,
} from "react-aria-components";
import { Scissors, Trash2, VolumeX } from "lucide-react";

import { useShallow } from "zustand/react/shallow";

import { Artwork, Truncate, cx } from "../primitives.js";
import { EFFECT_COLOR, EffectMark, EffectShape } from "../timeline/effect-mark.js";
import { focusClip } from "../timeline/focus-clip.js";
import { SpotifyEffectsOffer } from "../spotify/effects-control.js";
import { usePlannedOnly } from "../timeline/use-planned-only.js";
import { useTrackBeats } from "../timeline/use-song-marks.js";
import { usePlayedSlot } from "../use-played-slot.js";
import { Field, Section } from "../ui.js";
import type { EffectOf, SetEffect } from "../../lib/set-effects-api.js";
import {
  EFFECT_LABEL,
  alongText,
  drawnSpan,
  spanBarsText,
} from "../../lib/set-effects.js";
import { EQ_KILL_DB } from "../../lib/playback/effects.js";
import { effectDetail, spanWords } from "../../lib/set-effect-text.js";
import { playedPart, trimNotes } from "../../lib/set-effects-layout.js";
import type { WorkspaceTrack } from "../../lib/workspace-data.js";
import { useSetEffects, withTrial } from "../../state/set-effects.js";
import { useWorkspace } from "../../state/workspace.js";

/** The selected effects, as they are being dragged or adjusted. */
export function useSelectedEffects(): readonly SetEffect[] {
  return useSetEffects(
    useShallow((state) =>
      state.selectedEffectIds.length === 0
        ? []
        : withTrial(state).filter(({ id }) => state.selectedEffectIds.includes(id)),
    ),
  );
}

/**
 * Effect inspector: one effect on one song.
 *
 * Every control is live. While a slider is held the clip is only being tried
 * out, which is drawn and heard and not saved; letting go makes the one edit,
 * so a drag across the track is one request and one step of undo.
 */
export function EffectInspector({ effect }: { effect: SetEffect }) {
  const trackId = useWorkspace(
    (state) => state.set.items.find((item) => item.id === effect.setItemId)?.trackId,
  );
  const track = useWorkspace(
    (state) => state.tracks.find((candidate) => candidate.id === trackId) ?? null,
  );
  // The store lets go of an effect whose song leaves the set.
  if (track === null) return null;
  // Keyed, so a slider held on one clip can never commit to another.
  return <EffectInspectorBody key={effect.id} effect={effect} track={track} />;
}

function EffectInspectorBody({ effect, track }: { effect: SetEffect; track: WorkspaceTrack }) {
  const isLive = useWorkspace((state) => state.source === "live");
  const announce = useWorkspace((state) => state.announce);
  const planned = usePlannedOnly().get(effect.setItemId) ?? null;
  const word = EFFECT_LABEL[effect.kind];
  const { starts, lasts } = spanWords(effect, null);
  const beats = useTrackBeats(track);
  const [along, bars] = [alongText(effect.startSeconds, beats), spanBarsText(effect, beats)];
  const slot = usePlayedSlot(effect.setItemId);
  const trimmed = useMemo(() => {
    if (slot === null) return [];
    const stretch = {
      inSeconds: slot.inSeconds,
      outSeconds: slot.inSeconds + slot.durationSeconds,
      audioSeconds: slot.audioSeconds,
    };
    return trimNotes(track.title, playedPart(effect, stretch), stretch);
  }, [effect, slot, track.title]);
  const isCut =
    track.durationSeconds !== null && drawnSpan(effect, track.durationSeconds).isCut;

  // Closed with a slider in hand, the clip goes back to what was saved. Only
  // this clip: dragging another one selects it, and closes this in mid-drag.
  const { id } = effect;
  useEffect(
    () => () => {
      const { trial, tryOut } = useSetEffects.getState();
      if (trial?.id === id) tryOut(null);
    },
    [id],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="bg-surface border-border-quiet sticky top-0 z-10 border-b p-3">
        <p className="text-ink-subtle mb-2 text-section font-medium uppercase">Effect</p>
        <div className="flex items-center gap-2">
          <EffectMark kind={effect.kind} size={16} />
          <h2 className="text-ink text-title font-semibold">{word}</h2>
          <span className="text-ink-muted min-w-0 truncate text-body">{effectDetail(effect)}</span>
        </div>
        <div className="mt-2.5 flex min-w-0 items-center gap-2">
          <Artwork seed={track.id} size="32px" />
          <div className="min-w-0">
            <span className="sr-only">On: </span>
            <Truncate className="text-ink text-body font-medium">{track.title}</Truncate>
            <Truncate className="text-ink-muted text-label">{track.artist}</Truncate>
          </div>
        </div>
        {planned !== null && (
          <Note icon={<VolumeX size={13} aria-hidden="true" className="mt-px shrink-0" />}>
            {planned}.
            <SpotifyEffectsOffer setItemId={effect.setItemId} />
          </Note>
        )}
        {trimmed.map((note) => (
          <Note key={note} icon={<Scissors size={13} aria-hidden="true" className="mt-px shrink-0" />}>
            {note}.
          </Note>
        ))}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <Section id="effect-settings" title="Settings">
          <Picture effect={effect} />
          <EffectControls effect={effect} />
        </Section>

        <Section id="effect-place" title="Place">
          <dl>
            <Field
              label="Starts"
              aside={along !== null && <Bars>{along}</Bars>}
            >
              <span className="font-mono tabular-nums">{starts}</span>
            </Field>
            <Field
              label="Length"
              aside={bars !== null && <Bars>{bars}</Bars>}
            >
              <span className="font-mono tabular-nums">{lasts}</span>
            </Field>
          </dl>
          <p className="text-ink-subtle mt-1.5 text-meta">
            {isCut
              ? "It runs past the end of the song, and stops when the song does."
              : "Drag the clip or either of its edges on the timeline to change these."}
          </p>
        </Section>
      </div>

      <footer className="border-border-quiet bg-surface shrink-0 border-t p-3">
        <Button
          onPress={() => {
            useSetEffects.getState().remove(effect.id);
            announce(`${word} removed from ${track.title}.`);
            // This goes with the effect, and the focus goes on to its song.
            focusClip(effect.setItemId);
          }}
          className="border-border text-ink-muted hover:border-danger/40 hover:text-danger flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-label"
        >
          <Trash2 size={12} aria-hidden="true" />
          Remove effect
        </Button>
        <p className="text-ink-subtle mt-1.5 text-meta">
          {isLive
            ? "Edits are saved as you make them."
            : "Edits apply straight away. The demo workspace is not saved."}
        </p>
      </footer>
    </div>
  );
}

function Note({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <p className="border-border-quiet bg-surface-raised text-ink-muted mt-2.5 flex items-start gap-1.5 rounded-md border px-2 py-1.5 text-meta">
      {icon}
      <span>{children}</span>
    </p>
  );
}

function Bars({ children }: { children: ReactNode }) {
  return <span className="text-ink-muted font-mono tabular-nums">{children}</span>;
}

/** The clip's own picture, large, so a slider shows what it does as it moves. */
function Picture({ effect }: { effect: SetEffect }) {
  const color = EFFECT_COLOR[effect.kind];
  return (
    <div
      aria-hidden="true"
      className="rounded-control bg-canvas relative mb-2.5 h-10 overflow-hidden"
      style={{ borderLeft: `3px solid ${color}` }}
    >
      <EffectShape effect={effect} color={color} />
    </div>
  );
}

/* ------------------------------------------------------------- controls -- */

type Params<K extends SetEffect["kind"]> = EffectOf<K>["params"];

/** Tries settings out, and saves them. Both take only what changed. */
interface Adjust<P> {
  readonly preview: (part: Partial<P>) => void;
  readonly commit: (part: Partial<P>) => void;
}

function adjusting<K extends SetEffect["kind"]>(effect: EffectOf<K>): Adjust<Params<K>> {
  const { tryOut, update } = useSetEffects.getState();
  const withPart = (part: Partial<Params<K>>) => ({ ...effect.params, ...part });
  return {
    preview: (part) => tryOut({ ...effect, params: withPart(part) } as SetEffect),
    commit: (part) => {
      update(effect.id, { params: withPart(part) });
      // After, so the clip never shows or sounds its old settings between.
      tryOut(null);
    },
  };
}

function EffectControls({ effect }: { effect: SetEffect }) {
  switch (effect.kind) {
    case "filter":
      return <FilterControls effect={effect} />;
    case "echo":
      return <EchoControls effect={effect} />;
    case "reverb":
      return <ReverbControls effect={effect} />;
    case "eq":
      return <EqControls effect={effect} />;
    case "gain":
      return <LevelControls effect={effect} />;
  }
}

const percent = (value: number) => `${Math.round(value)}%`;

function FilterControls({ effect }: { effect: EffectOf<"filter"> }) {
  const { preview, commit } = adjusting(effect);
  const { mode, from, to } = effect.params;
  return (
    <>
      <Choice
        label="Filter"
        value={mode}
        options={[
          { id: "highpass", label: "High-pass" },
          { id: "lowpass", label: "Low-pass" },
        ]}
        onChange={(next) => commit({ mode: next })}
      />
      <Setting
        label="At the start"
        value={from * 100}
        max={100}
        text={percent}
        onPreview={(value) => preview({ from: value / 100 })}
        onCommit={(value) => commit({ from: value / 100 })}
      />
      <Setting
        label="At the end"
        value={to * 100}
        max={100}
        text={percent}
        onPreview={(value) => preview({ to: value / 100 })}
        onCommit={(value) => commit({ to: value / 100 })}
      />
      <Explain>
        {mode === "highpass"
          ? "0% leaves the song as it is. The further it goes, the more bass is taken out."
          : "0% leaves the song as it is. The further it goes, the more treble is taken out."}
      </Explain>
    </>
  );
}

function EchoControls({ effect }: { effect: EffectOf<"echo"> }) {
  const { preview, commit } = adjusting(effect);
  const { beats, feedback, mix } = effect.params;
  return (
    <>
      <Choice
        label="Every"
        value={String(beats)}
        options={[
          { id: "0.25", label: "¼", name: "Quarter of a beat" },
          { id: "0.5", label: "½", name: "Half a beat" },
          { id: "0.75", label: "¾", name: "Three quarters of a beat" },
          { id: "1", label: "1", name: "One beat" },
        ]}
        unit="beat"
        onChange={(next) => commit({ beats: Number(next) as typeof beats })}
      />
      <Setting
        label="Feedback"
        value={feedback * 100}
        max={90}
        text={percent}
        onPreview={(value) => preview({ feedback: value / 100 })}
        onCommit={(value) => commit({ feedback: value / 100 })}
      />
      <Setting
        label="Mix"
        value={mix * 100}
        max={100}
        text={percent}
        onPreview={(value) => preview({ mix: value / 100 })}
        onCommit={(value) => commit({ mix: value / 100 })}
      />
    </>
  );
}

function ReverbControls({ effect }: { effect: EffectOf<"reverb"> }) {
  const { preview, commit } = adjusting(effect);
  const { mix, decaySeconds } = effect.params;
  return (
    <>
      <Setting
        label="Mix"
        value={mix * 100}
        max={100}
        text={percent}
        onPreview={(value) => preview({ mix: value / 100 })}
        onCommit={(value) => commit({ mix: value / 100 })}
      />
      {/* In tenths, so a step is a whole number and never 0.30000000000000004. */}
      <Setting
        label="Decay"
        value={decaySeconds * 10}
        min={2}
        max={100}
        text={(value) => `${(Math.round(value) / 10).toFixed(1)} s`}
        onPreview={(value) => preview({ decaySeconds: value / 10 })}
        onCommit={(value) => commit({ decaySeconds: value / 10 })}
      />
    </>
  );
}

const BANDS = [
  { key: "highDb", label: "High" },
  { key: "midDb", label: "Mid" },
  { key: "lowDb", label: "Low" },
] as const;

function EqControls({ effect }: { effect: EffectOf<"eq"> }) {
  const { preview, commit } = adjusting(effect);
  return (
    <>
      {/* High at the top, as on a mixer's channel strip. */}
      {BANDS.map(({ key, label }) => {
        const value = effect.params[key];
        const isKilled = value <= EQ_KILL_DB;
        return (
          <Setting
            key={key}
            label={label}
            value={value}
            min={EQ_KILL_DB}
            max={6}
            step={0.5}
            zero={0}
            text={(db) =>
              db <= EQ_KILL_DB
                ? "Killed"
                : `${db > 0 ? "+" : db < 0 ? "−" : ""}${Math.abs(db).toFixed(1)} dB`
            }
            onPreview={(db) => preview({ [key]: db })}
            onCommit={(db) => commit({ [key]: db })}
            aside={
              <ToggleButton
                aria-label={`Kill the ${label.toLowerCase()}`}
                isSelected={isKilled}
                onChange={(next) => commit({ [key]: next ? EQ_KILL_DB : 0 })}
                className={({ isSelected }) =>
                  cx(
                    "rounded-control h-6 border px-1.5 text-meta font-medium transition-colors",
                    isSelected
                      ? "border-accent bg-accent-muted text-accent-text ring-accent/70 ring-1"
                      : "border-border text-ink-muted hover:border-border-strong hover:text-ink",
                  )
                }
              >
                Kill
              </ToggleButton>
            }
          />
        );
      })}
    </>
  );
}

function LevelControls({ effect }: { effect: EffectOf<"gain"> }) {
  const { preview, commit } = adjusting(effect);
  const { from, to } = effect.params;
  return (
    <>
      <Setting
        label="At the start"
        value={from * 100}
        max={150}
        zero={100}
        text={percent}
        onPreview={(value) => preview({ from: value / 100 })}
        onCommit={(value) => commit({ from: value / 100 })}
      />
      <Setting
        label="At the end"
        value={to * 100}
        max={150}
        zero={100}
        text={percent}
        onPreview={(value) => preview({ to: value / 100 })}
        onCommit={(value) => commit({ to: value / 100 })}
      />
      <Explain>100% is the song as it is.</Explain>
    </>
  );
}

function Explain({ children }: { children: ReactNode }) {
  return <p className="text-ink-subtle mt-2 text-meta">{children}</p>;
}

/**
 * One number, as a slider with its value written beside its name.
 *
 * React Aria's slider reports every step on the way (`onChange`) and where it
 * was let go (`onChangeEnd`), which are the two halves of trying and saving.
 */
function Setting({
  label,
  value,
  min = 0,
  max,
  step = 1,
  zero,
  text,
  onPreview,
  onCommit,
  aside,
}: {
  label: string;
  value: number;
  min?: number;
  max: number;
  step?: number;
  /** The value that changes nothing, marked on the track when it is not an end. */
  zero?: number;
  text: (value: number) => string;
  onPreview: (value: number) => void;
  onCommit: (value: number) => void;
  aside?: ReactNode;
}) {
  const id = useId();
  // The steps are counted from the bottom, and a stored value can be off them.
  const shown = Math.min(max, Math.max(min, Math.round(value / step) * step));
  return (
    <div className="flex items-end gap-2 py-1.5">
      <Slider
        aria-labelledby={id}
        value={shown}
        minValue={min}
        maxValue={max}
        step={step}
        onChange={(next) => onPreview(next as number)}
        onChangeEnd={(next) => onCommit(next as number)}
        className="min-w-0 flex-1"
      >
        <div className="mb-1 flex items-baseline justify-between gap-2 text-label">
          <span id={id} className="text-ink-subtle">
            {label}
          </span>
          <span className="text-ink font-mono tabular-nums">{text(shown)}</span>
        </div>
        {/* The target is the full height of the row, and the line is what is
            drawn in the middle of it. */}
        <SliderTrack className="group/track relative flex h-5 w-full cursor-pointer items-center">
          {({ state }) => (
            <>
              <div className="bg-meter-track h-1 w-full rounded-full" />
              <div
                className="bg-accent absolute h-1 rounded-full"
                style={{ width: `${state.getThumbPercent(0) * 100}%` }}
              />
              {zero !== undefined && (
                <span
                  className="bg-ink-subtle absolute h-2.5 w-px"
                  style={{ left: `${((zero - min) / (max - min)) * 100}%` }}
                />
              )}
              <SliderThumb
                aria-valuetext={text(shown)}
                className="border-accent bg-ink top-1/2 size-3 rounded-full border"
              />
            </>
          )}
        </SliderTrack>
      </Slider>
      {aside}
    </div>
  );
}

/** One of a few, side by side. */
function Choice<T extends string>({
  label,
  value,
  options,
  unit,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { readonly id: T; readonly label: string; readonly name?: string }[];
  unit?: string;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-2 py-1.5">
      <span id={id} className="text-ink-subtle text-label">
        {label}
      </span>
      <span className="flex items-center gap-1.5">
        <ToggleButtonGroup
          aria-labelledby={id}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[value]}
          onSelectionChange={(keys) => {
            const next = options.find((option) => keys.has(option.id));
            if (next !== undefined && next.id !== value) onChange(next.id);
          }}
          className="border-border bg-surface-raised flex items-center gap-0.5 rounded-md border p-0.5"
        >
          {options.map((option) => (
            <ToggleButton
              key={option.id}
              id={option.id}
              {...(option.name === undefined ? {} : { "aria-label": option.name })}
              className={({ isSelected }) =>
                cx(
                  "rounded-control h-6 min-w-7 px-2 text-label transition-colors",
                  isSelected
                    ? "bg-accent-muted text-accent-text ring-accent/70 font-semibold ring-1"
                    : "text-ink-muted hover:text-ink",
                )
              }
            >
              {option.label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        {unit !== undefined && <span className="text-ink-muted text-label">{unit}</span>}
      </span>
    </div>
  );
}

import type { ReactNode } from "react";
import {
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  Separator,
  SubmenuTrigger,
} from "react-aria-components";
import { Check, ChevronRight, Headphones, Plus, Square } from "lucide-react";

import { TechniqueMark } from "../primitives.js";
import { EffectItems } from "./effect-menu.js";
import type { EffectKind } from "../../lib/set-effects-api.js";
import type { MixSide } from "../../lib/set-effects-layout.js";
import { TECHNIQUES } from "../../lib/workspace-data.js";
import { toggleAudition, useAuditionOf, useIsAuditioning } from "../../state/playback.js";

const ITEM =
  "text-ink data-[focused]:bg-surface-hover flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-body outline-none data-[disabled]:cursor-default data-[disabled]:opacity-60";

const POPOVER =
  "border-border bg-surface-overlay min-w-[170px] overflow-y-auto rounded-md border p-1 shadow-lg";

/** The menu's own items, which no technique can be called. */
const HEAR = "hear-this-mix";
const ADD: Readonly<Record<MixSide, string>> = {
  out: "add-effect-to-outgoing",
  in: "add-effect-to-incoming",
};

/** What laying an effect over a mix needs: its two songs, and what to do. */
export interface MixEffects extends Readonly<Record<MixSide, string>> {
  /** Why it cannot be done, or null when it can. */
  readonly refusal: string | null;
  readonly onAdd: (kind: EffectKind, side: MixSide) => void;
}

/**
 * Every technique, as a menu on the mix it is for.
 *
 * The way to do from a keyboard or a touch screen what dragging a chip from
 * the palette does with a mouse. The trigger is the caller's: a mix has a
 * small button for it, and an empty slot is one. A mix can be heard from here
 * too, so trying a technique and hearing it are one menu apart, and an effect
 * laid over it, which is what dropping an effect's chip on it does.
 */
export function TechniqueMenu({
  label,
  current,
  transitionId = null,
  effects = null,
  onChoose,
  children,
}: {
  label: string;
  /** The technique in use, or null on a slot that has none yet. */
  current: string | null;
  /** The mix to hear, or null on a slot that has none yet. */
  transitionId?: string | null;
  /** Null where there is no mix, or no set, to lay an effect in. */
  effects?: MixEffects | null;
  onChoose: (technique: string) => void;
  /** The trigger, a React Aria `Button`. */
  children: ReactNode;
}) {
  return (
    <MenuTrigger>
      {children}
      <Popover placement="bottom" className={POPOVER}>
        <Items
          label={label}
          current={current}
          transitionId={transitionId}
          effects={effects}
          onChoose={onChoose}
        />
      </Popover>
    </MenuTrigger>
  );
}

/** What is in the menu, which only has to be worked out while it is open. */
function Items({
  label,
  current,
  transitionId,
  effects,
  onChoose,
}: {
  label: string;
  current: string | null;
  transitionId: string | null;
  effects: MixEffects | null;
  onChoose: (technique: string) => void;
}) {
  const audition = useAuditionOf(transitionId);
  const isHearing = useIsAuditioning(transitionId);
  const blocker = audition?.blocker ?? null;
  // Never while it is on: whatever happens to the songs, Stop has to work.
  const isBlocked = !isHearing && (audition === null || blocker !== null);

  return (
    <Menu
      aria-label={label}
      className="outline-none"
      disabledKeys={[
        ...(isBlocked ? [HEAR] : []),
        ...(effects?.refusal == null ? [] : [ADD.out, ADD.in]),
      ]}
      onAction={(key) => {
        if (key !== HEAR) onChoose(String(key));
        else if (transitionId !== null) toggleAudition(transitionId);
      }}
    >
      {[
        ...Object.values(TECHNIQUES).map((spec) => (
          <MenuItem
            key={spec.id}
            id={spec.id}
            textValue={spec.id === current ? `${spec.label}, in use` : spec.label}
            className={ITEM}
          >
            <TechniqueMark spec={spec} width={22} />
            <span className="flex-1">{spec.label}</span>
            {/* A tick, not a tint: the current one must not be told apart by
                hue alone. */}
            {spec.id === current && (
              <>
                <Check size={12} className="text-accent-text shrink-0" aria-hidden="true" />
                <span className="sr-only">, in use</span>
              </>
            )}
          </MenuItem>
        )),
        ...(transitionId === null
          ? []
          : [
              <Separator key="rule" className="bg-border-quiet my-1 h-px" />,
              <MenuItem
                key={HEAR}
                id={HEAR}
                textValue={isHearing ? "Stop" : "Hear this mix"}
                className={ITEM}
              >
                <span className="grid w-[22px] shrink-0 place-items-center">
                  {isHearing ? (
                    <Square size={12} aria-hidden="true" className="fill-current" />
                  ) : (
                    <Headphones size={13} aria-hidden="true" />
                  )}
                </span>
                <span className="flex max-w-[15rem] min-w-0 flex-col">
                  {isHearing ? "Stop" : "Hear this mix"}
                  {/* Why it cannot be, where it cannot be. */}
                  {isBlocked && blocker !== null && (
                    <span className="text-ink-muted text-meta">{blocker}</span>
                  )}
                </span>
              </MenuItem>,
            ]),
        ...(effects === null
          ? []
          : (["out", "in"] as const).map((side) => (
              <SubmenuTrigger key={ADD[side]}>
                <MenuItem
                  id={ADD[side]}
                  textValue={`Add an effect to ${effects[side]}`}
                  className={ITEM}
                >
                  <span className="grid w-[22px] shrink-0 place-items-center">
                    <Plus size={13} aria-hidden="true" />
                  </span>
                  <span className="flex max-w-[15rem] min-w-0 flex-1 flex-col">
                    <span className="truncate">Add an effect to {effects[side]}</span>
                    {effects.refusal !== null && (
                      <span className="text-ink-muted text-meta">{effects.refusal}</span>
                    )}
                  </span>
                  <ChevronRight size={12} aria-hidden="true" className="text-ink-muted shrink-0" />
                </MenuItem>
                <Popover className={POPOVER}>
                  <EffectItems
                    label={`Add an effect to ${effects[side]}, over the whole mix`}
                    onChoose={(kind) => effects.onAdd(kind, side)}
                  />
                </Popover>
              </SubmenuTrigger>
            ))),
      ]}
    </Menu>
  );
}

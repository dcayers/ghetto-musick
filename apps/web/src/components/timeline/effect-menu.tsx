import type { ReactNode } from "react";
import { Keyboard, Menu, MenuItem, MenuTrigger, Popover, Separator } from "react-aria-components";

import { EffectMark } from "./effect-mark.js";
import type { EffectKind } from "../../lib/set-effects-api.js";
import { EFFECT_KINDS, EFFECT_LABEL } from "../../lib/set-effects.js";
import { currentPlatform, modifierNames } from "../../lib/shortcuts.js";
import { effectCount } from "../../lib/timeline-group.js";

export const MENU_POPOVER =
  "border-border bg-surface-overlay min-w-[170px] overflow-y-auto rounded-md border p-1 shadow-lg";
export const MENU_ITEM =
  "text-ink data-[focused]:bg-surface-hover flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-body outline-none data-[disabled]:cursor-default data-[disabled]:opacity-40";

/**
 * Every kind of effect, as a menu on the song it is for.
 *
 * The way to do from a keyboard or a touch screen what dragging a chip from
 * the palette does with a mouse.
 */
export function AddEffectMenu({
  label,
  onChoose,
  children,
}: {
  label: string;
  onChoose: (kind: EffectKind) => void;
  /** The trigger, a React Aria `Button`. */
  children: ReactNode;
}) {
  return (
    <MenuTrigger>
      {children}
      <Popover placement="bottom" className={MENU_POPOVER}>
        <EffectItems label={label} onChoose={onChoose} />
      </Popover>
    </MenuTrigger>
  );
}

/** The kinds themselves, for a menu of their own or one inside another. */
export function EffectItems({
  label,
  onChoose,
}: {
  label: string;
  onChoose: (kind: EffectKind) => void;
}) {
  return (
    <Menu
      aria-label={label}
      className="outline-none"
      onAction={(kind) => onChoose(kind as EffectKind)}
    >
      {EFFECT_KINDS.map((kind) => (
        <MenuItem key={kind} id={kind} textValue={EFFECT_LABEL[kind]} className={MENU_ITEM}>
          <EffectMark kind={kind} size={14} />
          {EFFECT_LABEL[kind]}
        </MenuItem>
      ))}
    </Menu>
  );
}

/**
 * What a clip's menu can do to it, or to all that are selected with it. Null
 * where it cannot be done just now.
 */
export interface EffectActions {
  /** How many effects these are for. */
  readonly count: number;
  /** What one press moves it by: "a beat", or "half a second". */
  readonly step: string;
  readonly nudge: (direction: -1 | 1) => void;
  /** Null for several: they have no one length. */
  readonly grow: ((direction: -1 | 1) => void) | null;
  readonly copy: () => void;
  readonly cut: () => void;
  readonly duplicate: () => void;
  readonly toPrevious: { readonly title: string; readonly run: () => void } | null;
  readonly toNext: { readonly title: string; readonly run: () => void } | null;
  readonly remove: () => void;
}

/**
 * Everything a clip can have done to it, for a finger or a keyboard: a drag
 * and each of its keys has an item here. The settings are in the inspector.
 */
export function EffectMenu({
  label,
  actions,
  children,
}: {
  label: string;
  actions: EffectActions;
  /** The trigger, a React Aria `Button`. */
  children: ReactNode;
}) {
  return (
    <MenuTrigger>
      {children}
      <Popover placement="bottom end" className={MENU_POPOVER}>
        <EffectActionItems label={label} actions={actions} />
      </Popover>
    </MenuTrigger>
  );
}

/** The items themselves, for whichever of its triggers opened the menu. */
export function EffectActionItems({ label, actions }: { label: string; actions: EffectActions }) {
  const names = modifierNames(currentPlatform());
  const { step, grow, count } = actions;
  /** "Duplicate", or "Duplicate 3 effects". */
  const all = (verb: string) => (count === 1 ? verb : `${verb} ${effectCount(count)}`);
  const items: readonly (readonly { id: string; text: string; keys?: string; run: () => void }[])[] = [
    [
      { id: "earlier", text: `Move ${step} earlier`, keys: "←", run: () => actions.nudge(-1) },
      { id: "later", text: `Move ${step} later`, keys: "→", run: () => actions.nudge(1) },
      ...(grow === null
        ? []
        : [
            { id: "longer", text: `Make ${step} longer`, keys: `${names.shift} →`, run: () => grow(1) },
            { id: "shorter", text: `Make ${step} shorter`, keys: `${names.shift} ←`, run: () => grow(-1) },
          ]),
    ],
    [
      { id: "copy", text: all("Copy"), keys: `${names.mod} C`, run: actions.copy },
      { id: "cut", text: all("Cut"), keys: `${names.mod} X`, run: actions.cut },
      { id: "duplicate", text: all("Duplicate"), keys: `${names.mod} D`, run: actions.duplicate },
      ...(actions.toPrevious === null
        ? []
        : [
            {
              id: "to-previous",
              text: `Move to ${actions.toPrevious.title}`,
              run: actions.toPrevious.run,
            },
          ]),
      ...(actions.toNext === null
        ? []
        : [{ id: "to-next", text: `Move to ${actions.toNext.title}`, run: actions.toNext.run }]),
    ],
    [{ id: "remove", text: all("Remove"), keys: "Delete", run: actions.remove }],
  ];

  return (
    <Menu aria-label={label} className="outline-none">
      {items.flatMap((group, index) => [
        ...(index === 0
          ? []
          : [<Separator key={`rule-${index}`} className="bg-border-quiet my-1 h-px" />]),
        ...group.map((item) => (
          <MenuItem
            key={item.id}
            id={item.id}
            textValue={item.text}
            onAction={item.run}
            className={MENU_ITEM}
          >
            <span className="max-w-[16rem] flex-1 truncate">{item.text}</span>
            {item.keys !== undefined && (
              <Keyboard className="text-ink-subtle font-mono text-meta">{item.keys}</Keyboard>
            )}
          </MenuItem>
        )),
      ])}
    </Menu>
  );
}

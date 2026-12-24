import { Button, Menu, MenuTrigger, Popover } from "react-aria-components";
import { MoreHorizontal } from "lucide-react";

import { IconButton } from "../ui.js";
import { ClipItems, type ClipActions } from "./clip-menu.js";
import { EffectActionItems, MENU_POPOVER, type EffectActions } from "./effect-menu.js";

/** Something on the timeline that has a menu: a song's clip, or an effect. */
export type MenuTarget =
  | { readonly kind: "clip"; readonly label: string; readonly actions: ClipActions }
  | { readonly kind: "effect"; readonly label: string; readonly actions: EffectActions };

function TargetItems({ target }: { target: MenuTarget | null }) {
  // Never drawn: with nothing to act on the menu is not open. A popover has to
  // have a menu in it all the same.
  if (target === null) return <Menu aria-label="Nothing selected">{[]}</Menu>;
  return target.kind === "clip" ? (
    <ClipItems label={target.label} actions={target.actions} />
  ) : (
    <EffectActionItems label={target.label} actions={target.actions} />
  );
}

/**
 * The menu of what is selected, from the timeline's toolbar.
 *
 * A clip too narrow for a button of its own has nowhere to put one: beside it
 * is the next clip. So its menu is always here as well, at the same place
 * whatever is selected and however far out the set is drawn. A finger has no
 * right button and no keys, and this is its way to it.
 */
export function SelectedMenu({ target }: { target: MenuTarget | null }) {
  return (
    <MenuTrigger>
      <IconButton
        icon={MoreHorizontal}
        label={target?.label ?? "Actions: select a song or an effect first"}
        isDisabled={target === null}
      />
      <Popover placement="bottom end" className={MENU_POPOVER}>
        <TargetItems target={target} />
      </Popover>
    </MenuTrigger>
  );
}

/**
 * The same menu where the pointer is, for a right-click, or at the clip that
 * has the focus.
 *
 * Its trigger is a point and not a button. A menu is placed against something,
 * and there is nothing at a right-click to place it against.
 */
export function MenuAtPoint({
  target,
  at,
  onClose,
}: {
  target: MenuTarget | null;
  /** From the top left of the box this is drawn in. */
  at: { readonly x: number; readonly y: number } | null;
  onClose: () => void;
}) {
  return (
    <MenuTrigger
      isOpen={target !== null && at !== null}
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <Button
        excludeFromTabOrder
        // A menu takes its name from its trigger, whatever it is given itself.
        aria-label={target?.label ?? "Actions"}
        aria-hidden="true"
        className="pointer-events-none absolute size-px opacity-0"
        style={{ left: at?.x ?? 0, top: at?.y ?? 0 }}
      />
      <Popover placement="bottom start" offset={2} className={MENU_POPOVER}>
        <TargetItems target={target} />
      </Popover>
    </MenuTrigger>
  );
}

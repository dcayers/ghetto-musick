import { useRef, type RefObject } from "react";
import { Button, Keyboard, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { Check, ChevronDown, Magnet } from "lucide-react";

import { Hint, IconButton } from "../ui.js";
import { afterMenu } from "./after-menu.js";
import { MENU_ITEM, MENU_POPOVER } from "./effect-menu.js";
import { isInEditor, useEditorKeys } from "./use-effect-keys.js";
import { SNAP_KEY } from "../../lib/shortcuts.js";
import {
  SNAP_LABEL,
  SNAP_MODES,
  isSnapMode,
  snapSentence,
  type SnapMode,
} from "../../lib/timeline-snap.js";
import { useTimelineEditor } from "../../state/timeline-editor.js";
import { useWorkspace } from "../../state/workspace.js";

const say = (mode: SnapMode): void => useWorkspace.getState().announce(snapSentence(mode));

function choose(mode: SnapMode): void {
  const { snap, setSnap } = useTimelineEditor.getState();
  if (mode === snap.mode) return;
  setSnap(mode);
  say(mode);
}

const toggle = (): void => say(useTimelineEditor.getState().toggleSnap());

/**
 * What everything on the timeline snaps to: bars, beats, or nothing.
 *
 * The magnet turns it off and back on, as `N` does, and beside it is what it
 * snaps to, in a word, which opens the choice of the three.
 */
export function SnapControl() {
  const { mode, last } = useTimelineEditor((state) => state.snap);
  const trigger = useRef<HTMLButtonElement>(null);
  /** The menu was last used with a pointer, which has no use for the focus afterwards. */
  const isPointed = useRef(false);
  return (
    <div role="group" aria-label="Snap" className="flex shrink-0 items-center">
      <IconButton
        icon={Magnet}
        label={`Snap to ${last} (${SNAP_KEY.toUpperCase()})`}
        isActive={mode !== "off"}
        onPress={toggle}
      />
      <MenuTrigger
        onOpenChange={(isOpen) => {
          if (isOpen) isPointed.current = false;
          // Or Space would open it again, where it should play.
          else if (isPointed.current) afterMenu(() => trigger.current?.blur());
        }}
      >
        <Hint label="What to snap to">
          <Button
            ref={trigger}
            aria-label={`${SNAP_LABEL[mode]}, what to snap to`}
            className="rounded-control text-ink-muted hover:bg-surface-hover hover:text-ink flex h-7 items-center gap-1 px-1.5 text-label transition-colors"
          >
            {/* As wide as the longest of the three, so the toolbar holds still. */}
            <span className="w-8 text-left">{SNAP_LABEL[mode]}</span>
            <ChevronDown size={12} aria-hidden="true" />
          </Button>
        </Hint>
        <Popover placement="bottom end" className={MENU_POPOVER}>
          <div onPointerUpCapture={() => (isPointed.current = true)}>
            <Menu
              aria-label="Snap to"
              className="outline-none"
              selectionMode="single"
              disallowEmptySelection
              selectedKeys={[mode]}
              onSelectionChange={(keys) => {
                const [key] = keys;
                if (isSnapMode(key)) choose(key);
              }}
            >
              {SNAP_MODES.map((each) => (
                <MenuItem
                  key={each}
                  id={each}
                  textValue={SNAP_LABEL[each]}
                  className={MENU_ITEM}
                >
                  {({ isSelected }) => (
                    <>
                      <span className="grid w-3.5 shrink-0 place-items-center" aria-hidden="true">
                        {isSelected && <Check size={13} className="text-accent-text" />}
                      </span>
                      <span className="flex-1">{SNAP_LABEL[each]}</span>
                      {/* On the one that the key would go to. */}
                      {each === (mode === "off" ? last : "off") && (
                        <Keyboard className="text-ink-subtle font-mono text-meta">
                          {SNAP_KEY.toUpperCase()}
                        </Keyboard>
                      )}
                    </>
                  )}
                </MenuItem>
              ))}
            </Menu>
          </div>
        </Popover>
      </MenuTrigger>
    </div>
  );
}

/** N, with the focus in the editor or nowhere. In mid-drag as well: that is when it is missed. */
export function useSnapKey(scrollerRef: RefObject<HTMLElement | null>): void {
  useEditorKeys(
    (event) => {
      if (event.metaKey || event.ctrlKey || event.key.toLowerCase() !== SNAP_KEY) return;
      if (!isInEditor()) return;
      event.preventDefault();
      if (!event.repeat) toggle();
    },
    { scrollerRef, isEnabled: true },
  );
}
